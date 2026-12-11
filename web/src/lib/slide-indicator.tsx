// The selected block of a nav or tab group (the rail, the phone tab bar,
// 收件箱 / 进行中 / 全部, every Segmented): one element per group that slides
// to the chosen item, the items and the page swapping at once.
//
// It moves by a CSS transform transition (FLIP: placed at the new item, then
// eased in from where it stood), which the compositor runs: a list or page
// re-rendering on the main thread cannot hold it. A motion `layoutId` ran
// per frame in JS and stalled or skipped while the list re-rendered
// (2026-12-03). A click on an item moves it at once, before the app's state
// changes; callers that do heavy work on the switch run it `afterPaint`, so
// the slide is on the compositor first. If the value never follows the
// click (refused), it goes back.
//
// Items carry `data-slide-key`; the indicator is the first child of their
// positioned container and measures the item's box within it.
import type { PointerEvent as ReactPointerEvent } from 'react'
import { useEffect, useLayoutEffect, useRef } from 'react'

import { cn } from '#/lib/utils'

/** ms: styles/motion.css --motion-short, standard curve */
const MS = 150
const CURVE = 'cubic-bezier(0.2, 0, 0, 1)'
/** a click the value has not followed by then was refused */
const REFUSED_MS = 800

type Box = { key: string; x: number; y: number; w: number; h: number }

const still = () => matchMedia('(prefers-reduced-motion: reduce)').matches

/** run `work` after the next frame is painted: a slide started now is on
 *  the compositor by then, so a long render that follows cannot stall it */
export function afterPaint(work: () => void) {
  requestAnimationFrame(() => setTimeout(work, 0))
}

const itemSelector = (key: string) => `[data-slide-key="${CSS.escape(key)}"]`

/** ms an item may keep moving after a switch (a row opening in its new
 *  section, ROW_PRESENCE's medium + delay): the block follows it */
const FOLLOW_MS = 600

