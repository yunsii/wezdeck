import { useEffect } from 'react'
import type { RefObject } from 'react'

import { trace } from '#/lib/client-trace'
import {
  finishChatTyping,
  noteChatTypingInput,
  setChatTypingCurrent,
  startChatTypingDetail,
  takeChatTypingDetail,
} from '#/lib/chat-typing-trace'
import type { ChatTypingSummary } from '#/lib/chat-typing-trace'

type Measurement = {
  scrollTop: number
  scrollHeight: number
  clientHeight: number
  composerHeight: number
  viewportHeight: number
  anchorTop: number | null
  end: string | null
}

const COMPOSE_EVENTS = [
  'compositionstart',
  'compositionupdate',
  'compositionend',
] as const

const round = (n: number) => Math.round(n * 10) / 10

function visibleAnchor(scroller: HTMLElement) {
  const box = scroller.getBoundingClientRect()
  const node = document
    .elementFromPoint(
      box.left + box.width / 2,
      Math.min(box.bottom - 8, box.top + 24),
    )
    ?.closest<HTMLElement>('[data-msg]')
  if (node) return node
  const items = scroller.querySelectorAll<HTMLElement>('[data-msg]')
  let low = 0
  let high = items.length
  while (low < high) {
    const mid = (low + high) >> 1
    if (items[mid].getBoundingClientRect().bottom <= box.top + 4) low = mid + 1
    else high = mid
  }
  return low < items.length ? items.item(low) : undefined
}

function measureTyping(
  scroller: HTMLElement,
  scope: HTMLElement,
  textarea: HTMLTextAreaElement | null,
  anchor?: HTMLElement,
): Measurement {
  return {
    scrollTop: round(scroller.scrollTop),
    scrollHeight: round(scroller.scrollHeight),
    clientHeight: round(scroller.clientHeight),
    composerHeight: round(textarea?.form?.getBoundingClientRect().height ?? 0),
    viewportHeight: round(window.visualViewport?.height ?? innerHeight),
    anchorTop: anchor?.isConnected
      ? round(anchor.getBoundingClientRect().top)
      : null,
    end:
      scope.querySelector('[data-chat-end]')?.getAttribute('data-chat-end') ??
      null,
  }
}

/** one unexpected thread move while typing, with what the IME was doing */
function traceShift(before: Measurement, next: Measurement) {
  const typing = takeChatTypingDetail()
  if (!typing) return
  trace('chat-typing-shift', {
    scroll: round(next.scrollTop - before.scrollTop),
    anchor:
      next.anchorTop !== null && before.anchorTop !== null
        ? round(next.anchorTop - before.anchorTop)
        : null,
    composer: round(next.composerHeight - before.composerHeight),
    client: round(next.clientHeight - before.clientHeight),
    height: round(next.scrollHeight - before.scrollHeight),
    ...typing,
  })
}

function newTypingSummary(scroller: HTMLElement): ChatTypingSummary {
  const marker = scroller.querySelector<HTMLElement>('[data-chat-end]')
  const loaded = marker
    ? Number(marker.dataset.chatEnd) - Number(marker.dataset.chatStart)
    : NaN
  return {
    at: Date.now(),
    path: location.pathname,
    durationMs: 0,
    messages: Number.isFinite(loaded)
      ? loaded
      : scroller.querySelectorAll('[data-msg]').length,
    inputs: 0,
    viewportResizes: 0,
    composerResizes: 0,
    unpromptedScrolls: 0,
    maxScrollDeltaPx: 0,
    maxAnchorShiftPx: 0,
    unexpectedAnchorShiftPx: 0,
    frameGaps: 0,
    maxFrameGapMs: 0,
    longtasks: 0,
    maxLongtaskMs: 0,
    threadLayoutShifts: 0,
    maxLayoutShift: 0,
    holdCorrections: 0,
    maxHoldDeltaPx: 0,
    maxHoldFrameGapMs: 0,
  }
}

