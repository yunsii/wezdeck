// 收件箱 · 进行中 · 全部 over the 会话 list (session-views), in equal thirds.
// Each count is a corner badge on its label (the views' active rows; 收件箱
// is amber while anything waits on you, green when only results are left;
// none at 0). The badge hangs off the label and takes no room, so a count
// coming, going or gaining a digit never moves a label. Tapping the open tab
// re-reads its view (handled rows drop out). On top on every width, under
// the search (docs/web-ux.md §2), in the one segmented look: a track and a
// sliding thumb, counts as CountBadge corners.
// The selected block slides to the new tab (SlideIndicator, on the
// compositor); the list swaps a frame later, so its render cannot stall it.
import { useLingui } from '@lingui/react/macro'

import { Button } from '#/components/ui/button'
import { CountBadge } from '#/components/ui/count-badge'
import { trace } from '#/lib/client-trace'
import { SlideIndicator, afterPaint } from '#/lib/slide-indicator'
import { cn } from '#/lib/utils'
import { useSessions } from './console-sessions'
import { useSessionNav } from './session-switcher'
import { resetQueue, setSessionView, useSessionView } from './session-views'
import type { SessionView } from './session-views'

const BADGE = { waiting: 'action', done: 'done', running: 'running' } as const

export type ViewTab = {
  view: SessionView
  label: string
  count?: number
  tone?: 'waiting' | 'done' | 'running'
}

export function SessionViewTabs({ selected }: { selected?: string }) {
  const { t } = useLingui()
  const view = useSessionView()
  const nav = useSessionNav(selected ?? '')
  // no list yet (first paint, server render): the tabs are drawn all the
  // same, only without counts — hiding them left a 16 px strip and moved
  // every row 38 px down when the list came (docs/web-ux.md §8, 2026-12-05)
  const loaded = Boolean(useSessions().data)
  const problems =
    nav.queueOf('waiting').stops.length - nav.queueOf('done').stops.length
  const done = nav.queueOf('done').stops.length
  const running = nav.queueOf('running').stops.length
  const tabs: Array<ViewTab> = [
    {
      view: 'inbox',
      label: t`Inbox`,
      count: loaded ? problems + done : undefined,
      tone: problems ? 'waiting' : 'done',
    },
    {
      view: 'running',
      label: t`In progress`,
      count: loaded ? running : undefined,
      tone: 'running',
    },
    { view: 'all', label: t`All` },
  ]
  return (
    <ViewTabsBar
      tabs={tabs}
      value={view}
      onPick={(tab) => {
        const active = tab.view === view
        if (active) resetQueue()
        else afterPaint(() => setSessionView(tab.view))
        trace('session-follow', {
          action: active ? 'view-reread' : 'view-switch',
          view: tab.view,
          from: view,
          count: tab.count ?? -1,
        })
      }}
    />
  )
}

/** the tabs as drawn, no data: the list above and 交互调试 › 界面规范组件 */
export function ViewTabsBar({
  tabs,
  value,
  onPick,
}: {
  tabs: Array<ViewTab>
  value: SessionView
  onPick: (tab: ViewTab) => void
}) {
  const { t } = useLingui()
  return (
    <div
      role="tablist"
      aria-label={t`Session views`}
      data-testid="session-view-tabs"
      className="relative grid w-full min-w-0 grid-cols-3 rounded-card bg-[var(--segment-track)] p-[3px]"
    >
      <SlideIndicator
        value={value}
        className="rounded-control bg-[var(--segment-thumb)] shadow-[0_1px_2px_rgba(17,21,28,0.12)]"
      />
      {tabs.map((tab) => {
        const active = tab.view === value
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
            onClick={() => onPick(tab)}
            className={cn(
              'relative flex h-8 min-w-0 cursor-pointer items-center justify-center rounded-control px-4 text-caption outline-none focus-visible:ring-2 focus-visible:ring-brand-running',
              active
                ? 'font-semibold text-brand-text'
                : 'text-brand-muted hover:text-brand-text',
            )}
          >
            <span className="relative inline-flex min-w-0">
              <span className="truncate">{tab.label}</span>
              {tab.tone ? (
                <CountBadge
                  n={tab.count ?? 0}
                  tone={BADGE[tab.tone]}
                  corner
                  className="ml-0.5"
                />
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
