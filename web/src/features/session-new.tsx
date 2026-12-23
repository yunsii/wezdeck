// Guided in-session creation (/console/sessions/new): clicking + / pressing c
// or Alt+N enters the session view immediately without a blocking modal.
// Picking repo + agent and sending the first message starts the async host job
// and replaces the URL with /console/sessions/job-<id> right away.
import { isNewKey } from './composer-keys'
import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { useNavigate, useParams } from '@tanstack/react-router'
import { toast } from 'sonner'
import {
  useCallback,
  useEffect,
  useRef,
  useState,
  useSyncExternalStore,
} from 'react'

import { PrimaryAction } from '#/components/deck/list-header'
import { trace } from '#/lib/client-trace'
import { useGoBack } from '#/lib/go-back'
import { useLocale } from '#/lib/locale-context'
import { hostWrite } from '#/lib/runtime-client'
import { useIsWidePhoneFirst } from '#/lib/use-media'
import { agentProfileLabel, useAgentProfiles } from './agent-profiles'
import { useRepositories } from './repo-agent-settings'
import { NewSessionHeader } from './session-new-header'
import { NewSessionComposer } from './session-new-composer'
import {
  forgetPicks,
  materializeAttachments,
  revokeComposerImages,
  usePickedImages,
} from './composer-images'
import { jumpPending } from './console-jump-keys'
import { useSessions } from './console-sessions'
import { useDeviceState } from './device-state'
import {
  NewSessionPickerSheet,
  NewSessionSetupCard,
  useAgentSelection,
  useNewSessionAgentOptions,
  useNewSessionPicker,
} from './session-new-panels'
import {
  NEW_SESSION_ID,
  clearJobSeed,
  isNewSessionId,
  jobSessionId,
  linkJobPaneKey,
  newLocalJobId,
  rememberJobSeed,
  setNewSessionDraft,
  useNewSessionDraft,
} from './session-new-route'
import type { NewSessionPreset } from './session-new-route'
import { worktreeKey } from './session-order'

export type { NewSessionPreset }

type NewSessionRequest = {
  round: number
  preset?: NewSessionPreset
  repo?: string
}
let newSessionReq: NewSessionRequest = { round: 0 }
const newSessionListeners = new Set<() => void>()

/** Navigate into the guided 新会话 view; optional preset keeps the group. */
export function requestNewSession(preset?: NewSessionPreset, repo?: string) {
  newSessionReq = { round: newSessionReq.round + 1, preset, repo }
  for (const listener of newSessionListeners) listener()
}

function useNewSessionRequest() {
  return useSyncExternalStore(
    (listener) => {
      newSessionListeners.add(listener)
      return () => newSessionListeners.delete(listener)
    },
    () => newSessionReq,
    () => newSessionReq,
  )
}

