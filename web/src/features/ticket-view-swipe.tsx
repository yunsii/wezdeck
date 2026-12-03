// The 工单 list body: a sideways swipe walks the status keys 待处理 → 调研 →
// 已结束 → 全部 (the gesture: view-swipe.tsx). Traced `ticket-filter`
// `action=switch via=swipe` (`edge` when swiped past either end).
import { trace } from '#/lib/client-trace'
import type { TicketFilter } from './ticket-list-groups'
import { ViewSwipeArea } from './view-swipe'

/** the status keys, left to right */
const ORDER: ReadonlyArray<TicketFilter> = ['open', 'research', 'ended', 'all']

export function TicketViewSwipe({
  enabled,
  current,
  onChoose,
  children,
}: {
  enabled: boolean
  current: TicketFilter
  onChoose: (next: TicketFilter) => void
  children: React.ReactNode
}) {
  return (
    <ViewSwipeArea
      enabled={enabled}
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
    >
      {children}
    </ViewSwipeArea>
  )
}
