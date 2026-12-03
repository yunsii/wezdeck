// Who moved the thread to its bottom? A reader scrolling back through the
// history was pulled to the newest line now and then (2026-12-01) and no
// trace said why. Every place that writes the thread's scroll position marks
// itself here first; a scroll that lands at the bottom from far above is
// traced as `chat-jump` with that source, or `external` when no code of ours
// wrote it (content above shrank and the browser clamped, scroll anchoring).
// An unmarked arrival that glided there (travelMs > 0) is the reader's own
// fling or smooth wheel: a clamp and scroll anchoring land in one event, and
// every smooth scroll of ours is marked. Those are traced as `reader`, so
// `external` keeps only the instant pulls — 1086 snapshots to 2026-12-03 held
// dozens of 300 → 40 px "external" jumps, all flings with userAgoMs ≈ travelMs.
import { trace } from '#/lib/client-trace'

export type OwnScrollSource =
  'landing' | 'settle' | 'jump' | 'follow' | 'hold' | 'keep-place'

/** further from the bottom than this, then at it: a jump, not a nudge */
export const JUMP_FROM_PX = 300
/** at the bottom: within this of the thread's end */
const AT_BOTTOM_PX = 48
/** a mark explains scrolls this long after it (a smooth scroll runs ~500 ms) */
const MARK_MS = 900

const marks = new WeakMap<
  HTMLElement,
  { source: OwnScrollSource; at: number }
>()

/** Call right before code (not the reader) writes `el`'s scroll position. */
export function markOwnScroll(el: HTMLElement, source: OwnScrollSource) {
  marks.set(el, { source, at: performance.now() })
}

/**
 * Whether code of ours just now (within MARK_MS) moved `el` somewhere other
 * than the bottom: the landing (latest turn on top) or holding the reader's
 * place. Settle / follow / jump / hold only ever move toward the end — and a
 * running thread marks one every arrival, so counting them hid the reader.
 */
export function ownScrollAwayRecent(el: HTMLElement, now = performance.now()) {
  const mark = marks.get(el)
  return (
    mark !== undefined &&
    now - mark.at < MARK_MS &&
    (mark.source === 'landing' || mark.source === 'keep-place')
  )
}

/**
 * A scroll away from the bottom that no code of ours wrote is the reader,
 * whatever the input: a Pad's trackpad (Android, 2026-12-03) scrolls the
 * thread with no wheel / touch / key event, so the thread stayed pinned and
 * the next arrival pulled the reader back down. The browser's own
 * corrections never move away from the end: a clamp moves toward it, scroll
 * anchoring keeps the distance, growth below moves nothing. Call the
 * returned check on every scroll; it is true for such a scroll unless
 * `seen()` (input already counted).
 */
export function watchReaderScroll(
  el: HTMLElement,
  gap: () => number,
  seen: () => boolean,
) {
  let last = { top: el.scrollTop, gap: gap() }
  return () => {
    const now = { top: el.scrollTop, gap: gap() }
    // both: up the page (content growing below moves neither) and further
    // from the end (anchoring after content above shrank keeps the distance)
    const away =
      now.top < last.top - 1 &&
      now.gap > last.gap + 1 &&
      !seen() &&
      !ownScrollAwayRecent(el)
    last = now
    return away
  }
}

export type JumpContext = {
  /** distance from the thread's real end (borrowed room excluded) */
  gap: () => number
  pinned: () => boolean
  /** performance.now() of the reader's latest wheel / touch / key */
  userAt: () => number
}

/** a far reading this recent still explains an arrival (a smooth scroll) */
const TRAVEL_MS = 1000

export type JumpState = {
  /** the previous scroll event's gap */
  last: number
  /** the latest gap at or beyond JUMP_FROM_PX, and when */
  far?: { gap: number; at: number }
}

export function jumpState(gap: number, now: number): JumpState {
  return { last: gap, far: gap >= JUMP_FROM_PX ? { gap, at: now } : undefined }
}

/**
 * Pure: one scroll event. A jump is an arrival at the bottom either straight
 * from far above (one event: a clamp, an instant write) or within TRAVEL_MS
 * of being far (a smooth scroll moves there over several frames).
 */
export function stepJump(
  state: JumpState,
  gap: number,
  now: number,
): { state: JumpState; jump?: { fromGap: number; travelMs: number } } {
  const arrived = state.last >= AT_BOTTOM_PX && gap < AT_BOTTOM_PX
  const next: JumpState = {
    last: gap,
    far: gap >= JUMP_FROM_PX ? { gap, at: now } : state.far,
  }
  if (!arrived) return { state: next }
  if (state.last >= JUMP_FROM_PX)
    return { state: next, jump: { fromGap: state.last, travelMs: 0 } }
  if (state.far && now - state.far.at < TRAVEL_MS)
    return {
      state: next,
      jump: { fromGap: state.far.gap, travelMs: now - state.far.at },
    }
  return { state: next }
}

/** who moved it: our mark, else a glide is the reader's, an instant pull not */
export function jumpSource(
  own: OwnScrollSource | undefined,
  travelMs: number,
): OwnScrollSource | 'reader' | 'external' {
  return own ?? (travelMs > 0 ? 'reader' : 'external')
}

/** Watch `el` and trace each jump to its bottom; returns the cleanup. */
export function watchJumps(el: HTMLElement, ctx: JumpContext) {
  let state = jumpState(ctx.gap(), performance.now())
  const onScroll = () => {
    const now = performance.now()
    const gap = ctx.gap()
    const step = stepJump(state, gap, now)
    state = step.state
    if (!step.jump) return
    const mark = marks.get(el)
    const own = mark && now - mark.at < MARK_MS ? mark : undefined
    trace('chat-jump', {
      source: jumpSource(own?.source, step.jump.travelMs),
      fromGap: Math.round(step.jump.fromGap),
      toGap: Math.round(gap),
      travelMs: Math.round(step.jump.travelMs),
      pinned: ctx.pinned(),
      userAgoMs: Math.round(now - ctx.userAt()),
      markAgoMs: own ? Math.round(now - own.at) : null,
    })
  }
  el.addEventListener('scroll', onScroll, { passive: true })
  return () => el.removeEventListener('scroll', onScroll)
}
