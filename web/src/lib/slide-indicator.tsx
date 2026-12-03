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

function itemOf(container: HTMLElement, key: string | undefined) {
  if (key === undefined) return null
  return container.querySelector<HTMLElement>(
    `[data-slide-key="${CSS.escape(key)}"]`,
  )
}

export function SlideIndicator({
  value,
  className,
}: {
  /** the chosen item's `data-slide-key`; undefined: none (hidden) */
  value: string | undefined
  className?: string
}) {
  const ref = useRef<HTMLSpanElement>(null)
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
    if (slide && prev && prev.key !== next.key && !still()) {
      el.style.transition = 'none'
      el.style.transform = `translate(${prev.x}px, ${prev.y}px) scale(${prev.w / next.w}, ${prev.h / next.h})`
      void el.offsetWidth
      el.style.transition = `transform ${MS}ms ${CURVE}`
    } else el.style.transition = 'none'
    el.style.transform = `translate(${next.x}px, ${next.y}px)`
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
  })

  useEffect(() => {
    const container = ref.current?.parentElement
    if (!container) return
    let timer = 0
    const onClick = (event: MouseEvent) => {
      // a modified click opens a new tab: nothing changes here
      if (event.metaKey || event.ctrlKey || event.shiftKey || event.button)
        return
      const item = (event.target as Element | null)?.closest<HTMLElement>(
        '[data-slide-key]',
      )
      const key = item?.dataset.slideKey
      if (!item || key === undefined || !container.contains(item)) return
      if (key === at.current?.key) return
      pending.current = key
      placeOn(item, key, true)
      clearTimeout(timer)
      timer = window.setTimeout(() => {
        pending.current = null
        sync(true)
      }, REFUSED_MS)
    }
    container.addEventListener('click', onClick, true)
    const observer = new ResizeObserver(() => sync(false))
    observer.observe(container)
    return () => {
      clearTimeout(timer)
      container.removeEventListener('click', onClick, true)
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