export function suggestGroupName(prompt: string): string {
  const firstLine = prompt.trim().split(/\r?\n/, 1)[0]
  if (/^(?:https?:\/\/|```|[<{[])/.test(firstLine)) return ''
  const subject = firstLine
    .replace(/^\s*(?:[-*] |#+\s+)/, '')
    .replace(/^(?:请(?:帮我)?|帮我|please\s+|could you\s+)/i, '')
    .split(/[。！？；]|[.!?;](?:\s|$)/, 1)[0]
    .trim()
  if (
    /^(?:继续|好的|开始|continue|please continue|go ahead|ok)$/i.test(subject)
  )
    return ''
  const characters = Array.from(subject)
  return characters.length <= 32
    ? subject
    : characters.slice(0, 31).join('') + '…'
}

const preferenceKeys = { repo: 'wezdeck.new-session.repo' }

function readPreference(key: string) {
  try {
    return localStorage.getItem(key)
  } catch {
    return null
  }
}

function rememberSessionChoices(repo: string | undefined) {
  try {
    if (repo) localStorage.setItem(preferenceKeys.repo, repo)
  } catch {
    // Creating a session still works if the browser blocks local storage.
  }
}

function useNewSessionImages(
  anchor: string | undefined,
  prompt: string,
  setPrompt: (next: string | ((current: string) => string)) => void,
) {
  return usePickedImages(`session-new-${anchor ?? 'new'}`, prompt, setPrompt)
}

export function NewSessionButton() {
  const { t } = useLingui()
  const { locale } = useLocale()
  const localeParam = locale === 'en' ? undefined : locale
  const device = useDeviceState()
  const canCreate = device.state === 'approved'
  const navigate = useNavigate()
  const { id: currentId } = useParams({ strict: false })
  const req = useNewSessionRequest()

  const openNew = useCallback(
    (preset?: NewSessionPreset, repo?: string) => {
      setNewSessionDraft({ preset, repo })
      trace('session-new', {
        action: 'enter',
        mode: preset?.anchor ? 'group' : 'new',
      })
      void navigate({
        to: '/{-$locale}/console/sessions/$id',
        params: { locale: localeParam, id: NEW_SESSION_ID },
        replace: isNewSessionId(currentId),
      })
    },
    [navigate, localeParam, currentId],
  )

  // Requests are events, not persisted state: a remounted list must not
  // replay the last request and reopen 新会话 behind the user's back.
  const seenReq = useRef(req.round)
  useEffect(() => {
    if (req.round === 0 || req.round === seenReq.current) return
    seenReq.current = req.round
    openNew(req.preset, req.repo)
  }, [req, openNew])

  // `c` on the list; Alt+N (or Ctrl/⌘+N where the browser lets the page
  // have it) too, even from the composer — isNewKey.
  useEffect(() => {
    if (!canCreate) return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (!event.isComposing && !event.repeat && isNewKey(event)) {
        if (/\/console\/sessions\/[^/]+$/.test(window.location.pathname)) return
        event.preventDefault()
        openNew()
        return
      }
      if (
        event.key !== 'c' ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        target?.closest('input, textarea, select, [contenteditable="true"]') ||
        jumpPending()
      )
        return
      event.preventDefault()
      openNew()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [canCreate, openNew])

  return (
    <PrimaryAction
      label={t`New session`}
      disabled={!canCreate}
      onClick={() => openNew()}
      data-testid="new-session"
      title={t`New session (c)`}
    />
  )
}

function useEscapeToBack(blocked: boolean, back: () => void) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key !== 'Escape' || blocked) return
      if (document.querySelector('[role="dialog"]')) return
      const target = event.target as HTMLElement | null
      if (
        target instanceof HTMLTextAreaElement &&
        target.value.trim().length > 0
      ) {
        target.blur()
        return
      }
      event.preventDefault()
      back()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [blocked, back])
}

export function NewSessionGuidedView() {
  const seed = useNewSessionDraft()
  return <NewSessionGuidedForm key={seed.round} seed={seed} />
}

function siblingSessionIds(
  rows: Array<{ id: string; worktree?: string }>,
  anchor?: string,
) {
  const tree = rows.find((row) => row.id === anchor)?.worktree
  return rows
    .filter((row) => tree && row.worktree === tree)
    .map((row) => row.id)
}

function useMountedRef() {
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return mounted
}

// This form owns repository, agent, draft, upload, and job handoff state.
// Keep the orchestration together so the optimistic transition stays atomic.
// eslint-disable-next-line max-lines-per-function
function NewSessionGuidedForm({
  seed,
}: {
  seed: ReturnType<typeof useNewSessionDraft>
}) {
  const { t } = useLingui()
  const { locale } = useLocale()
  const localeParam = locale === 'en' ? undefined : locale
  const mobile = !useIsWidePhoneFirst()
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const back = useGoBack({
    to: '/{-$locale}/console/sessions',
    params: { locale: localeParam },
  })
  const { picker, openPicker, backToForm } = useNewSessionPicker()
  const preset = seed.preset
  const anchor = preset?.anchor
  const repos = useRepositories()
  const sessions = useSessions()
  const agentProfiles = useAgentProfiles()
  // a group may span repositories: it starts on the source session's
  const [repo, setRepo] = useState(
    () =>
      seed.repo ?? preset?.repo ?? readPreference(preferenceKeys.repo) ?? '',
  )
  const known = repos.data?.repos ?? []
  const repositories =
    preset && !known.some(({ root }) => root === preset.repo)
      ? [
          { root: preset.repo, label: preset.repo.split('/').pop() ?? '' },
          ...known,
        ]
      : known
  const chosen = repositories.some(({ root }) => root === repo)
    ? repo
    : repositories[0]?.root || ''
  // debugging a disabled agent is for the source session's repository only
  const besideAnchor = Boolean(anchor) && chosen === preset?.repo
  const {
    available: availableProfiles,
    selected: selectedAgent,
    setPicked: setAgentProfile,
    isUnavailable,
  } = useAgentSelection(
    agentProfiles.data?.profiles ?? [],
    seed.agent ?? '',
    besideAnchor,
  )
  const [prompt, setPrompt] = useState(() => seed.prompt ?? '')
  const imageDraft = useNewSessionImages(anchor, prompt, setPrompt)
  const [groupName, setGroupName] = useState<string | null>(
    () => seed.groupName ?? null,
  )
  const [error, setError] = useState(() => seed.notice ?? '')
  const submitting = useRef(false)
  const mounted = useMountedRef()
  const [sending, setSending] = useState(false)

  useEscapeToBack(Boolean(picker), back)

  const selectedRepo = repositories.find((r) => r.root === chosen)
  const repoLabel = selectedRepo?.label || chosen.split('/').pop() || ''
  const repoDefault = selectedRepo?.agent_profile || ''
  const systemAgent = selectedRepo?.system_agent_profile || ''
  const systemAgentLabel = agentProfileLabel(
    agentProfiles.data?.profiles ?? [],
    systemAgent,
  )
  const settingsError = Boolean(repos.data?.settings_error)
  const defaultDisabled = Boolean(
    agentProfiles.data?.profiles.some(
      (profile) =>
        profile.id === repoDefault &&
        (profile.disabled ||
          (profile.id === 'claude_kimi' && !profile.configured)),
    ),
  )
  const selectableAgentOptions = useNewSessionAgentOptions(
    agentProfiles.data?.profiles ?? [],
    defaultDisabled || settingsError,
    repoDefault,
    besideAnchor,
  )
  const agentOptions = settingsError
    ? [
        { value: '', label: t`Choose an agent`, disabled: true },
        ...selectableAgentOptions,
      ]
    : selectableAgentOptions
  const chosenAgent =
    selectedAgent ||
    (defaultDisabled && !settingsError ? availableProfiles[0]?.id || '' : '')
  const effectiveAgent = chosenAgent || (settingsError ? '' : repoDefault)
  const sessionRows = sessions.data?.sessions ?? []
  const source = sessionRows.find((row) => row.id === anchor)
  // one session per worktree: a group is the checkouts sharing a description.
  // The anchor not in one yet → this member names it; else it joins the
  // anchor's (the host reads it from the anchor's checkout).
  const firstSibling = source && !source.worktree_description?.trim()
  const managedName =
    source &&
    !/^(ticket|claw)-/.test(worktreeKey(source).split('/').at(-1) ?? '')
  const nameGroup = Boolean(firstSibling && managedName)
  const suggestedName =
    suggestGroupName(source?.title ?? '') ||
    suggestGroupName(source?.last_prompt ?? '') ||
    suggestGroupName(source?.worktree_description ?? '') ||
    t`New session group`
  const resolvedGroupName = groupName ?? suggestedName
  const ready =
    Boolean(
      (anchor || chosen) &&
      (prompt.trim() || imageDraft.images.length > 0) &&
      (!nameGroup || resolvedGroupName.trim()),
    ) &&
    (!agentProfiles.data || availableProfiles.length > 0) &&
    (!defaultDisabled || Boolean(chosenAgent)) &&
    (!settingsError || Boolean(selectedAgent))
  const submit = async () => {
    if (submitting.current || sending || !ready) return
    submitting.current = true
    setSending(true)
    setError('')
    const trimmed = prompt.trim()
    const before = siblingSessionIds(sessionRows, anchor)
    const images = imageDraft.images
    const seedData = {
      repo: chosen,
      repoLabel,
      agentProfile: effectiveAgent,
      prompt: trimmed,
      groupName: nameGroup ? resolvedGroupName.trim() : preset?.group,
      anchor,
      preset,
      before,
    }
    const mode = anchor ? 'group' : 'new'
    // Optimistic: the progress view renders from the seed at 0 ms; the host
    // write only supplies the real job id. A failure rolls back to the form
    // with the draft intact instead of holding a frozen form first.
    const localId = newLocalJobId()
    rememberJobSeed(localId, seedData)
    trace('session-new', { action: 'submit', job: localId, mode, local: true })
    void navigate({
      to: '/{-$locale}/console/sessions/$id',
      params: { locale: localeParam, id: jobSessionId(localId) },
      replace: true,
    })
    const viewingLocalJob = () =>
      window.location.pathname.endsWith(`/sessions/${jobSessionId(localId)}`)
    try {
      const attachments = await materializeAttachments(images)
      const res = (await hostWrite('session.new', {
        ...(anchor
          ? {
              anchor_session_id: anchor,
              repo: chosen,
              group_name: nameGroup ? resolvedGroupName.trim() : undefined,
            }
          : { repo: chosen, new_group: true }),
        prompt: trimmed,
        attachments,
        agent_profile: chosenAgent || undefined,
        debug_unavailable: besideAnchor && isUnavailable(chosenAgent),
        replaces: seed.replaces || undefined,
      })) as { job: string }
      rememberSessionChoices(anchor ? undefined : chosen)
      revokeComposerImages(images)
      imageDraft.setImages([])
      void forgetPicks(`session-new-${anchor ?? 'new'}`)
      rememberJobSeed(res.job, seedData)
      linkJobPaneKey(localId, res.job)
      trace('session-new', { action: 'accepted', job: res.job, mode })
      void queryClient.invalidateQueries({ queryKey: ['remote', 'sessions'] })
      if (viewingLocalJob())
        void navigate({
          to: '/{-$locale}/console/sessions/$id',
          params: { locale: localeParam, id: jobSessionId(res.job) },
          replace: true,
        }).finally(() => clearJobSeed(localId))
      else clearJobSeed(localId)
    } catch (e) {
      clearJobSeed(localId)
      trace('session-new', {
        action: 'rollback',
        job: localId,
        mode,
        error: (e as Error).message,
      })
      if (viewingLocalJob()) {
        setNewSessionDraft({
          preset,
          repo: chosen,
          agent: effectiveAgent,
          prompt: trimmed,
          groupName: seedData.groupName,
          notice: (e as Error).message,
          replaces: seed.replaces,
        })
        void navigate({
          to: '/{-$locale}/console/sessions/$id',
          params: { locale: localeParam, id: NEW_SESSION_ID },
          replace: true,
        })
      } else {
        toast.error((e as Error).message)
      }
    } finally {
      submitting.current = false
      if (mounted.current) setSending(false)
    }
  }
  return (
    <div
      data-testid="new-session-view"
      className="flex min-h-full w-full flex-1 flex-col md:h-full md:min-h-0"
    >
      <NewSessionHeader
        back={back}
        anchor={anchor}
        agent={effectiveAgent}
        repo={repoLabel}
      />

      <div className="flex flex-1 flex-col py-4 md:min-h-0 md:overflow-y-auto md:overscroll-contain md:px-6 md:py-10">
        <div className="mx-auto grid w-full max-w-2xl gap-4 md:my-auto md:pb-12">
          <NewSessionSetupCard
            mobile={mobile}
            sending={sending}
            picker={picker}
            onOpenPicker={openPicker}
            repositories={repositories}
            repo={chosen}
            repoLabel={repoLabel}
            systemAgentProfile={systemAgent}
            systemAgentLabel={systemAgentLabel}
            onRepo={setRepo}
            group={preset?.group}
            nameGroup={nameGroup}
            resolvedGroupName={resolvedGroupName}
            onGroupName={setGroupName}
            showAgents={Boolean(agentProfiles.data?.profiles.length)}
            agentOptions={agentOptions}
            agentProfile={chosenAgent}
            onAgentProfile={setAgentProfile}
          />

          {settingsError ? (
            <p role="alert" className="px-1 text-caption text-status-error">
              {t`Repository agent settings could not be read. Select an agent explicitly.`}
            </p>
          ) : null}

          <NewSessionComposer
            prompt={prompt}
            onPrompt={setPrompt}
            sending={sending}
            ready={ready}
            images={imageDraft.images}
            onPickImage={imageDraft.pick}
            onRemoveImage={imageDraft.remove}
            onInsertToken={imageDraft.insertToken}
            onSubmit={() => void submit()}
          />

          {error ? (
            <p role="alert" className="px-1 text-caption text-status-error">
              {error}
            </p>
          ) : null}
        </div>
      </div>

      <NewSessionPickerSheet
        picker={picker}
        repositories={repositories}
        repo={chosen}
        agentOptions={agentOptions}
        agentProfile={chosenAgent}
        onPickRepo={setRepo}
        onPickAgent={setAgentProfile}
        onBack={backToForm}
      />
    </div>
  )
}
