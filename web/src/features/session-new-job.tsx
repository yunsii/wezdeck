// Live guided view for an in-flight (or failed) session creation job:
// /console/sessions/job-<jobId>. Shows the user's first message immediately,
// tracks creating → starting → waiting_trust → sending → done, handles Agy/CLI
// trust confirmation and failure recovery in place, and replaces the URL with
// the real session id only while the user is still viewing this job.
import { useLingui } from '@lingui/react/macro'
import { useQuery, useQueryClient } from '@tanstack/react-query'
import { useNavigate } from '@tanstack/react-router'
import { RotateCcw, ShieldCheck } from 'lucide-react'
import { useEffect, useMemo, useRef, useState } from 'react'
import { toast } from 'sonner'
import { CARRY_TOAST } from '#/lib/page-toasts'

import { BackButton } from '#/components/deck/back-button'
import {
  DETAIL_ROW,
  DetailTitle,
  detailBar,
} from '#/components/deck/detail-header'
import { AgentAvatar } from './agent-avatar'
import { RepoLeadAvatar } from './session-row-lead'
import { ChatThread } from './chat-thread'
import { rememberHandoffPrompt } from './session-handoff-prompt'
import { Led } from '#/components/deck/led'
import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'
import { useGoBack } from '#/lib/go-back'
import { useLocale } from '#/lib/locale-context'
import type { Locale } from '#/lib/locale-context'
import { hostRead, hostWrite } from '#/lib/runtime-client'
import { recordVisit } from '#/lib/session-visits'
import { cn } from '#/lib/utils'
import { prefetchSession, useSessions } from './console-sessions'
import { useStageText } from './session-new-panels'
import {
  NEW_SESSION_ID,
  clearJobSeed,
  isLocalNewSessionJob,
  isUnknownNewSessionJob,
  jobSessionId,
  readJobSeed,
  rememberJobSeed,
  resolveJobTargetSessionId,
  setNewSessionDraft,
} from './session-new-route'
import type { NewSessionJob, NewSessionStage } from './session-new-route'

function useAgyTrust(jobId: string, setError: (message: string) => void) {
  const [trusting, setTrusting] = useState(false)
  const trust = async () => {
    setTrusting(true)
    setError('')
    try {
      await hostWrite('session.new.trust', { job: jobId, confirm: true })
      trace('session-new', { action: 'trust', job: jobId })
    } catch (error) {
      setError((error as Error).message)
    } finally {
      setTrusting(false)
    }
  }
  return { trust, trusting }
}

function JobProgressCard({
  current,
  effectiveStage,
  unknown,
  errorMessage,
  failed,
  canRetry,
  retrying,
  trusting,
  onTrust,
  onRetry,
  onEdit,
}: {
  current?: NewSessionJob
  effectiveStage: NewSessionStage
  unknown: boolean
  errorMessage: string
  failed: boolean
  canRetry: boolean
  retrying: boolean
  trusting: boolean
  onTrust: () => void
  onRetry: () => void
  onEdit: () => void
}) {
  const { t } = useLingui()
  const stageText = useStageText()
  const statusLed =
    effectiveStage === 'failed' || unknown
      ? 'error'
      : effectiveStage === 'waiting_trust'
        ? 'waiting'
        : effectiveStage === 'done'
          ? 'done'
          : 'running'
  return (
    // where the session's turn line will be: the real one takes its place
    <section className="grid gap-2 px-1">
      <div
        role="status"
        data-testid="new-session-stage"
        data-stage={effectiveStage}
        className="flex min-h-6 items-center gap-2 text-meta text-brand-label"
      >
        <Led tone={statusLed} size={8} />
        <span>
          {unknown
            ? t`The previous session request expired. Start a new one.`
            : stageText({
                stage: effectiveStage,
                branch: current?.branch,
                error: current?.error,
                mode: current?.mode,
              })}
        </span>
      </div>

      {effectiveStage === 'waiting_trust' ? (
        <div className="grid gap-2 pt-1">
          <Button
            type="button"
            variant="solid"
            onClick={onTrust}
            disabled={trusting}
            className="inline-flex min-h-11 items-center justify-center justify-self-start gap-2 px-3 whitespace-nowrap"
            data-testid="agy-trust-worktree"
          >
            <ShieldCheck size={16} aria-hidden />
            {t`Trust this worktree and continue`}
          </Button>
        </div>
      ) : null}

      {errorMessage ? (
        <p role="alert" className="text-caption text-status-error">
          {errorMessage}
        </p>
      ) : null}

      {failed ? (
        <div className="flex flex-wrap gap-2 pt-1">
          {canRetry ? (
            <Button
              type="button"
              variant="solid"
              disabled={retrying}
              onClick={onRetry}
              data-testid="new-session-retry"
              className="inline-flex min-h-11 items-center justify-center gap-1.5 px-3 whitespace-nowrap"
            >
              <RotateCcw size={15} aria-hidden />
              {t`Retry`}
            </Button>
          ) : null}
          <Button
            type="button"
            variant="outline"
            onClick={onEdit}
            data-testid="new-session-edit"
            className="min-h-11 px-3"
          >
            {t`Edit and resend`}
          </Button>
        </div>
      ) : null}
    </section>
  )
}

