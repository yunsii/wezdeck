// A list body that pages sideways through its views (phone / tablet touch),
// like a pager: once a drag goes sideways the list follows the finger and the
// next view (finger left) or the previous one (finger right) shows beside it,
// both opaque. Let go past COMMIT of the width (or flick) and the page slides
// over (medium); short of it, it springs back; past either end it moves only
// RESIST of the finger and springs back (`onSwitch` gets `to` undefined
// there). A view picked elsewhere (its tab) renders in a transition, so the
// tab's selected block keeps its frames, then slides in (short) where
// `slide`; inside a wide split it swaps at once (docs/web-motion.md).
// Vertical drags still scroll; a touch starting within EDGE px of the screen
// edge belongs to the system back gesture. The follow and the slides move one
// transform on the track (a CSS transition, compositor-run); the swap at the
// end commits in the same frame the transform resets (flushSync), so no frame
// shows the old view at rest or a blank. Rows carry no swipe actions; their
// right-click / long-press menus hold what the row swipes used to.
// Used by 会话 (session-view-swipe.tsx) and 工单 (ticket-view-swipe.tsx).
import {
  startTransition,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'
import { flushSync } from 'react-dom'

import { DURATION } from '#/lib/motion'

/** px from the screen edge left to the system back gesture */
const EDGE = 24
/** sideways travel past either end that is traced as `edge` */
const EDGE_TRACE = 56
/** share of the width that switches on release */
const COMMIT = 0.3
/** px / ms: a flick this fast switches however short */
const FLICK = 0.4
/** past either end the page moves this share of the finger */
const RESIST = 0.25
/** EASE.standard */
const CURVE = 'cubic-bezier(0.2, 0, 0, 1)'

type Peek<T> = {
  view: T
  /** 1: beside on the right (the next view), -1: on the left */
  side: 1 | -1
  /** px down the area: the peek starts at the visible top, not the list's */
  top: number
  /** a tab tap: the old view, sliding out */
  tap?: boolean
}

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches

function scrollerOf(el: HTMLElement): HTMLElement {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if (overflowY === 'auto' || overflowY === 'scroll') return node
  }
  return document.scrollingElement as HTMLElement
}

/** px of the area scrolled up under the scroller's top (or sticky head) */
function hiddenAbove(area: HTMLElement): number {
  const scroller = scrollerOf(area)
  const bar = scroller.querySelector('[data-testid=sticky-bar]')
  const top =
    bar && !area.contains(bar)
      ? bar.getBoundingClientRect().bottom
      : scroller === document.scrollingElement
        ? 0
        : scroller.getBoundingClientRect().top
  return Math.max(0, Math.round(top - area.getBoundingClientRect().top))
}

/** move the track to x px; ms 0 jumps. `done` after the slide; the
 * returned function ends the slide at once */
function move(
  el: HTMLElement,
  x: number,
  ms: number,
  done?: () => void,
): () => void {
  el.style.transition = ms ? `transform ${ms}ms ${CURVE}` : 'none'
  el.style.transform = x ? `translate3d(${x}px, 0, 0)` : ''
  if (!done) return () => {}
  if (!ms) {
    done()
    return () => {}
  }
  let over = false
  const end = () => {
    if (over) return
    over = true
    el.removeEventListener('transitionend', end)
    clearTimeout(timer)
    done()
  }
  el.addEventListener('transitionend', end)
  const timer = setTimeout(end, ms + 80)
  return end
}

