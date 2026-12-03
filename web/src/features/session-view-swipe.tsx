// The 会话 list body: a sideways swipe pages 收件箱 → 进行中 → 全部 (the
// pager: view-swipe.tsx). Traced `session-follow` `action=view-switch
// via=swipe` (`edge` when swiped past either end).
import { trace } from '#/lib/client-trace'
import { VIEW_ORDER, setSessionView, useSessionView } from './session-views'
import type { SessionView } from './session-views'
import { ViewSwipeArea as SwipeArea } from './view-swipe'

/** the list body: takes the rest of the column so an empty view swipes too */
export function ViewSwipeArea({
  enabled,
  render,
}: {
  enabled: boolean
  render: (view: SessionView) => React.ReactNode
}) {
  const view = useSessionView()
  const onSwitch = (to: SessionView | undefined, from: SessionView) => {
    trace('session-follow', {
      action: 'view-switch',
      via: 'swipe',
      view: to ?? from,
      from,
      edge: to ? undefined : true,
    })
    if (to) setSessionView(to)
  }
  return (
    <SwipeArea<SessionView>
      enabled={enabled}
      order={VIEW_ORDER}
      current={view}
      onSwitch={onSwitch}
      testId="session-view-swipe"
      render={render}
    />
  )
}