/** Observe the real mobile thread while its composer is focused, without reading draft text. */
export function useChatTypingObserver(
  end: RefObject<HTMLDivElement | null>,
  wide: boolean,
) {
  useEffect(() => {
    if (wide) return
    const scroller = end.current?.closest<HTMLElement>('.overflow-y-auto')
    const scope = end.current?.closest<HTMLElement>(
      '[data-testid=session-detail]',
    )
    if (!scroller || !scope) return

    let textarea: HTMLTextAreaElement | null = null
    let anchor: HTMLElement | undefined
    let summary: ChatTypingSummary | null = null
    let previous: Measurement | null = null
    let started = 0
    let lastGesture = 0
    let ignoreUntil = 0
    let probeUntil = 0
    let lastFrame = 0
    let frame = 0
    let sampleFrame = 0
    let sizes: ResizeObserver | undefined

    const measure = () => measureTyping(scroller, scope, textarea, anchor)
    const publish = () => {
      if (!summary) return
      summary.durationMs = Math.round(performance.now() - started)
      setChatTypingCurrent(summary)
    }
    const sample = () => {
      sampleFrame = 0
      if (!summary) return
      const now = performance.now()
      const next = measure()
      const before = previous
      previous = next
      if (!before) return
      const viewportChanged =
        Math.abs(next.viewportHeight - before.viewportHeight) >= 2 ||
        Math.abs(next.clientHeight - before.clientHeight) >= 2
      const composerChanged =
        Math.abs(next.composerHeight - before.composerHeight) >= 2
      if (viewportChanged) summary.viewportResizes += 1
      if (composerChanged) summary.composerResizes += 1
      if (viewportChanged || composerChanged) ignoreUntil = now + 700
      const scrollDelta = Math.abs(next.scrollTop - before.scrollTop)
      const anchorDelta =
        next.anchorTop !== null && before.anchorTop !== null
          ? Math.abs(next.anchorTop - before.anchorTop)
          : 0
      summary.maxAnchorShiftPx = Math.max(summary.maxAnchorShiftPx, anchorDelta)
      const userScrolling = now - lastGesture < 600
      const contentChanged =
        next.end !== before.end ||
        Boolean(scope.querySelector('[data-growing]'))
      if (!userScrolling && now > ignoreUntil && !contentChanged) {
        if (scrollDelta >= 4 || anchorDelta >= 4) traceShift(before, next)
        if (scrollDelta >= 4) {
          summary.unpromptedScrolls += 1
          summary.maxScrollDeltaPx = Math.max(
            summary.maxScrollDeltaPx,
            scrollDelta,
          )
        }
        summary.unexpectedAnchorShiftPx = Math.max(
          summary.unexpectedAnchorShiftPx,
          anchorDelta,
        )
      }
      if (userScrolling || contentChanged || !anchor?.isConnected) {
        anchor = visibleAnchor(scroller)
        previous = measure()
      }
      publish()
    }
    const schedule = () => {
      if (summary && !sampleFrame) sampleFrame = requestAnimationFrame(sample)
    }
    const tick = (now: number) => {
      frame = 0
      if (!summary || document.visibilityState !== 'visible') return
      const gap = now - lastFrame
      if (lastFrame && gap > 50) {
        summary.frameGaps += 1
        summary.maxFrameGapMs = Math.max(summary.maxFrameGapMs, Math.round(gap))
        publish()
      }
      lastFrame = now
      if (now < probeUntil) frame = requestAnimationFrame(tick)
    }
    const sampleFrames = (ms: number) => {
      probeUntil = Math.max(probeUntil, performance.now() + ms)
      if (!frame) {
        lastFrame = 0
        frame = requestAnimationFrame(tick)
      }
    }
    const stop = (reason: string) => {
      if (!summary) return
      cancelAnimationFrame(sampleFrame)
      sampleFrame = 0
      sample()
      summary.durationMs = Math.round(performance.now() - started)
      if (
        summary.inputs ||
        summary.viewportResizes ||
        summary.threadLayoutShifts
      ) {
        trace('chat-typing', { ...summary, reason })
        finishChatTyping(summary)
      } else setChatTypingCurrent(null)
      summary = null
      textarea = null
      anchor = undefined
      previous = null
      cancelAnimationFrame(frame)
      frame = 0
      sampleFrame = 0
      sizes?.disconnect()
    }
    const begin = (target: HTMLTextAreaElement) => {
      stop('replaced')
      textarea = target
      anchor = visibleAnchor(scroller)
      started = performance.now()
      ignoreUntil = started + 700
      summary = newTypingSummary(scroller)
      startChatTypingDetail()
      previous = measure()
      publish()
      sampleFrames(1_000)
      if (typeof ResizeObserver !== 'undefined') {
        sizes = new ResizeObserver(schedule)
        sizes.observe(scroller)
        if (target.form) sizes.observe(target.form)
      }
    }
    const onFocus = (event: FocusEvent) => {
      if (
        event.target instanceof HTMLTextAreaElement &&
        event.target.id === 'session-composer'
      )
        begin(event.target)
    }
    const onBlur = (event: FocusEvent) => {
      if (event.target === textarea) stop('blur')
    }
    const onInput = (event: Event) => {
      if (!summary || event.target !== textarea) return
      summary.inputs += 1
      noteChatTypingInput('input')
      sampleFrames(450)
      schedule()
      publish()
    }
    const onCompose = (event: Event) => {
      if (!summary || event.target !== textarea) return
      noteChatTypingInput(event.type === 'compositionend' ? 'end' : 'compose')
      sampleFrames(450)
      schedule()
    }
    const onGesture = () => {
      lastGesture = performance.now()
    }
    const onViewport = () => {
      if (!summary) return
      sampleFrames(700)
      schedule()
    }
    const onHidden = () => {
      if (document.visibilityState === 'hidden') stop('hidden')
      else if (
        !summary &&
        document.activeElement instanceof HTMLTextAreaElement &&
        document.activeElement.id === 'session-composer'
      )
        begin(document.activeElement)
    }
    const onPagehide = () => stop('pagehide')

    scope.addEventListener('focusin', onFocus)
    scope.addEventListener('focusout', onBlur)
    scope.addEventListener('input', onInput)
    for (const type of COMPOSE_EVENTS) scope.addEventListener(type, onCompose)
    scroller.addEventListener('scroll', schedule, { passive: true })
    scroller.addEventListener('touchmove', onGesture, { passive: true })
    scroller.addEventListener('wheel', onGesture, { passive: true })
    scroller.addEventListener('pointerdown', onGesture, { passive: true })
    window.visualViewport?.addEventListener('resize', onViewport)
    window.addEventListener('resize', onViewport)
    document.addEventListener('visibilitychange', onHidden)
    window.addEventListener('pagehide', onPagehide)
    if (
      document.activeElement instanceof HTMLTextAreaElement &&
      document.activeElement.id === 'session-composer'
    )
      begin(document.activeElement)
    return () => {
      stop('unmount')
      scope.removeEventListener('focusin', onFocus)
      scope.removeEventListener('focusout', onBlur)
      scope.removeEventListener('input', onInput)
      for (const type of COMPOSE_EVENTS)
        scope.removeEventListener(type, onCompose)
      scroller.removeEventListener('scroll', schedule)
      scroller.removeEventListener('touchmove', onGesture)
      scroller.removeEventListener('wheel', onGesture)
      scroller.removeEventListener('pointerdown', onGesture)
      window.visualViewport?.removeEventListener('resize', onViewport)
      window.removeEventListener('resize', onViewport)
      document.removeEventListener('visibilitychange', onHidden)
      window.removeEventListener('pagehide', onPagehide)
    }
  }, [end, wide])
}
