import { useRouter } from '@tanstack/react-router'
import { useCallback, useLayoutEffect, useRef } from 'react'
import type { RefObject } from 'react'

import { trace } from '#/lib/client-trace'

const isSessionList = (path: string) => /\/console\/sessions\/?$/.test(path)
const isWideViewport = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(min-width: 768px)').matches

// Android can close the detail's keyboard after the list renders; keep the
// saved list position through that viewport resize.
function settleAfterReturn(el: HTMLDivElement, target: number) {
  let active = true
  let resizeFrame = 0
  let checkFrame = 0
  const started = performance.now()
  const previousAnchor = el.style.overflowAnchor
  el.style.overflowAnchor = 'none'
  const correct = (reason: string) => {
    if (!active || !isSessionList(window.location.pathname)) return
    const before = el.scrollTop
    if (Math.abs(before - target) < 2) return
    el.scrollTop = target
    trace('session-list-scroll-correct', {
      reason,
      before,
      target,
      actual: el.scrollTop,
      height: el.scrollHeight,
      client: el.clientHeight,
    })
  }
  const onScroll = () => correct('scroll')
  const checkFrameUntilSettled = () => {
    correct('frame')
    if (active && performance.now() - started < 200)
      checkFrame = requestAnimationFrame(checkFrameUntilSettled)
  }
  const onResize = () => {
    cancelAnimationFrame(resizeFrame)
    resizeFrame = requestAnimationFrame(() => correct('viewport'))
  }
  const stop = () => {
    if (!active) return
    active = false
    cancelAnimationFrame(resizeFrame)
    cancelAnimationFrame(checkFrame)
    clearTimeout(timer)
    el.style.overflowAnchor = previousAnchor
    el.removeEventListener('scroll', onScroll)
    window.removeEventListener('resize', onResize)
    window.visualViewport?.removeEventListener('resize', onResize)
    window.removeEventListener('pointerdown', stop, true)
    window.removeEventListener('touchstart', stop, true)
    window.removeEventListener('wheel', stop, true)
    window.removeEventListener('keydown', stop, true)
  }
  const timer = window.setTimeout(() => {
    correct('settled')
    stop()
  }, 1_000)
  el.addEventListener('scroll', onScroll, { passive: true })
  window.addEventListener('resize', onResize)
  window.visualViewport?.addEventListener('resize', onResize)
  window.addEventListener('pointerdown', stop, true)
  window.addEventListener('touchstart', stop, { capture: true, passive: true })
  window.addEventListener('wheel', stop, { capture: true, passive: true })
  window.addEventListener('keydown', stop, true)
  checkFrame = requestAnimationFrame(checkFrameUntilSettled)
  return stop
}

export function useSessionListScroll(
  scroller: RefObject<HTMLDivElement | null>,
  path: string,
) {
  const router = useRouter()
  const savedTop = useRef(0)
  const restorePending = useRef(false)
  const stopSettling = useRef<(() => void) | undefined>(undefined)

  useLayoutEffect(() => {
    const stopSaving = router.subscribe(
      'onBeforeLoad',
      ({ fromLocation, toLocation }) => {
        if (isSessionList(toLocation.pathname)) {
          if (
            fromLocation &&
            !isSessionList(fromLocation.pathname) &&
            !restorePending.current
          ) {
            // A refreshed or shared detail has no saved list position.
            savedTop.current = 0
            restorePending.current = true
          }
          return
        }
        if (!fromLocation || !isSessionList(fromLocation.pathname)) return
        stopSettling.current?.()
        savedTop.current = scroller.current?.scrollTop ?? 0
        restorePending.current = true
        trace('session-list-scroll-save', {
          top: savedTop.current,
          from: fromLocation.pathname,
          to: toLocation.pathname,
        })
      },
    )
    return () => {
      stopSettling.current?.()
      stopSaving()
    }
  }, [router, scroller])

  return useCallback(
    (el: HTMLDivElement | null) => {
      scroller.current = el
      if (
        !el ||
        !restorePending.current ||
        !isSessionList(path) ||
        isWideViewport()
      )
        return
      const target = savedTop.current
      el.scrollTop = target
      restorePending.current = false
      trace('session-list-scroll-restore', { target, actual: el.scrollTop })
      stopSettling.current?.()
      stopSettling.current = settleAfterReturn(el, target)
    },
    [path, scroller],
  )
}
