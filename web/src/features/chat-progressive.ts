import { startTransition, useEffect, useRef, useState } from 'react'

import { trace } from '#/lib/client-trace'
import { computeInitialFloor, estimateItemHeight } from './chat-height'
import type { Item } from './chat-thread'

const ITEM_CHUNK = 16
const BACKFILL_PX = 1200

/** Mount the newest messages first; fetch-page history waits for upward reading. */
export function useProgressiveFloor(items: Array<Item>, start: number) {
  const first = computeInitialFloor(items, start)
  const initialPageStart = useRef<number | null>(null)
  const top = useRef<HTMLSpanElement>(null)
  if (initialPageStart.current === null && items.length)
    initialPageStart.current = start
  const [floor, setFloor] = useState<number | null>(null)
  const prevStart = useRef(start)
  const prepended = start < prevStart.current
  // A manually fetched earlier page must mount before its anchor is restored.
  if (prepended && floor !== -Infinity) setFloor(-Infinity)
  prevStart.current = start
  const current = prepended ? -Infinity : (floor ?? first)
  useEffect(() => {
    if (current === -Infinity) return
    const scroller = top.current?.closest<HTMLElement>('.overflow-y-auto')
    if (!scroller) return
    const step = () =>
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
