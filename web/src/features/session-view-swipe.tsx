// Swipe the 会话 list sideways to change view (phone / tablet touch): finger
// left → the next tab (收件箱 → 进行中 → 全部), right → the previous one; no
// wrap at either end. Vertical drags still scroll. A touch starting at a
// screen edge belongs to the system back gesture and is ignored. Rows carry
// no swipe actions of their own; their right-click / long-press menu holds
// 复制引用 / 新一轮 / 标为已读 (session-row-menu). Traced `session-follow`
// `action=view-switch via=swipe`.
import { useEffect, useRef } from 'react'

import { trace } from '#/lib/client-trace'
import { VIEW_ORDER, currentView, setSessionView } from './session-views'

/** px from the screen edge left to the system back gesture */
const EDGE = 24
/** horizontal travel that switches */
const SWITCH = 56

/** the list body: takes the rest of the column so an empty view swipes too */
export function ViewSwipeArea({
  enabled,
  children,
}: {
  enabled: boolean
  children: React.ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  useEffect(() => {
    const el = ref.current
    if (!el || !enabled) return
    let start: { x: number; y: number; axis?: 'x' | 'y' } | null = null
    const onStart = (event: TouchEvent) => {
      const touch = event.touches[0]
      start =
        event.touches.length === 1 &&
        touch.clientX > EDGE &&
        touch.clientX < window.innerWidth - EDGE
          ? { x: touch.clientX, y: touch.clientY }
          : null
    }
    const onMove = (event: TouchEvent) => {
      if (!start || start.axis) return
      const touch = event.touches[0]
      const dx = Math.abs(touch.clientX - start.x)
      const dy = Math.abs(touch.clientY - start.y)
      if (dx > dy + 4 && dx > 8) start.axis = 'x'
      else if (dy > 8) start.axis = 'y'
    }
    const onEnd = (event: TouchEvent) => {
      const s = start
      start = null
      if (s?.axis !== 'x') return
      const touch = event.changedTouches[0]
      const dx = touch.clientX - s.x
      const dy = touch.clientY - s.y
      if (Math.abs(dx) < SWITCH || Math.abs(dx) < Math.abs(dy) * 1.5) return
      const from = currentView()
      const index = VIEW_ORDER.indexOf(from) + (dx < 0 ? 1 : -1)
      // .at(-1) wraps: index -1 must read as "no previous view"
      const to = index < 0 ? undefined : VIEW_ORDER.at(index)
      trace('session-follow', {
        action: 'view-switch',
        via: 'swipe',
        view: to ?? from,
        from,
        edge: to ? undefined : true,
      })
      if (!to) return
      setSessionView(to)
      nudge(el, dx < 0 ? 'next' : 'prev')
    }
    const onCancel = () => {
      start = null
    }
    // capture: the row menu's trigger stops touchstart from bubbling
    const opts = { capture: true, passive: true }
    el.addEventListener('touchstart', onStart, opts)
    el.addEventListener('touchmove', onMove, opts)
    el.addEventListener('touchend', onEnd, opts)
    el.addEventListener('touchcancel', onCancel, opts)
    return () => {
      el.removeEventListener('touchstart', onStart, opts)
      el.removeEventListener('touchmove', onMove, opts)
      el.removeEventListener('touchend', onEnd, opts)
      el.removeEventListener('touchcancel', onCancel, opts)
    }
  }, [enabled])
  return (
    <div
      ref={ref}
      data-testid="session-view-swipe"
      className="flex min-h-0 flex-1 flex-col"
    >
      {children}
    </div>
  )
}

/** the new view slides in from the side the finger came from (motion.css) */
function nudge(el: HTMLElement, side: 'next' | 'prev') {
  // restart: a swipe during the last nudge plays it again from the start
  delete el.dataset.viewNudge
  void el.offsetWidth
  el.dataset.viewNudge = side
  // rows' own animations bubble here too: only the list's own end clears it
  const done = (event: AnimationEvent) => {
    if (event.target !== el) return
    el.removeEventListener('animationend', done)
    delete el.dataset.viewNudge
  }
  el.addEventListener('animationend', done)
}
