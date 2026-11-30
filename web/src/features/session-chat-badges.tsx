import { useLingui } from '@lingui/react/macro'
import { cn } from '#/lib/utils'
import type { SessionCard } from './session-card'
import type { ChatTone } from './session-chats'

export function DraftPill() {
  const { t } = useLingui()
  return (
    <span
      data-testid="chat-draft"
      className="inline-flex shrink-0 items-center rounded bg-brand-waiting/15 px-1.5 py-0.5 text-meta leading-none font-semibold text-brand-waiting"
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
        'inline-flex min-w-5 items-center justify-center rounded-full px-1.5 text-meta font-semibold',
        tone === 'done'
          ? 'bg-brand-done text-[#0b1a12]'
          : tone === 'error'
            ? 'bg-brand-error text-white'
            : 'bg-brand-waiting text-[#1b1406]',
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
