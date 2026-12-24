// The session composer: wraps the shared MessageComposer primitive with
// session-specific slash commands, skill completion, diagnostics registration,
// and the ＋ tools sheet (images, commands, skills, sent history, clear).
import { MountOnOpen } from '#/components/ui/sheet'
import { writeErrorText } from './session-send-helpers'
import { useLingui } from '@lingui/react/macro'
import { SessionStaleNotice } from './session-detail-notices'
import { NoticeIcon } from '#/components/ui/notice-icon'
import { Link } from '@tanstack/react-router'
import { Check, Copy, Timer, UserRoundCheck, X } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { Button } from '#/components/ui/button'
import { setDiagnosticsPage, trace } from '#/lib/client-trace'
import { CommandPanel } from './session-commands'
import { useSkillCompletion } from './composer-complete'
import { useComposerSuggestions } from './composer-suggest-hook'
import { useFilePicker } from './composer-file-picker'
import { MAX_IMAGES } from './composer-images'
import { isNewKey, useSpaceToFocus } from './composer-keys'
import { useSessionInterruptKey } from './session-interrupt-key'
import { MessageComposer, useRichDraft } from './message-composer'
import type { Outgoing } from './message-composer'
import { ComposerTools } from './session-composer-tools'
import { adoptChatDraft } from '#/lib/session-ids'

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
  adoptChatDraft(id, draftKey)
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
  session?: {
    agent?: string
    skills_rev?: string
    running_kind?: string
    interrupt_pending?: boolean
  }
}) {
  const { t } = useLingui()
  const [commandsOpen, setCommandsOpen] = useState(false)
  const complete = useSkillCompletion(composer, session)
  const suggest = useComposerSuggestions(composer, Boolean(complete.list))
  const picker = useFilePicker(composer.id, composer.pick)

  useSpaceToFocus()
  useSessionInterruptKey({
    running,
    keysDisabled,
    agent: session?.agent,
    runningKind: session?.running_kind,
    interruptPending: session?.interrupt_pending,
    completionOpen: Boolean(complete.list),
    dismissCompletion: complete.dismiss,
    suggestionOpen: suggest.open,
    dismissSuggestion: suggest.dismiss,
    onInterrupt: () => void onRun('key', { key: 'C-c', interrupt: true }),
  })
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.defaultPrevented || event.isComposing || event.repeat) return
      if (!isNewKey(event)) return
      event.preventDefault()
      void onNewConversation()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [onNewConversation])
  return (
    <>
      {commands ? (
        <MountOnOpen open={commandsOpen}>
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
        </MountOnOpen>
      ) : null}
      {complete.sheet}
      {picker.inputs}
      {picker.hint}
      {composer.deliveryPolicy !== 'immediate' ? (
        // turns the timing off (back to 立即发送, remembered per session);
        // messages already queued keep their own timing
        <Button
          variant="plain"
          size="none"
          type="button"
          data-testid="send-timing-hint"
          data-policy={composer.deliveryPolicy}
          className="mb-1 inline-flex min-h-7 items-center gap-1.5 self-start px-1 text-meta text-status-waiting"
          onClick={() => {
            trace('send-timing', {
              action: 'off',
              via: 'hint',
              from: composer.deliveryPolicy,
            })
            composer.setDeliveryPolicy('immediate')
          }}
          title={t`Turn off: send immediately`}
        >
          {composer.deliveryPolicy === 'after_turn' ? (
            <Timer size={14} aria-hidden />
          ) : (
            <UserRoundCheck size={14} aria-hidden />
          )}
          {composer.deliveryPolicy === 'after_turn'
            ? t`Send after this turn`
            : t`Wait for my confirmation`}
          <X size={13} aria-hidden className="opacity-70" />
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
          // what Esc does here now: interrupt the running turn (the window
          // listener above) or blur the composer — for tests and debugging
          'data-esc': running ? 'interrupt' : 'blur',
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
            picking={picker.waiting}
            onOpenPicker={picker.open}
            pickedCount={composer.images.length}
            onCommands={() => setCommandsOpen(true)}
            onSkills={complete.openSkills}
            onSentHistory={onOpenSentHistory}
            onClear={() => composer.clear('menu')}
            deliveryPolicy={composer.deliveryPolicy}
            onDeliveryPolicy={composer.setDeliveryPolicy}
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
        <ErrorLine
          message={writeErrorText(
            error,
            (unsent) =>
              t`The terminal's input box holds unsent text (${unsent}), so the dialog cannot be answered. Delete it in the terminal, then try again.`,
          )}
        />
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
              className="text-status-running"
            >
              {t`Open settings`}
            </Link>
          ) : null}
        </p>
      ) : null}
    </>
  )
}
