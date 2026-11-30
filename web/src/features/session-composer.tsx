// The session composer: wraps the shared MessageComposer primitive with
// session-specific slash commands, skill completion, diagnostics registration,
// and the ＋ tools sheet (images, commands, skills, sent history, clear).
import { useLingui } from '@lingui/react/macro'
import { SessionStaleNotice } from './session-detail-notices'
import { NoticeIcon } from '#/components/ui/notice-icon'
import { Link } from '@tanstack/react-router'
import { Check, Copy, Timer, UserRoundCheck } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { Button } from '#/components/ui/button'
import { setDiagnosticsPage, trace } from '#/lib/client-trace'
import { CommandPanel } from './session-commands'
import { useSkillCompletion } from './composer-complete'
import { useComposerSuggestions } from './composer-suggest-hook'
import { MAX_IMAGES } from './composer-images'
import { useSpaceToFocus } from './composer-keys'
import { MessageComposer, useRichDraft } from './message-composer'
import type { Outgoing } from './message-composer'
import { ComposerTools } from './session-composer-tools'

export type { Outgoing }

const draftKey = (id: string) => `wezdeck.draft.${id}`
const deliveryKey = (id: string) => `wezdeck.delivery.${id}`

/** An error line with a one-tap copy, for pasting it elsewhere. */
export function ErrorLine({ message }: { message: string }) {
  const { t } = useLingui()
  const displayMessage =
    message === 'tmux send-keys: client is read-only'
      ? t`tmux blocked keyboard input because its client is read-only. If your message is already in the terminal input, check it before retrying.`
      : message
  const [copied, setCopied] = useState(false)
  const copy = async () => {
    try {
      await navigator.clipboard.writeText(message)
      setCopied(true)
      setTimeout(() => setCopied(false), 1_500)
    } catch {
      setCopied(false)
    }
  }
  return (
    <p role="alert" className="deck-notice deck-notice-detail">
      <NoticeIcon tone="error" />
      <span className="min-w-0 flex-1 break-words select-text">
        {displayMessage}
      </span>
      <Button
        variant="plain"
        type="button"
        onClick={() => void copy()}
        aria-label={t`Copy error`}
        className="deck-notice-action inline-flex shrink-0 items-center gap-1"
      >
        {copied ? (
          <Check size={12} aria-hidden />
        ) : (
          <Copy size={12} aria-hidden />
        )}
        {copied ? t`Copied` : t`Copy`}
      </Button>
    </p>
  )
}

export function useComposer({
  id,
  onSend,
  diagnostics,
}: {
  /** session id: the unsent draft is kept per session */
  id: string
  onSend: (message: Outgoing) => Promise<boolean>
  /** page state merged into the diagnostics snapshot */
  diagnostics: () => Record<string, unknown>
}) {
  const [deliveryPolicy, setDeliveryPolicyState] =
    useState<NonNullable<Outgoing['deliveryPolicy']>>('immediate')
  useEffect(() => {
    try {
      const saved = localStorage.getItem(deliveryKey(id))
      setDeliveryPolicyState(
        saved === 'after_turn' || saved === 'after_review'
          ? saved
          : 'immediate',
      )
    } catch {
      setDeliveryPolicyState('immediate')
    }
  }, [id])
  const setDeliveryPolicy = (
    policy: NonNullable<Outgoing['deliveryPolicy']>,
  ) => {
    setDeliveryPolicyState(policy)
    try {
      localStorage.setItem(deliveryKey(id), policy)
    } catch {
      // The selection remains active for this page.
    }
  }
  const draft = useRichDraft({
    metricsScope: 'session',
    storageKey: draftKey(id),
    imageKey: id,
    onSend: (message) => onSend({ ...message, deliveryPolicy }),
    deferUpload: true,
  })
  const pageState = useRef(diagnostics)
  pageState.current = diagnostics
  useEffect(() => setDiagnosticsPage(() => pageState.current()), [])

  return {
    id,
    ...draft,
    deliveryPolicy,
    setDeliveryPolicy,
  }
}

export type Composer = ReturnType<typeof useComposer>

