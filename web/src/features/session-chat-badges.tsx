import { useLingui } from '@lingui/react/macro'
import { cn } from '#/lib/utils'
import type { SessionActivity } from './session-card'
import { ActivityLine } from './session-activity-line'
import type { ChatTone } from './session-chats'

export const statusToneClass = (tone: ChatTone) =>
  cn(
    tone === 'waiting' && 'text-status-waiting',
    tone === 'done' && 'text-status-done',
    tone === 'error' && 'text-status-error',
    tone === 'running' && 'text-status-running',
    tone === 'idle' && 'text-brand-muted',
  )

export function DraftPill() {
  const { t } = useLingui()
  return (
    <span
      data-testid="chat-draft"
      className="inline-flex shrink-0 items-center rounded bg-brand-waiting/15 px-1.5 py-0.5 text-meta leading-none font-semibold text-status-waiting"
    >
      {t`Draft`}
    </span>
  )
}

export function useChatPreviewLabels() {
  const { t } = useLingui()
  return {
    waiting: t`Waiting on you`,
    needsConfirm: t`Needs a decision`,
    done: t`Done`,
    failed: t`Failed`,
    working: t`Working`,
    empty: t`No human message yet`,
    restarting: t`Restarting…`,
  }
}

/** line 2 of every row (a session, a group's member, a folded group): the
 *  draft mark and the message alone — the avatar's dot says the state */
export function RowPreview({
  tone,
  text,
  activity,
  draft,
}: {
  tone: ChatTone
  text: string
  /** a running session's newest step: `text` is its words, rolled in */
  activity?: SessionActivity
  draft: boolean
}) {
  return (
    <span className="flex min-w-0 flex-1 items-center gap-1.5">
      {draft ? <DraftPill /> : null}
      {tone === 'running' ? (
        <ActivityLine
          testId="chat-preview"
          tone={tone}
          text={text}
          activity={activity}
          className="text-brand-muted"
        />
      ) : (
        <span
          data-testid="chat-preview"
          data-tone={tone}
          className="min-w-0 truncate text-brand-muted"
        >
          {text}
        </span>
      )}
    </span>
  )
}