function useJobHandoff(options: {
  jobId: string
  targetId?: string
  visitPath?: string
  warning?: string
  prompt?: string
  localeParam?: Locale
  navigate: ReturnType<typeof useNavigate>
  queryClient: ReturnType<typeof useQueryClient>
}) {
  const {
    jobId,
    targetId,
    visitPath,
    warning,
    prompt,
    localeParam,
    navigate,
    queryClient,
  } = options
  const handedOff = useRef('')
  useEffect(() => {
    if (!targetId || handedOff.current === jobId) return
    handedOff.current = jobId
    let active = true
    const started = performance.now()
    const detail = prefetchSession(queryClient, targetId).then(() =>
      performance.now(),
    )
    const list = queryClient
      .invalidateQueries({ queryKey: ['remote', 'sessions'] })
      .then(() => performance.now())
    void Promise.all([detail, list]).then(([detailAt, listAt]) => {
      if (!active) return
      if (prompt) rememberHandoffPrompt(targetId, prompt)
      if (visitPath) recordVisit(visitPath)
      if (warning) toast.warning(warning, { className: CARRY_TOAST })
      trace('session-new', {
        action: 'handoff',
        job: jobId,
        id: targetId,
        prefetch_ms: Math.round(detailAt - started),
        list_ms: Math.round(listAt - started),
      })
      void navigate({
        to: '/{-$locale}/console/sessions/$id',
        params: { locale: localeParam, id: targetId },
        replace: true,
      }).finally(() => clearJobSeed(jobId))
    })
    return () => {
      active = false
      handedOff.current = ''
    }
  }, [
    jobId,
    targetId,
    visitPath,
    warning,
    prompt,
    localeParam,
    navigate,
    queryClient,
  ])
}