export function ComposerBox({
  composer,
  blocked,
  keysDisabled,
  running,
  writable,
  onRun,
  onNewConversation,
  onOpenSentHistory,
  onRecallLatest,
  unsettledCount = 0,
  deferredCount = 0,
  onOpenDeferred,
  commands,
  session,
}: {
  composer: Composer
  blocked: boolean
  /** false while a confirmation is pending so Enter / Esc / Ctrl+C still work */
  keysDisabled: boolean
  /** active foreground turn; Esc sends the same interrupt as the actions sheet */
  running: boolean
  /** this device may write: only then are image / diagnostics attachments offered */
  writable: boolean
  onRun: (
    action: 'key' | 'session.restart',
    args: Record<string, unknown>,
  ) => Promise<boolean>
  onNewConversation: () => Promise<boolean>
  onOpenSentHistory?: () => void
  onRecallLatest?: () => void
  unsettledCount?: number
  deferredCount?: number
  onOpenDeferred?: () => void
  /** Claude / Agy sessions: send a slash command, open 恢复会话 */
  commands?: { send: (text: string) => void; resume: () => void }
  /** the session reply: its agent and `skills_rev` drive the 能力 chip and `/` completion */
  session?: { agent?: string; skills_rev?: string }
}) {
  const { t } = useLingui()
  const [commandsOpen, setCommandsOpen] = useState(false)
  const [dismissedTiming, setDismissedTiming] = useState<string | null>(null)
  const complete = useSkillCompletion(composer, session)
  const suggest = useComposerSuggestions(composer, Boolean(complete.list))

  useSpaceToFocus()
  useEffect(() => {
    if (!running || keysDisabled) return
    const onEscape = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        event.defaultPrevented ||
        event.repeat ||
        event.isComposing ||
        event.ctrlKey ||
        event.altKey ||
        event.metaKey ||
        event.shiftKey ||
        document.querySelector(
          '[role=dialog], [role=alertdialog], [data-composer-expanded]',
        )
      )
        return
      const target = event.target as HTMLElement | null
      if (
        target?.closest('input, textarea, select, [contenteditable="true"]') &&
        target.id !== 'session-composer'
      )
        return
      event.preventDefault()
      event.stopImmediatePropagation()
      if (complete.list) complete.dismiss()
      if (suggest.open) suggest.dismiss()
      trace('session-controls', {
        action: 'interrupt',
        via: 'keyboard',
        picker: complete.list
          ? 'completion'
          : suggest.open
            ? 'suggestion'
            : 'none',
      })
      void onRun('key', { key: 'C-c', interrupt: true })
    }
    window.addEventListener('keydown', onEscape, true)
    return () => window.removeEventListener('keydown', onEscape, true)
  }, [running, keysDisabled, complete.list, suggest.open, onRun])
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return
      if (
        event.altKey &&
        !event.ctrlKey &&
        !event.metaKey &&
        !event.shiftKey &&
        (event.key === 'F5' ||
          event.code === 'KeyR' ||
          event.key.toLowerCase() === 'r')
      ) {
        if (
          keysDisabled ||
          document.querySelector('[role=dialog], [role=alertdialog]')
        )
          return
        event.preventDefault()
        void onRun('session.restart', { fresh: false })
        return
      }
      if (!(event.ctrlKey || event.metaKey) || event.altKey) return
      if (event.code !== 'KeyN') return
      event.preventDefault()
      if (event.shiftKey) void onRun('session.restart', { fresh: true })
      else void onNewConversation()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [keysDisabled, onNewConversation, onRun])
  return (
    <>
      {commands ? (
        <CommandPanel
          open={commandsOpen}
          agent={session?.agent}
          disabled={keysDisabled}
          onCommand={commands.send}
          onResume={commands.resume}
          onDraft={(text) => {
            composer.setText(text)
            composer.textareaRef.current?.focus()
          }}
          onClose={() => setCommandsOpen(false)}
        />
      ) : null}
      {complete.sheet}
      {composer.deliveryPolicy !== 'immediate' &&
      dismissedTiming !== `${composer.id}:${composer.deliveryPolicy}` ? (
        <Button
          variant="plain"
          size="none"
          type="button"
          className="mb-1 inline-flex min-h-7 items-center gap-1.5 self-start px-1 text-meta text-brand-waiting"
          onClick={() =>
            setDismissedTiming(`${composer.id}:${composer.deliveryPolicy}`)
          }
          title={t`Dismiss`}
        >
          {composer.deliveryPolicy === 'after_turn' ? (
            <Timer size={14} aria-hidden />
          ) : (
            <UserRoundCheck size={14} aria-hidden />
          )}
          {composer.deliveryPolicy === 'after_turn'
            ? t`Send after this turn`
            : t`Wait for my confirmation`}
        </Button>
      ) : null}
      <MessageComposer
        draft={composer}
        inputId="session-composer"
        expandable
        label={t`Message to the agent`}
        placeholder={t`Message`}
        writable={writable}
        blocked={blocked}
        picker={complete.list ?? suggest.list}
        inputProps={{
          ...complete.inputProps,
          role: complete.list || suggest.open ? 'combobox' : undefined,
          'aria-expanded': complete.list || suggest.open ? true : undefined,
          'aria-controls': complete.list
            ? 'composer-completions'
            : suggest.open
              ? 'composer-suggestions'
              : undefined,
          'aria-activedescendant': complete.list
            ? complete.inputProps['aria-activedescendant']
            : suggest.open && suggest.active >= 0
              ? `composer-suggestion-${suggest.active}`
              : undefined,
          onSelect: (event: React.SyntheticEvent<HTMLTextAreaElement>) => {
            complete.inputProps.onSelect(event)
            suggest.track(event.currentTarget.selectionStart)
          },
          onBlur: () => {
            complete.inputProps.onBlur()
            suggest.track(null)
          },
        }}
        onChangeTrack={(pos) => {
          complete.track(pos)
          suggest.track(pos)
        }}
        onExtraKeyDown={(event) => complete.key(event) || suggest.key(event)}
        onRecallLatest={onRecallLatest}
        leadingSlot={
          <ComposerTools
            writable={writable}
            canPickImage={composer.images.length < MAX_IMAGES}
            hasCommands={Boolean(commands)}
            hasSkills={complete.hasSkills}
            hasDraft={Boolean(composer.text || composer.images.length)}
            unsettledCount={unsettledCount}
            deferredCount={deferredCount}
            onOpenDeferred={onOpenDeferred}
            onPickImage={composer.pick}
            onCommands={() => setCommandsOpen(true)}
            onSkills={complete.openSkills}
            onSentHistory={onOpenSentHistory}
            onClear={() => composer.clear('menu')}
            deliveryPolicy={composer.deliveryPolicy}
            onDeliveryPolicy={(policy) => {
              setDismissedTiming(null)
              composer.setDeliveryPolicy(policy)
            }}
          />
        }
      />
    </>
  )
}

export function SessionComposerNotice({
  stale,
  staleAt,
  staleMessage,
  retryIn,
  error,
  blocked,
  readOnly,
  approved,
  locale,
}: {
  stale: boolean
  staleAt: string
  staleMessage?: string
  retryIn: number
  error: string
  blocked: string
  readOnly: boolean
  approved: boolean
  locale: 'en' | 'zh'
}) {
  const { t } = useLingui()
  return (
    <>
      {stale ? (
        <SessionStaleNotice staleAt={staleAt} message={staleMessage} />
      ) : null}
      {retryIn && !readOnly ? (
        <p role="status" className="text-meta text-brand-muted">
          {t`Someone just used the desk; sending in ${retryIn}s…`}
        </p>
      ) : error ? (
        <ErrorLine message={error} />
      ) : blocked && !readOnly ? (
        <p className="text-meta text-brand-muted">
          {blocked}{' '}
          {!approved ? (
            <Link
              to="/{-$locale}/console/me/$page"
              params={{
                locale: locale === 'en' ? undefined : locale,
                page: 'writing',
              }}
              className="text-brand-running"
            >
              {t`Open settings`}
            </Link>
          ) : null}
        </p>
      ) : null}
    </>
  )
}
