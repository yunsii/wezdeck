import { useLingui } from '@lingui/react/macro'
import { cn } from '#/lib/utils'
import type { SessionActivity, SessionCard } from './session-card'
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

export function UnreadBadge({ tone, n }: { tone: string; n: number }) {
  return (
    <span
      data-testid="chat-unread"
      data-tone={tone}
      className={cn(
        'inline-flex min-w-5 shrink-0 items-center justify-center rounded-full px-1.5 text-meta font-semibold tabular-nums',
        // the count badges' palette (deck.css --count-*, count-badge.tsx)
        tone === 'done'
          ? 'bg-(--count-done-bg) text-(color:--count-done-text)'
          : tone === 'error'
            ? 'bg-(--count-error-bg) text-(color:--count-error-text)'
            : 'bg-(--count-action-bg) text-(color:--count-action-text)',
      )}
    >
      {n}
    </span>
  )
}

export function useSubRowStatusLabel(session: SessionCard, tone: ChatTone) {
  const { t } = useLingui()
  return session.restart_pending
    ? t`Restarting…`
    : {
        idle: '',
        running: t`Working`,
        waiting: t`Waiting on you`,
        done: t`Done`,
        error: t`Failed`,
      }[tone]
}

export function SessionSubRowPreview({
  tone,
  statusLabel,
  draft,
  prompt,
  unread,
  activity,
}: {
  tone: ChatTone
  statusLabel: string
  draft: string
  prompt: string
  unread: boolean
  /** a running session's newest step: `prompt` is its text, rolled in */
  activity?: SessionActivity
}) {
  if (!statusLabel && !draft && !prompt)
    return <span aria-hidden className="h-5" />
  return (
    <span
      data-testid="session-preview"
      data-tone={tone}
      className="flex min-h-5 min-w-0 items-center justify-between gap-2 text-caption leading-5 text-brand-muted"
    >
      <span className="flex min-w-0 flex-1 items-center gap-1.5">
        {statusLabel ? (
          <span className={cn('shrink-0', statusToneClass(tone))}>
            {statusLabel}
          </span>
        ) : null}
        {draft ? <DraftPill /> : null}
        {prompt && tone === 'running' ? (
          <ActivityLine
            testId="session-activity"
            tone={tone}
            text={prompt}
            activity={activity}
          />
        ) : prompt ? (
          <span className="truncate">{prompt}</span>
        ) : null}
      </span>
      {unread ? <UnreadBadge tone={tone} n={1} /> : null}
    </span>
  )
}
