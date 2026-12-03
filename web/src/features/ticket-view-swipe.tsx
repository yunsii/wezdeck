// The 工单 list body: a sideways swipe pages the status keys 待处理 → 调研 →
// 已结束 → 全部 (the pager: view-swipe.tsx). Traced `ticket-filter`
// `action=switch via=swipe` (`edge` when swiped past either end).
import { trace } from '#/lib/client-trace'
import type { TicketFilter } from './ticket-list-groups'
import { ViewSwipeArea } from './view-swipe'

/** the status keys, left to right */
const ORDER: ReadonlyArray<TicketFilter> = ['open', 'research', 'ended', 'all']

export function TicketViewSwipe({
  enabled,
  slide,
  current,
  onChoose,
  render,
}: {
  enabled: boolean
  /** a key tap slides the list in (not inside the wide split) */
  slide: boolean
  current: TicketFilter
  onChoose: (next: TicketFilter) => void
  render: (filter: TicketFilter) => React.ReactNode
}) {
  return (
    <ViewSwipeArea<TicketFilter>
      enabled={enabled}
      slide={slide}
      order={ORDER}
      current={current}
      onSwitch={(to, from) => {
        trace('ticket-filter', {
          action: 'switch',
          via: 'swipe',
          view: to ?? from,
          from,
          edge: to ? undefined : true,
        })
        if (to) onChoose(to)
      }}
      testId="ticket-view-swipe"
      render={render}
    />
  )
}
