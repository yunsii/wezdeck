// 收件箱 · 进行中 · 全部 over the 会话 list (session-views). Replaces the
// status strip: the counts are the queues' active rows; 收件箱 shows ▲ while
// anything waits on you, ✓ when only results are left. Tapping the open tab
// re-reads its queue (handled rows drop out). Wide: the list column's foot
// (the head stays level with the detail header); phone: the sticky list head.
import { useLingui } from '@lingui/react/macro'

import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'
import { cn } from '#/lib/utils'
import { StatusDot } from './agent-avatar'
import { useSessions } from './console-sessions'
import { useSessionNav } from './session-switcher'
import { resetQueue, setSessionView, useSessionView } from './session-views'
import type { SessionView } from './session-views'

export function SessionViewTabs({ selected }: { selected?: string }) {
  const { t } = useLingui()
  const view = useSessionView()
  const nav = useSessionNav(selected ?? '')
  // no list yet (first paint, server render): no tabs, so the head keeps the
  // detail header's height until there is something to sort
  const loaded = Boolean(useSessions().data)
  const problems =
    nav.queueOf('waiting').stops.length - nav.queueOf('done').stops.length
  const done = nav.queueOf('done').stops.length
  const running = nav.queueOf('running').stops.length
  const tabs: Array<{
    view: SessionView
    label: string
    count?: number
    tone?: 'waiting' | 'done' | 'running'
  }> = [
    {
      view: 'inbox',
      label: t`Inbox`,
      count: problems + done,
      tone: problems ? 'waiting' : 'done',
    },
    { view: 'running', label: t`In progress`, count: running, tone: 'running' },
    { view: 'all', label: t`All` },
  ]
  if (!loaded) return null
  return (
    <div
      role="tablist"
      aria-label={t`Session views`}
      data-testid="session-view-tabs"
      className="flex min-w-0 items-center gap-1"
    >
      {tabs.map((tab) => {
        const active = tab.view === view
        return (
          <Button
            variant="plain"
            key={tab.view}
            type="button"
            role="tab"
            aria-selected={active}
            data-view={tab.view}
            data-count={tab.count}
            onClick={() => {
              if (active) resetQueue()
              else setSessionView(tab.view)
              trace('session-follow', {
                action: active ? 'view-reread' : 'view-switch',
                view: tab.view,
                from: view,
                count: tab.count ?? -1,
              })
            }}
            className={cn(
              'flex h-7 min-w-0 cursor-pointer items-center gap-1.5 rounded-control px-2.5 text-meta outline-none focus-visible:ring-2 focus-visible:ring-brand-running',
              active
                ? 'bg-brand-soft font-semibold text-brand-text'
                : 'text-brand-muted hover:bg-brand-edge/40',
            )}
          >
            {/* counted tabs keep their dot and a two-digit slot even at 0, so
                a count coming, going or gaining a digit never shifts the row */}
            {tab.tone ? (
              <StatusDot
                tone={tab.tone}
                size={8}
                className={tab.count ? undefined : 'invisible'}
              />
            ) : null}
            <span className="truncate">{tab.label}</span>
            {tab.tone ? (
              <span
                data-count-slot
                className="min-w-[2ch] text-left font-mono tabular-nums"
              >
                {tab.count || ''}
              </span>
            ) : null}
          </Button>
        )
      })}
    </div>
  )
}

/** a view with no rows (收件箱 / 进行中) */
export function ViewEmpty({ view }: { view: 'inbox' | 'running' }) {
  const { t } = useLingui()
  return (
    <p
      data-testid="queue-empty"
      className="px-4 py-12 text-center text-caption text-brand-muted"
    >
      {view === 'inbox'
        ? t`Nothing needs you right now.`
        : t`No session is running.`}
    </p>
  )
}