export function ViewSwipeArea<T extends string>({
  enabled,
  slide,
  order,
  current,
  onSwitch,
  testId,
  render,
}: {
  enabled: boolean
  /** a tab tap slides the view in (phone); false: swaps at once (wide split) */
  slide: boolean
  order: ReadonlyArray<T>
  current: T
  /** `to` undefined: swiped past either end (nothing to switch to) */
  onSwitch: (to: T | undefined, from: T) => void
  testId: string
  /** a view's list (pure: called for the view shown and the one beside) */
  render: (view: T) => React.ReactNode
}) {
  const area = useRef<HTMLDivElement>(null)
  const track = useRef<HTMLDivElement>(null)
  const [shown, setShown] = useState(current)
  const [peek, setPeek] = useState<Peek<T> | null>(null)
  // read in the listeners: they stay put across renders
  const now = useRef({ order, shown, onSwitch })
  now.current = { order, shown, onSwitch }
  // the slide under way: a touch landing mid-slide ends it first, so a quick
  // second swipe pages on from the view it was landing on
  const settle = useRef<(() => void) | null>(null)

  // picked elsewhere (a tab): render the new view in a transition
  useEffect(() => {
    const from = now.current.shown
    const el = area.current
    if (current === from || !el) return
    const side = order.indexOf(current) > order.indexOf(from) ? 1 : -1
    const tap = slide && enabled && !still()
    startTransition(() => {
      setShown(current)
      setPeek(
        tap
          ? { view: from, side: -side as 1 | -1, top: hiddenAbove(el), tap }
          : null,
      )
    })
    // order / slide / enabled are read as of the tap
  }, [current])

  // …and slide it in: the old view starts where it was, the new one beside
  useLayoutEffect(() => {
    const el = area.current
    const t = track.current
    if (!peek?.tap || !el || !t) return
    if (peek.top) scrollerOf(el).scrollTop -= peek.top
    move(t, -peek.side * el.clientWidth, 0)
    t.getBoundingClientRect()
    settle.current = move(t, 0, DURATION.short * 1000, () => {
      settle.current = null
      setPeek(null)
    })
  }, [peek])

  useEffect(() => {
    const el = area.current
    const t = track.current
    if (!el || !t || !enabled) return
    let start: {
      x: number
      y: number
      axis?: 'x' | 'y'
      side?: 1 | -1
      top: number
      /** the last two moves, for the release speed */
      last: Array<{ x: number; at: number }>
    } | null = null
    // the rest of a touch goes to the element it began on, even once a
    // re-render took that element out of the page (the list's Loading… line,
    // a row replaced mid-swipe): there the area never heard the touchend and
    // the swipe was lost (2026-12-03). So follow the touch on that element.
    // (an SVG icon too: typed as HTMLElement only for the touch overloads)
    let held: HTMLElement | null = null
    const release = () => {
      held?.removeEventListener('touchmove', onMove)
      held?.removeEventListener('touchend', onEnd)
      held?.removeEventListener('touchcancel', onCancel)
      held = null
      start = null
    }
    const neighbour = (side: 1 | -1) => {
      const { order: views, shown: from } = now.current
      const index = views.indexOf(from) + side
      // .at(-1) wraps: index -1 must read as "no previous view"
      return index < 0 ? undefined : views.at(index)
    }
    const springBack = () => {
      settle.current = move(t, 0, still() ? 0 : DURATION.medium * 1000, () => {
        settle.current = null
        setPeek(null)
      })
    }
    const onStart = (event: TouchEvent) => {
      release()
      settle.current?.()
      const touch = event.touches[0]
      if (
        event.touches.length !== 1 ||
        touch.clientX <= EDGE ||
        touch.clientX >= window.innerWidth - EDGE ||
        !event.target
      )
        return
      start = { x: touch.clientX, y: touch.clientY, top: 0, last: [] }
      held = event.target as HTMLElement
      held.addEventListener('touchmove', onMove, { passive: false })
      held.addEventListener('touchend', onEnd, { passive: true })
      held.addEventListener('touchcancel', onCancel, { passive: true })
    }
    function onMove(event: TouchEvent) {
      const s = start
      if (!s || s.axis === 'y') return
      const touch = event.touches[0]
      const dx = touch.clientX - s.x
      if (!s.axis) {
        const ax = Math.abs(dx)
        const ay = Math.abs(touch.clientY - s.y)
        if (ax > ay + 4 && ax > 8) {
          s.axis = 'x'
          s.top = hiddenAbove(el!)
        } else if (ay > 8) s.axis = 'y'
        if (s.axis !== 'x') return
      }
      // the page follows the finger, not the scroll
      if (event.cancelable) event.preventDefault()
      const side = dx < 0 ? 1 : -1
      const to = neighbour(side)
      if (side !== s.side) {
        s.side = side
        setPeek(to ? { view: to, side, top: s.top } : null)
      }
      move(t!, to ? dx : dx * RESIST, 0)
      s.last = [...s.last.slice(-1), { x: touch.clientX, at: event.timeStamp }]
    }
    function onCancel() {
      const s = start
      release()
      if (s?.axis === 'x') springBack()
    }
    function onEnd(event: TouchEvent) {
      const s = start
      release()
      if (s?.axis !== 'x') return
      const touch = event.changedTouches[0]
      const dx = touch.clientX - s.x
      const side = dx < 0 ? 1 : -1
      const to = neighbour(side)
      const from = now.current.shown
      if (!to) {
        if (Math.abs(dx) >= EDGE_TRACE) now.current.onSwitch(undefined, from)
        return springBack()
      }
      const [a, b] = s.last as Array<{ x: number; at: number } | undefined>
      const speed = a && b && b.at > a.at ? (b.x - a.x) / (b.at - a.at) : 0
      const flick =
        Math.abs(speed) > FLICK && Math.sign(speed) === Math.sign(dx)
      if (Math.abs(dx) < el!.clientWidth * COMMIT && !flick) return springBack()
      settle.current = move(
        t!,
        -side * el!.clientWidth,
        still() ? 0 : DURATION.medium * 1000,
        () => {
          // the new view lands where the peek stood, in this same frame
          flushSync(() => {
            setShown(to)
            setPeek(null)
            now.current.onSwitch(to, from)
          })
          move(t!, 0, 0)
          if (s.top) scrollerOf(el!).scrollTop -= s.top
          settle.current = null
        },
      )
    }
    // capture: a row's context-menu trigger stops touchstart from bubbling
    el.addEventListener('touchstart', onStart, { capture: true, passive: true })
    return () => {
      el.removeEventListener('touchstart', onStart, { capture: true })
      release()
      move(t, 0, 0)
    }
  }, [enabled])

  return (
    <div
      ref={area}
      data-testid={testId}
      className="flex min-h-0 flex-1 flex-col overflow-x-clip"
    >
      <div ref={track} className="relative flex min-h-0 flex-1 flex-col">
        {render(shown)}
        {peek ? (
          <div
            aria-hidden
            inert
            data-view-peek={peek.view}
            className="absolute w-full"
            style={{ top: peek.top, left: `${peek.side * 100}%` }}
          >
            {render(peek.view)}
          </div>
        ) : null}
      </div>
    </div>
  )
}
