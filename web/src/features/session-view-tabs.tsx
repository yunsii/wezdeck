// 收件箱 · 进行中 · 全部 over the 会话 list (session-views), in equal thirds.
// Each count is a corner badge on its label (the views' active rows; 收件箱
// is amber while anything waits on you, green when only results are left;
// none at 0). The badge hangs off the label and takes no room, so a count
// coming, going or gaining a digit never moves a label. Tapping the open tab
// re-reads its view (handled rows drop out). Wide: the list column's foot
// (the head stays level with the detail header); phone: the sticky list head.
// The selected block slides to the new tab (SlideIndicator, on the
// compositor); the list swaps a frame later, so its render cannot stall it.
import { useLingui } from '@lingui/react/macro'

import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'
import { SlideIndicator, afterPaint } from '#/lib/slide-indicator'
import { cn } from '#/lib/utils'
import { useSessions } from './console-sessions'
import { useSessionNav } from './session-switcher'
import { resetQueue, setSessionView, useSessionView } from './session-views'
import type { SessionView } from './session-views'

const BADGE = {
  waiting: 'bg-brand-waiting text-on-waiting',
  done: 'bg-brand-done text-on-done',
  running: 'bg-brand-running text-on-running',
} as const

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
      className="relative grid w-full min-w-0 grid-cols-3 gap-1"
    >
      <SlideIndicator value={view} className="rounded-control bg-brand-soft" />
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
            data-slide-key={tab.view}
            data-count={tab.count}
            onClick={() => {
              if (active) resetQueue()
              else afterPaint(() => setSessionView(tab.view))
              trace('session-follow', {
                action: active ? 'view-reread' : 'view-switch',
                view: tab.view,
                from: view,
                count: tab.count ?? -1,
              })
            }}
            className={cn(
              'relative flex h-8 min-w-0 cursor-pointer items-center justify-center rounded-control px-4 text-caption outline-none focus-visible:ring-2 focus-visible:ring-brand-running',
              active
                ? 'font-semibold text-brand-text'
                : 'text-brand-muted hover:bg-brand-edge/40',
            )}
          >
            <span className="relative inline-flex min-w-0">
              <span className="truncate">{tab.label}</span>
              {tab.tone && tab.count ? (
                <span
                  data-count-badge
                  data-tone={tab.tone}
                  className={cn(
                    'absolute top-0 left-full ml-0.5 inline-flex h-4 min-w-4 -translate-y-1/2 items-center justify-center rounded-full px-1 text-meta leading-none font-semibold tabular-nums',
                    BADGE[tab.tone],
                  )}
                >
                  {tab.count}
                </span>
              ) : null}
            </span>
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
