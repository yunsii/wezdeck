// A list body that a sideways swipe walks through its views (phone / tablet
// touch): finger left → the next view in `order`, right → the previous one;
// no wrap at either end (`onSwitch` gets `to` undefined there). Vertical
// drags still scroll; a touch starting within EDGE px of the screen edge
// belongs to the system back gesture. The swap is instant, as a tab tap: a
// slide-in that faded from opacity 0 blanked the list for a frame and read
// as a flash on the phone (2026-12-03). Rows carry no swipe actions; their
// right-click / long-press menus hold what the row swipes used to.
// Used by 会话 (session-view-swipe.tsx) and 工单 (tickets-view.tsx).
import { useEffect, useRef } from 'react'

/** px from the screen edge left to the system back gesture */
const EDGE = 24
/** horizontal travel that switches */
const SWITCH = 56

export function ViewSwipeArea<T extends string>({
  enabled,
  order,
  current,
  onSwitch,
  testId,
  children,
}: {
  enabled: boolean
  order: ReadonlyArray<T>
  current: T
  /** `to` undefined: swiped past either end (nothing to switch to) */
  onSwitch: (to: T | undefined, from: T) => void
  testId: string
  children: React.ReactNode
}) {
  const ref = useRef<HTMLDivElement>(null)
  // read at touchend: the listeners stay put across renders
  const now = useRef({ order, current, onSwitch })
  now.current = { order, current, onSwitch }
  useEffect(() => {
    const el = ref.current
    if (!el || !enabled) return
    const opts = { passive: true }
    let start: { x: number; y: number; axis?: 'x' | 'y' } | null = null
    // the rest of a touch goes to the element it began on, even once a
    // re-render took that element out of the page (the list's Loading… line,
    // a row replaced mid-swipe): there the area never heard the touchend and
    // the swipe was lost (2026-12-03). So follow the touch on that element.
    // (an SVG icon too: typed as HTMLElement only for the touch overloads)
    let held: HTMLElement | null = null
    const release = () => {
      held?.removeEventListener('touchmove', onMove)
      held?.removeEventListener('touchend', onEnd)
      held?.removeEventListener('touchcancel', release)
      held = null
      start = null
    }
    const onStart = (event: TouchEvent) => {
      release()
      const touch = event.touches[0]
      if (
        event.touches.length !== 1 ||
        touch.clientX <= EDGE ||
        touch.clientX >= window.innerWidth - EDGE ||
        !event.target
      )
        return
      start = { x: touch.clientX, y: touch.clientY }
      held = event.target as HTMLElement
      held.addEventListener('touchmove', onMove, opts)
      held.addEventListener('touchend', onEnd, opts)
      held.addEventListener('touchcancel', release, opts)
    }
    function onMove(event: TouchEvent) {
      if (!start || start.axis) return
      const touch = event.touches[0]
      const dx = Math.abs(touch.clientX - start.x)
      const dy = Math.abs(touch.clientY - start.y)
      if (dx > dy + 4 && dx > 8) start.axis = 'x'
      else if (dy > 8) start.axis = 'y'
    }
    function onEnd(event: TouchEvent) {
      const s = start
      release()
      if (s?.axis !== 'x') return
      const touch = event.changedTouches[0]
      const dx = touch.clientX - s.x
      const dy = touch.clientY - s.y
      if (Math.abs(dx) < SWITCH || Math.abs(dx) < Math.abs(dy) * 1.5) return
      const { order: views, current: from, onSwitch: go } = now.current
      const index = views.indexOf(from) + (dx < 0 ? 1 : -1)
      // .at(-1) wraps: index -1 must read as "no previous view"
      go(index < 0 ? undefined : views.at(index), from)
    }
    // capture: a row's context-menu trigger stops touchstart from bubbling
    el.addEventListener('touchstart', onStart, { capture: true, passive: true })
    return () => {
      el.removeEventListener('touchstart', onStart, { capture: true })
      release()
    }
  }, [enabled])
  return (
    <div
      ref={ref}
      data-testid={testId}
      className="flex min-h-0 flex-1 flex-col"
    >
      {children}
    </div>
  )
}