export function SlideIndicator({
  value,
  className,
  ms = MS,
  far,
  selector = itemSelector,
}: {
  /** the chosen item's `data-slide-key`; undefined: none (hidden) */
  value: string | undefined
  className?: string
  /** the slide's length (交互调试's slow motion) */
  ms?: number
  /** px: a jump farther than this fades in at the item instead of sliding
   *  — a long slide sweeps the tint over every row between */
  far?: number
  /** the CSS selector of a key's item (a list skips a row that is leaving) */
  selector?: (key: string) => string
}) {
  const itemOf = (container: HTMLElement, key: string | undefined) =>
    key === undefined
      ? null
      : container.querySelector<HTMLElement>(selector(key))
  const ref = useRef<HTMLSpanElement>(null)
  const follow = useRef(0)
  const at = useRef<Box | null>(null)
  /** the key a click moved to, until the value follows */
  const pending = useRef<string | null>(null)
  const now = useRef(value)
  now.current = value

  const placeOn = (item: HTMLElement | null, key: string, slide: boolean) => {
    const el = ref.current
    const container = el?.parentElement
    if (!el || !container) return
    const outer = container.getBoundingClientRect()
    const box = item?.getBoundingClientRect()
    // hidden (a display:none bar) or gone: no block
    if (!box?.width) {
      el.style.visibility = 'hidden'
      at.current = null
      return
    }
    const next = {
      key,
      x: box.left - outer.left - container.clientLeft,
      y: box.top - outer.top - container.clientTop,
      w: box.width,
      h: box.height,
    }
    const prev = at.current
    if (
      prev?.key === next.key &&
      Math.abs(prev.x - next.x) < 0.5 &&
      Math.abs(prev.y - next.y) < 0.5 &&
      Math.abs(prev.w - next.w) < 0.5 &&
      Math.abs(prev.h - next.h) < 0.5
    )
      return
    at.current = next
    el.style.visibility = 'visible'
    el.style.width = `${next.w}px`
    el.style.height = `${next.h}px`
    const to = `translate(${next.x}px, ${next.y}px)`
    const moved = slide && prev && prev.key !== next.key && !still()
    if (
      moved &&
      far !== undefined &&
      Math.hypot(prev.x - next.x, prev.y - next.y) > far
    ) {
      el.style.transition = 'none'
      el.style.opacity = '0'
      el.style.transform = to
      void el.offsetWidth
      el.style.transition = `opacity ${ms}ms ${CURVE}`
      el.style.opacity = '1'
      return
    }
    if (moved && next.h >= 1 && next.w >= 1) {
      el.style.transition = 'none'
      el.style.opacity = '1'
      el.style.transform = `translate(${prev.x}px, ${prev.y}px) scale(${prev.w / next.w}, ${prev.h / next.h})`
      void el.offsetWidth
      el.style.transition = `transform ${ms}ms ${CURVE}`
    } else if (!moved) {
      // the same item moved (a row above opened or closed): along with it,
      // unless a slide is still on its way there (it retargets smoothly)
      if (!el.style.transition.startsWith('transform'))
        el.style.transition = 'none'
    }
    el.style.transform = to
  }

  /** an item can move without a render here (a row opening, ROW_PRESENCE):
   *  re-measure every frame for a while after each change */
  const keepFollowing = () => {
    const until = performance.now() + FOLLOW_MS
    cancelAnimationFrame(follow.current)
    const step = () => {
      sync(false)
      if (performance.now() < until)
        follow.current = requestAnimationFrame(step)
    }
    follow.current = requestAnimationFrame(step)
  }

  /** to the clicked key while one is pending, else to the value */
  const sync = (slide: boolean) => {
    const container = ref.current?.parentElement
    if (!container) return
    const key = pending.current ?? now.current
    if (key === undefined) return placeOn(null, '', false)
    placeOn(itemOf(container, key), key, slide)
  }

  // every render: the value may have moved (a key, a swipe) or the items
  // resized (a count gaining a digit)
  useLayoutEffect(() => {
    if (pending.current === value) pending.current = null
    sync(true)
    keepFollowing()
  })

  useEffect(() => {
    const container = ref.current?.parentElement
    if (!container) return
    let timer = 0
    const itemAt = (event: MouseEvent) => {
      const item = (event.target as Element | null)?.closest<HTMLElement>(
        '[data-slide-key]',
      )
      const key = item?.dataset.slideKey
      return item && key !== undefined && container.contains(item)
        ? { item, key }
        : null
    }
    const onClick = (event: MouseEvent) => {
      // a modified click opens a new tab: nothing changes here
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.button)
        return
      const hit = itemAt(event)
      if (!hit) return
      // already there: the press moved it (onDown), or it is the open one
      if (hit.key !== pending.current) {
        if (hit.key === at.current?.key) return
        pending.current = hit.key
        placeOn(hit.item, hit.key, true)
        keepFollowing()
      }
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        pending.current = null
        sync(true)
      }, REFUSED_MS)
    }
    // A mouse or pen press moves the block at once, not on release: a click
    // is ~100 ms of press, and the row lit up (hover, then press) while the
    // block waited for it (2026-12-11, "highlights first, then slides"). The
    // press is the feedback, so a list under the block drops its press tint
    // (deck.css, data-press-slide). Released off the item or cancelled: back.
    // Touch keeps the click: a finger's press may start a scroll. Its press
    // tint goes instead (notePressSource below).
    const onDown = (event: PointerEvent) => {
      if (event.pointerType === 'touch' || event.button) return
      if (event.metaKey || event.ctrlKey || event.shiftKey) return
      const hit = itemAt(event)
      if (!hit || hit.key === at.current?.key) return
      pending.current = hit.key
      placeOn(hit.item, hit.key, true)
      keepFollowing()
      container.dataset.pressSlide = ''
      const end = (up: PointerEvent) => {
        window.removeEventListener('pointerup', end, true)
        window.removeEventListener('pointercancel', end, true)
        delete container.dataset.pressSlide
        const kept =
          up.type === 'pointerup' && hit.item.contains(up.target as Node)
        if (kept || pending.current !== hit.key) return
        pending.current = null
        sync(true)
      }
      window.addEventListener('pointerup', end, true)
      window.addEventListener('pointercancel', end, true)
    }
    container.addEventListener('pointerdown', onDown, true)
    container.addEventListener('click', onClick, true)
    // a finished slide: later moves of the same item track it exactly
    const el = ref.current
    const settle = (event: TransitionEvent) => {
      if (event.target === el && el) el.style.transition = 'none'
    }
    el?.addEventListener('transitionend', settle)
    const observer = new ResizeObserver(() => sync(false))
    observer.observe(container)
    return () => {
      clearTimeout(timer)
      cancelAnimationFrame(follow.current)
      el?.removeEventListener('transitionend', settle)
      container.removeEventListener('click', onClick, true)
      container.removeEventListener('pointerdown', onDown, true)
      observer.disconnect()
    }
    // the helpers read refs only
  }, [])

  return (
    <span
      ref={ref}
      aria-hidden
      data-slide-indicator
      className={cn(
        'pointer-events-none invisible absolute top-0 left-0 origin-top-left',
        className,
      )}
    />
  )
}

/** On a row list's container (`[data-row-indicator]`, onPointerDownCapture):
 * which kind of pointer pressed last. A finger's press shows no press tint
 * there (deck.css, data-press-by=touch): the block, or a phone's last-opened
 * mark, comes on the lift, and the press colour held until then lit the row
 * first — on a phone it stacked under the mark into a darker flash
 * (2026-12-11). Set on the list, not the block: a phone list draws none. The
 * mark outlives the press on purpose: Android drops :active a frame after
 * the click, and the next press of any kind overwrites it. */
export function notePressSource(event: ReactPointerEvent<HTMLElement>) {
  event.currentTarget.dataset.pressBy = event.pointerType
}