export function NewSessionJobView({ jobId }: { jobId: string }) {
  const { t } = useLingui()
  const { locale } = useLocale()
  const localeParam = locale === 'en' ? undefined : locale
  const navigate = useNavigate()
  const queryClient = useQueryClient()
  const back = useGoBack({
    to: '/{-$locale}/console/sessions',
    params: { locale: localeParam },
  })
  const seed = useMemo(() => readJobSeed(jobId), [jobId])
  const before = useMemo(() => new Set(seed?.before ?? []), [seed])
  const [actionError, setActionError] = useState('')
  const [retrying, setRetrying] = useState(false)
  const { trust, trusting } = useAgyTrust(jobId, setActionError)
  const sessions = useSessions()

  // A local (optimistic) job renders from its seed only; polling starts once
  // the submit swaps in the real host job id.
  const local = isLocalNewSessionJob(jobId)
  const job = useQuery({
    queryKey: ['remote', 'session.new.job', jobId],
    enabled: !local && typeof window !== 'undefined' && Boolean(jobId),
    retry: (count, failure) => !isUnknownNewSessionJob(failure) && count < 2,
    refetchInterval: (query) => {
      const stage = query.state.data?.job.stage
      return stage === 'done' || stage === 'failed' ? false : 250
    },
    queryFn: async () =>
      (await hostRead('session.new.job', { job: jobId })) as {
        job: NewSessionJob
      },
  })

  const listedJob = sessions.data?.creating_jobs?.find((j) => j.job === jobId)
  const current = local ? undefined : (job.data?.job ?? listedJob)
  const unknown = !local && isUnknownNewSessionJob(job.error)

  useEffect(() => {
    if (current?.stage !== 'done') return
    void queryClient.invalidateQueries({ queryKey: ['remote', 'sessions'] })
  }, [current?.stage, queryClient])

  const lastStage = useRef('')
  useEffect(() => {
    const stage = current?.stage ?? (unknown ? 'unknown' : '')
    if (!stage || stage === lastStage.current) return
    lastStage.current = stage
    trace('session-new', { action: 'stage', job: jobId, stage })
  }, [current?.stage, unknown, jobId])

  const { targetId, visitPath } = resolveJobTargetSessionId(
    current,
    sessions.data?.sessions,
    before,
  )

  useJobHandoff({
    jobId,
    targetId,
    visitPath,
    warning: current?.warning,
    prompt: current?.prompt || seed?.prompt,
    localeParam,
    navigate,
    queryClient,
  })

  const prompt = current?.prompt || seed?.prompt || ''
  const repo = current?.repo || seed?.repo || ''
  const repoLabel =
    current?.repo_label || seed?.repoLabel || repo.split('/').pop() || ''
  const groupName = current?.group_name || seed?.groupName || ''
  const agentProfile = current?.agent_profile || seed?.agentProfile || ''
  const anchor = current?.anchor_session_id || seed?.anchor || ''
  const effectiveStage: NewSessionStage =
    current?.stage ?? (unknown ? 'failed' : 'creating')
  const failed = effectiveStage === 'failed' || unknown
  const errorMessage = unknown
    ? t`The previous session request expired. Start a new one.`
    : current?.error || actionError

  // a host job the retry supersedes; local ids never reached the host
  const replaceable = failed && !local && !unknown ? jobId : undefined

  const editAndResend = () => {
    clearJobSeed(jobId)
    setNewSessionDraft({
      preset:
        seed?.preset ??
        (anchor ? { repo, anchor, group: groupName || repoLabel } : undefined),
      repo,
      agent: agentProfile,
      prompt,
      groupName: groupName || undefined,
      notice: unknown
        ? t`The previous session request expired. Start a new one.`
        : undefined,
      replaces: replaceable,
    })
    void navigate({
      to: '/{-$locale}/console/sessions/$id',
      params: { locale: localeParam, id: NEW_SESSION_ID },
      replace: true,
    })
  }

  const retry = async () => {
    if (retrying || !prompt.trim() || (!repo && !anchor)) return
    setRetrying(true)
    setActionError('')
    try {
      const res = (await hostWrite('session.new', {
        ...(anchor
          ? {
              anchor_session_id: anchor,
              repo: repo || undefined,
              group_name: groupName || undefined,
            }
          : { repo, new_group: true }),
        prompt: prompt.trim(),
        agent_profile: agentProfile || undefined,
        replaces: replaceable,
      })) as { job: string }
      clearJobSeed(jobId)
      rememberJobSeed(res.job, {
        repo,
        repoLabel,
        agentProfile,
        prompt: prompt.trim(),
        groupName: groupName || undefined,
        anchor: anchor || undefined,
        preset: seed?.preset,
        before: seed?.before ?? [],
      })
      trace('session-new', { action: 'retry', job: res.job })
      void queryClient.invalidateQueries({ queryKey: ['remote', 'sessions'] })
      void navigate({
        to: '/{-$locale}/console/sessions/$id',
        params: { locale: localeParam, id: jobSessionId(res.job) },
        replace: true,
      })
    } catch (e) {
      setActionError((e as Error).message)
    } finally {
      setRetrying(false)
    }
  }

  const headerTitle =
    groupName ||
    (repoLabel ? `${t`New session`} · ${repoLabel}` : t`New session`)

  return (
    // the session page's frame (SessionDetail: header, thread, dock), so
    // the handoff swaps in the real session without moving the message
    <div
      data-testid="new-session-job-view"
      className="relative grid flex-1 grid-cols-[minmax(0,1fr)] grid-rows-[auto_minmax(0,1fr)_auto] gap-3 md:h-full md:min-h-0 md:gap-0 md:overflow-hidden"
    >
      <header
        data-testid="new-session-header"
        className={cn(
          detailBar,
          'sticky top-[var(--safe-top)] z-30 -mx-2.5 -mt-1 grid gap-1.5 px-2.5 md:relative md:mx-0 md:mt-0 md:shrink-0 md:px-[var(--page-x)]',
        )}
      >
        <div className={DETAIL_ROW}>
          <BackButton
            onClick={back}
            label={t({ message: 'Sessions', context: 'nav' })}
            className="-ml-2 md:hidden"
          />
          <div className="flex min-w-0 flex-1 items-center gap-2.5">
            <DetailTitle
              lead={
                repoLabel ? (
                  <RepoLeadAvatar
                    repo={repoLabel}
                    profile={agentProfile}
                    size={28}
                  />
                ) : (
                  <AgentAvatar profile={agentProfile} size={28} />
                )
              }
              title={headerTitle}
              subtitle={current?.branch}
            />
          </div>
        </div>
      </header>

      <div className="md:min-h-0 md:min-w-0 md:overflow-x-hidden md:overflow-y-auto md:overscroll-contain">
        <div className="grid min-w-0 grid-cols-[minmax(0,1fr)] content-start gap-2 md:min-h-full md:px-[var(--page-x)] md:py-3">
          {prompt ? (
            <div data-testid="new-session-first-prompt">
              <ChatThread
                messages={[{ role: 'user', text: prompt }]}
                start={0}
                busy={false}
              />
            </div>
          ) : null}

          <JobProgressCard
            current={current}
            effectiveStage={effectiveStage}
            unknown={unknown}
            errorMessage={errorMessage}
            failed={failed}
            canRetry={Boolean(prompt.trim() && (repo || anchor))}
            retrying={retrying}
            trusting={trusting}
            onTrust={() => void trust()}
            onRetry={() => void retry()}
            onEdit={editAndResend}
          />
        </div>
      </div>

      <div className="glass-composer sticky bottom-0 z-20 -mx-2.5 -mb-4 grid grid-cols-[minmax(0,1fr)] gap-1.5 px-2.5 pt-2 pb-[max(calc(env(safe-area-inset-bottom)+0.25rem),0.75rem)] md:relative md:z-20 md:mx-0 md:mb-0 md:shrink-0 md:gap-2 md:px-[var(--page-x)] md:pt-2 md:pb-4">
        <p className="flex min-h-12 items-center rounded-sheet bg-brand-soft px-4 text-body text-brand-label">
          {failed
            ? t`Creation did not finish. Retry or edit your message above.`
            : t`You can continue chatting here as soon as the session is ready…`}
        </p>
      </div>
    </div>
  )
}
