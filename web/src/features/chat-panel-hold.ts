// Opening or closing a tool run's panel (chat-scroll.ts onToggle): hold the
// tapped row at its screen position through the animation, lend the room a
// closing panel gives up under the thread (the `end` sentinel) and trim it
// after. Each toggle traces `panel-toggle` with what the row did per frame.
import { trace } from '#/lib/client-trace'

/** a panel's open / close animation (motion-collapse) and a margin */
export const TOGGLE_HOLD_MS = 450

/** room a closed panel borrowed under the thread (the `end` sentinel) */
export const borrowed = (spacer: HTMLElement | null) =>
  parseFloat(spacer?.style.height ?? '') || 0

/** the scroll position of the thread's real end: the borrowed room is not content */
export const endTop = (el: HTMLElement, spacer: HTMLElement | null) =>
  el.scrollHeight - borrowed(spacer) - el.clientHeight

/**
 * Keep only the borrowed room still on screen: what scrolled off, or what
 * new content now fills, goes — nothing that shows moves. Returns what is
 * left (0: the thread reaches the bottom of the screen by itself).
 */
export function fitSpacer(el: HTMLElement, spacer: HTMLElement | null) {
  const lent = borrowed(spacer)
  if (!spacer || !lent) return 0
  const need = Math.max(
    0,
    Math.min(lent, el.scrollTop + el.clientHeight - (el.scrollHeight - lent)),
  )
  if (need < 0.5) spacer.style.removeProperty('height')
  else if (Math.abs(need - lent) >= 0.5) spacer.style.height = `${need}px`
  return need < 0.5 ? 0 : need
}

/**
 * After a close: keep at most half a screen of the room it gave up. More
 * glides away (the thread moves down into it), never so far that the tapped
 * row leaves the screen. Then `settled` decides about the bottom.
 */
function trimBorrowed(
  el: HTMLElement,
  trigger: HTMLElement,
  spacer: HTMLElement | null,
  settled: () => void,
) {
  const lent = fitSpacer(el, spacer)
  const box = el.getBoundingClientRect()
  const room = box.bottom - 8 - trigger.getBoundingClientRect().bottom
  const move = Math.max(0, Math.min(lent - el.clientHeight / 2, room))
  if (move < 1) return settled()
  const from = el.scrollTop
  const begin = performance.now()
  const frame = (now: number) => {
    const p = Math.min(1, (now - begin) / 260)
    el.scrollTop = from - move * (1 - (1 - p) ** 3)
    if (p < 1) requestAnimationFrame(frame)
    else {
      fitSpacer(el, spacer)
      settled()
    }
  }
  requestAnimationFrame(frame)
}

/** what the row did frame by frame during a hold (panel-toggle trace) */
type HoldStats = { frames: number; moved: number; worst: number }

/**
 * Keep a tapped panel trigger at its screen position through the panel's
 * open / close animation; when closing leaves no room below to scroll to,
 * grow `spacer` (the thread's end sentinel) by what is missing.
 */
function holdRow(
  el: HTMLElement,
  trigger: HTMLElement,
  spacer: HTMLElement | null,
  seen: HoldStats,
) {
  const top = trigger.getBoundingClientRect().top
  const until = performance.now() + TOGGLE_HOLD_MS
  const keep = () => {
    // unmounted under the hold (its panel closed): its box reads 0, and
    // "keeping" it scrolled the thread up by the row's offset every frame
    if (!trigger.isConnected) return
    const drift = trigger.getBoundingClientRect().top - top
    seen.frames++
    if (Math.abs(drift) >= 0.5) {
      // painted off its place since the last frame: the jitter a reader sees
      seen.moved++
      if (Math.abs(drift) > Math.abs(seen.worst)) seen.worst = Math.round(drift)
    }
    if (Math.abs(drift) >= 0.5) {
      const short = el.scrollTop + drift - (el.scrollHeight - el.clientHeight)
      if (short > 0 && spacer)
        spacer.style.height = `${borrowed(spacer) + short}px`
      el.scrollTop += drift
    }
    if (performance.now() < until) requestAnimationFrame(keep)
  }
  requestAnimationFrame(keep)
}

/**
 * A tool run's panel was tapped open or closed: hold its row on screen (with
 * the browser's scroll anchoring off meanwhile).
 * Closing lends the room the panel gives up before it shrinks (so the
 * browser never pulls the thread down to a shorter end); a run whose row was
 * scrolled past closes onto its row instead.
 */
export function panelToggled(
  el: HTMLElement,
  trigger: HTMLElement,
  spacer: HTMLElement | null,
  settled: () => void,
) {
  // the browser's scroll anchoring re-picks an anchor below the panel and
  // shifts the page as it changes height (measured: no script wrote
  // scrollTop, yet the row moved): off for the animation, our hold does it
  el.style.overflowAnchor = 'none'
  setTimeout(
    () => el.style.removeProperty('overflow-anchor'),
    TOGGLE_HOLD_MS + 50,
  )
  const closing = trigger.getAttribute('aria-expanded') === 'true'
  // closing: lend the room the panel gives up before it shrinks, so the
  // browser never pulls the thread down to a shorter end
  const panel = document.getElementById(
    trigger.getAttribute('aria-controls') ?? '',
  )
  if (closing && panel && spacer)
    spacer.style.height = `${borrowed(spacer) + panel.getBoundingClientRect().height}px`
  // a run scrolled past (its row above the screen) closes onto its row
  const above =
    trigger.getBoundingClientRect().top < el.getBoundingClientRect().top
  if (closing && above)
    setTimeout(() => {
      el.scrollTop +=
        trigger.getBoundingClientRect().top - el.getBoundingClientRect().top - 8
    }, TOGGLE_HOLD_MS)
  const seen: HoldStats = { frames: 0, moved: 0, worst: 0 }
  const grow = el.querySelector<HTMLElement>('[data-grow-box]')
  const held = grow?.style.height ? 1 : 0
  if (!(closing && above)) {
    holdRow(el, trigger, spacer, seen)
    // closing near the bottom: the lent room stays up to half a screen
    if (closing)
      setTimeout(
        () => trimBorrowed(el, trigger, spacer, settled),
        TOGGLE_HOLD_MS,
      )
  }
  // what the row actually did, for `wezdeck-host diag`: headless touch
  // emulation moved it where mouse / scripted clicks did not (2026-11-24),
  // so a phone's own numbers settle it
  const before = {
    row: Math.round(trigger.getBoundingClientRect().top),
    scrollTop: Math.round(el.scrollTop),
  }
  setTimeout(() => {
    trace('panel-toggle', {
      action: closing ? (above ? 'close-above' : 'close') : 'open',
      drift: Math.round(trigger.getBoundingClientRect().top) - before.row,
      scrollTop: [before.scrollTop, Math.round(el.scrollTop)],
      borrowed: Math.round(borrowed(spacer)),
      lost: !trigger.isConnected,
      // frames the row was painted off its place before the hold put it
      // back (drift above is only where it ended), the worst offset, and
      // whether the live thread's grow box held a height then and now
      frames: seen.frames,
      moved: seen.moved,
      worst: seen.worst,
      growHeld: [held, grow?.style.height ? 1 : 0],
    })
  }, TOGGLE_HOLD_MS + 100)
}
