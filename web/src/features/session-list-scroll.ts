import { useRouter } from '@tanstack/react-router'
import { useCallback, useLayoutEffect, useRef } from 'react'
import type { RefObject } from 'react'

import { trace } from '#/lib/client-trace'

const isSessionList = (path: string) => /\/console\/sessions\/?$/.test(path)
const isWideViewport = () =>
  typeof window !== 'undefined' &&
  typeof window.matchMedia === 'function' &&
  window.matchMedia('(min-width: 768px)').matches

type ReturnSource = 'saved' | 'fallback'

/** the rows carrying the phone's last-opened mark (session-recent.ts) */
const tintedRows = (el: HTMLElement) =>
  [...el.querySelectorAll<HTMLElement>('[data-session] > .session-selection')]
    .map((mark) =>
      (
        mark.closest<HTMLElement>('[data-session]')?.dataset.session ?? ''
      ).slice(0, 8),
    )
    .join(',')

// Called as the scroller's ref with the page Outlet renders (console-shell
// passes its matches' path), so the list is in the DOM when its offset is
// set: set from the router's early location it landed on the previous page,
// clamped (64 px on 我的), and was corrected a frame later on every return.
//
// Android can close the detail's keyboard after the list renders; keep the
// saved list position through that viewport resize.
function settleAfterReturn(
  el: HTMLDivElement,
  target: number,
  source: ReturnSource,
) {
  let active = true
  let resizeFrame = 0
  let checkFrame = 0
  const started = performance.now()
  const startHeight = el.clientHeight
  const previousAnchor = el.style.overflowAnchor
  let firstFrameBefore: number | null = null
  let firstFrameAfter: number | null = null
  let firstCorrection = 'none'
  let maxDeviationPx = 0
  let corrections = 0
  let resizes = 0
  // the mark's row per frame: a return that showed it moving (2026-12-04)
  let tintFirst: string | null = null
  let tint = ''
  let tintSteps = 0
  const sampleTint = () => {
    // from the first frame with rows: before that nothing can carry it
    if (tintFirst === null && !el.querySelector('[data-session]')) return
    const now = tintedRows(el)
    if (tintFirst === null) tintFirst = now
    else if (now !== tint) tintSteps++
    tint = now
  }
  el.style.overflowAnchor = 'none'
  const correct = (reason: string) => {
    if (!active || !isSessionList(window.location.pathname)) return
    const before = el.scrollTop
    maxDeviationPx = Math.max(maxDeviationPx, Math.abs(before - target))
    if (Math.abs(before - target) < 2) return
    if (!corrections) firstCorrection = reason
    corrections++
    el.scrollTop = target
  }
  const onScroll = () => correct('scroll')
  const checkFrameUntilSettled = () => {
    if (firstFrameBefore === null) firstFrameBefore = Math.round(el.scrollTop)
    sampleTint()
    correct('frame')
    if (firstFrameAfter === null) firstFrameAfter = Math.round(el.scrollTop)
    if (active && performance.now() - started < 200)
      checkFrame = requestAnimationFrame(checkFrameUntilSettled)
  }
  const onResize = () => {
    resizes++
    cancelAnimationFrame(resizeFrame)
    resizeFrame = requestAnimationFrame(() => correct('viewport'))
  }
  const stop = (reason: 'settled' | 'interaction' | 'navigation') => {
    if (!active) return
    active = false
    cancelAnimationFrame(resizeFrame)
    cancelAnimationFrame(checkFrame)
    clearTimeout(timer)
    el.style.overflowAnchor = previousAnchor
    sampleTint()
    el.removeEventListener('scroll', onScroll)
    window.removeEventListener('resize', onResize)
    window.visualViewport?.removeEventListener('resize', onResize)
    window.removeEventListener('pointerdown', onInteraction, true)
    window.removeEventListener('touchstart', onInteraction, true)
    window.removeEventListener('wheel', onInteraction, true)
    window.removeEventListener('keydown', onInteraction, true)
    trace('session-list-return', {
      source,
      target,
      firstFrameBefore,
      firstFrameAfter,
      firstCorrection,
      maxDeviationPx: Math.round(maxDeviationPx),
      corrections,
      resizes,
      startHeight,
      endHeight: el.clientHeight,
      finalTop: Math.round(el.scrollTop),
      durationMs: Math.round(performance.now() - started),
      stop: reason,
      tintFirst,
      tintEnd: tint,
      tintSteps,
    })
  }
  const onInteraction = () => stop('interaction')
  const timer = window.setTimeout(() => {
    correct('settled')
    stop('settled')
  }, 1_000)
  el.addEventListener('scroll', onScroll, { passive: true })
  window.addEventListener('resize', onResize)
  window.visualViewport?.addEventListener('resize', onResize)
  window.addEventListener('pointerdown', onInteraction, true)
  window.addEventListener('touchstart', onInteraction, {
    capture: true,
    passive: true,
  })
  window.addEventListener('wheel', onInteraction, {
    capture: true,
    passive: true,
  })
  window.addEventListener('keydown', onInteraction, true)
  checkFrame = requestAnimationFrame(checkFrameUntilSettled)
  return () => stop('navigation')
}

export function useSessionListScroll(
  scroller: RefObject<HTMLDivElement | null>,
  path: string,
) {
  const router = useRouter()
  const savedTop = useRef(0)
  const restorePending = useRef(false)
  const restoreSource = useRef<ReturnSource>('fallback')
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
            restoreSource.current = 'fallback'
          }
          return
        }
        if (!fromLocation || !isSessionList(fromLocation.pathname)) return
        stopSettling.current?.()
        savedTop.current = scroller.current?.scrollTop ?? 0
        restorePending.current = true
        restoreSource.current = 'saved'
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
      const source = restoreSource.current
      el.scrollTop = target
      restorePending.current = false
      trace('session-list-scroll-restore', {
        source,
        target,
        actual: el.scrollTop,
      })
      stopSettling.current?.()
      stopSettling.current = settleAfterReturn(el, target, source)
    },
    [path, scroller],
  )
}
