import {
  startTransition,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
} from 'react'

import { trace } from '#/lib/client-trace'
import { markOwnScroll } from './chat-jump-trace'
import { computeInitialFloor, estimateItemHeight } from './chat-height'
import type { Item } from './chat-thread'

const ITEM_CHUNK = 16
const BACKFILL_PX = 1200
/** a slice that never commits must not leave the browser's anchoring off */
const ANCHOR_RELEASE_MS = 1000

type SliceAnchor = { msg: string; y: number; release: number }

/** where `node` sits in the scroller's content (unchanged by scrolling) */
const contentY = (scroller: HTMLElement, node: HTMLElement) =>
  node.getBoundingClientRect().top -
  scroller.getBoundingClientRect().top +
  scroller.scrollTop

/**
 * Before a slice of older messages mounts above the reader: note the first
 * message on screen by its place in the content, and turn the browser's
 * scroll anchoring off until the slice is in. Left to the browser, a slice
 * mounted during a fling did not move the page down (ego, 2026-12-04: top
 * 133 → 90 with 1234 px mounted above), the reader stayed at the top, the
 * next slice and the next page followed at once — the history shot up.
 */
function holdSlice(
  scroller: HTMLElement,
  expired: () => void,
): SliceAnchor | null {
  const top = scroller.getBoundingClientRect().top
  for (const node of scroller.querySelectorAll<HTMLElement>('[data-msg]')) {
    if (node.getBoundingClientRect().bottom <= top + 4) continue
    scroller.style.overflowAnchor = 'none'
    return {
      msg: node.dataset.msg ?? '',
      y: contentY(scroller, node),
      release: window.setTimeout(() => {
        scroller.style.removeProperty('overflow-anchor')
        expired()
      }, ANCHOR_RELEASE_MS),
    }
  }
  return null
}

/** Mount the newest messages first; fetch-page history waits for upward reading. */
export function useProgressiveFloor(items: Array<Item>, start: number) {
  const first = computeInitialFloor(items, start)
  const initialPageStart = useRef<number | null>(null)
  const top = useRef<HTMLSpanElement>(null)
  if (initialPageStart.current === null && items.length)
    initialPageStart.current = start
  const [floor, setFloor] = useState<number | null>(null)
  // The first floor sticks: re-estimated each render, a long reply arriving
  // raised it (fewer earlier messages "fill a screen") and unmounted the
  // ones on screen for a frame — the thread collapsed to one screen and the
  // queued bubble jumped 145 px up and back (session-queued-handoff, 2026-12-04).
  if (floor === null && items.length) setFloor(first)
  const prevStart = useRef(start)
  const prepended = start < prevStart.current
  // A manually fetched earlier page must mount before its anchor is restored.
  if (prepended && floor !== -Infinity) setFloor(-Infinity)
  prevStart.current = start
  const current = prepended ? -Infinity : (floor ?? first)
  const slice = useRef<SliceAnchor | null>(null)
  // the slice is in (before paint): move the reader down by what mounted
  // above the noted message, wherever the fling has taken them meanwhile
  useLayoutEffect(() => {
    const held = slice.current
    const scroller = top.current?.closest<HTMLElement>('.overflow-y-auto')
    if (!held || !scroller) return
    slice.current = null
    window.clearTimeout(held.release)
    const node = scroller.querySelector<HTMLElement>(`[data-msg="${held.msg}"]`)
    const shift = node ? contentY(scroller, node) - held.y : 0
    if (Math.abs(shift) >= 0.5) {
      markOwnScroll(scroller, 'keep-place')
      scroller.scrollTop += shift
    }
    scroller.style.removeProperty('overflow-anchor')
    trace('chat-backfill-anchor', {
      shift: Math.round(shift),
      found: node !== null,
      scrollTop: Math.round(scroller.scrollTop),
    })
  }, [current])
  useEffect(() => {
    if (current === -Infinity) return
    const scroller = top.current?.closest<HTMLElement>('.overflow-y-auto')
    if (!scroller) return
    const step = () => {
      if (!slice.current)
        slice.current = holdSlice(scroller, () => {
          slice.current = null
        })
      startTransition(() =>
        setFloor((was) => {
          const at = was ?? first
          const pos = items.findIndex((item) => start + item.index >= at)
          if (pos <= 0) return -Infinity
          let next = pos
          let height = 0
          while (
            next > 0 &&
            pos - next < ITEM_CHUNK &&
            (next === pos || height < BACKFILL_PX)
          ) {
            next--
            height += estimateItemHeight(items[next]) + 8
          }
          return next === 0 ? -Infinity : start + items[next].index
        }),
      )
    }
    let requested = false
    const nearTop = () => {
      if (requested || scroller.scrollTop > 160) return
      requested = true
      trace('chat-backfill', {
        from: current,
        start,
        scrollTop: Math.round(scroller.scrollTop),
      })
      step()
    }
    const onWheel = (event: WheelEvent) => {
      if (event.deltaY < 0) nearTop()
    }
    let touchY = 0
    const onTouchStart = (event: TouchEvent) => {
      touchY = event.touches.item(0)?.clientY ?? 0
    }
    const onTouchMove = (event: TouchEvent) => {
      if ((event.touches.item(0)?.clientY ?? 0) - touchY > 20) nearTop()
    }
    const onKey = (event: KeyboardEvent) => {
      if (
        ['ArrowUp', 'PageUp', 'Home'].includes(event.key) &&
        !(event.target as Element | null)?.closest(
          'input, textarea, select, [contenteditable="true"]',
        )
      )
        nearTop()
    }
    scroller.addEventListener('scroll', nearTop, { passive: true })
    scroller.addEventListener('wheel', onWheel, { passive: true })
    scroller.addEventListener('touchstart', onTouchStart, { passive: true })
    scroller.addEventListener('touchmove', onTouchMove, { passive: true })
    window.addEventListener('keydown', onKey)
    if (scroller.scrollHeight - scroller.clientHeight < 160) nearTop()
    return () => {
      scroller.removeEventListener('scroll', nearTop)
      scroller.removeEventListener('wheel', onWheel)
      scroller.removeEventListener('touchstart', onTouchStart)
      scroller.removeEventListener('touchmove', onTouchMove)
      window.removeEventListener('keydown', onKey)
    }
  }, [current, start])
  return {
    floor: current,
    initialPageStart: initialPageStart.current ?? start,
    top,
  }
}
