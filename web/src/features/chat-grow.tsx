// The live thread grows smoothly: a streaming reply lays out a line at a
// time, a new run of tool calls adds its whole block at once (measured: the
// turn line dropped 128 px and glided back). The box around the thread's
// items eases its height toward theirs on a critically damped spring — a
// new line changes its acceleration, never its speed (a quarter of what was
// left each frame lurched at every line of a streaming reply, 2026-12-03) —
// and marks itself `data-growing` meanwhile; a pinned thread then
// holds its end each frame instead of gliding after it (chat-scroll.ts), so
// the turn line under it stays put while everything above moves up smoothly.
// Shrinking eases the same way (a closing run and the reply under it
// nearly cancel). A queued message settling in (`.chat-settle`)
// snaps too, in the ResizeObserver callback before paint: its bubble sits
// below the box (chat-thread.tsx) and goes in the same frame, and easing the
// message in from the clip slid it 77 px up over five frames. The box holds
// only while the thread follows its bottom (no `data-unpinned` on the scroller, chat-scroll.ts): a held box
// cannot grow from above, so mounting earlier messages while the reader was
// up in the history clamped them to the bottom (2026-12-02).
import { useLayoutEffect, useRef, useState } from 'react'

import { markOwnScroll } from './chat-jump-trace'

/**
 * The first screen does not ease: the conversation lays out its earlier
 * messages and markdown for a while after it opens (measured on a running
 * session: 38 easing frames 0.8–1.45 s in, the bottom clipped and revealed
 * like a scroll down). Growth snaps until then.
 */
const LANDING_MS = 1500

/** the spring's natural frequency (rad/s): most of a line in ~0.25 s, no overshoot */
const OMEGA = 14

/**
 * While it clips, the box rounds its bottom like the bubbles (rounded-xl):
 * the clip edge cut the reply's rounded bottom straight, and it turned
 * round again each time the box caught up — every batch (2026-12-03). Only
 * while growing: clip-path clips sideways too (focus rings).
 */
const CLIP = 'inset(0 round 0 0 0.75rem 0.75rem)'

/**
 * The box's height in whole pixels, never a fraction: a pinned scroller holds
 * its end in whole pixels (scrollHeight and scrollTop round, at DPR 3 too),
 * so a fractional box left the turn line under it 0–1 px off — every frame of
 * an ease, and again with each batch of a streaming reply, it shimmered
 * (2026-12-11, a phone at DPR 3: 281 frames moved, steps up to 3 device px).
 * Rounded up, so the clip never cuts the last fraction of a line.
 */
const wholePx = (height: number) => `${Math.ceil(height - 0.01)}px`

const markGrowing = (box: HTMLElement, on: boolean) => {
  if (on) {
    box.setAttribute('data-growing', '')
    box.style.clipPath = CLIP
  } else {
    box.removeAttribute('data-growing')
    box.style.removeProperty('clip-path')
  }
}

/**
 * Did the list's last item move down since the last call? Then an item
 * above it grew (a reply still writing above a tool row). Easing or gliding
 * after that growth carried the row and everything under it a line down and
 * back up with each batch (22 px each line, 2026-12-03): the thread snaps to
 * keep them put instead (here and chat-scroll.ts).
 */
export function lastItemMoves(list: () => Element | null | undefined) {
  let tail: Element | null = null
  let top = 0
  return () => {
    const box = list()
    const item = box?.lastElementChild ?? null
    const now =
      box && item
        ? item.getBoundingClientRect().top - box.getBoundingClientRect().top
        : 0
    const moved = item !== null && item === tail && now > top + 0.5
    tail = item
    top = now
    return moved
  }
}

/**
 * Did the queued bubble (chat-pending.tsx, under the grow box) move down in
 * the scroller's content since the last call? A reply's new item lands in
 * the box above it with the box's own last item new, not moved, so the
 * pinned follow glided — the bubble dropped 41 px and slid back
 * (session-queued-handoff.cdp.test.ts, 2026-12-04); it snaps then too.
 */
export function queuedBubbleDrops(scroller: HTMLElement) {
  let bubble: Element | null = null
  let at = 0
  const check = () => {
    const now = scroller.querySelector('[data-pending]')
    const y = now
      ? now.getBoundingClientRect().top -
        scroller.getBoundingClientRect().top +
        scroller.scrollTop
      : 0
    const dropped = now !== null && now === bubble && y > at + 0.5
    bubble = now
    at = y
    return dropped
  }
  check()
  return check
}

export function SmoothGrow({
  active,
  className,
  children,
}: {
  /** the session is live (working, or messages still being revealed) */
  active: boolean
  /** the items' own layout (the thread's grid and gap) */
  className?: string
  children: React.ReactNode
}) {
  const outer = useRef<HTMLDivElement>(null)
  const inner = useRef<HTMLDivElement>(null)
  const [armedAt] = useState(() => performance.now() + LANDING_MS)
  useLayoutEffect(() => {
    const box = outer.current
    const content = inner.current
    if (!active || !box || !content || typeof ResizeObserver === 'undefined')
      return
    // when easing may start, on the page's performance.now() clock: tests
    // judge "no easing while landing" against this, not against when they
    // began to watch (a busy machine starts them late). Set here, not in
    // the JSX, so server and client render the same markup.
    box.dataset.landingUntil = String(Math.round(armedAt))
    if (matchMedia('(prefers-reduced-motion: reduce)').matches) return
    let shown = content.getBoundingClientRect().height
    let speed = 0 // px/s
    let last = 0
    let frame = 0
    let held = false
    // the height this ease started from: the clip edge's veil (chat.css)
    // covers only what it has uncovered since, never a row already shown
    let from = shown
    const fresh = (px: number) =>
      box.style.setProperty('--grow-fresh', `${Math.max(0, Math.round(px))}px`)
    const release = () => {
      box.style.removeProperty('height')
      box.style.removeProperty('overflow-y')
      markGrowing(box, false)
    }
    const step = (now: number) => {
      const target = content.getBoundingClientRect().height
      const left = target - shown
      const dt = Math.min(0.05, Math.max(0, (now - (last || now)) / 1000))
      last = now
      if (Math.abs(left) <= 0.5 && Math.abs(speed) < 8) {
        // at rest within half a pixel
        shown = target
        speed = 0
        frame = 0
        box.style.height = wholePx(shown)
        markGrowing(box, false)
        return
      }
      speed += (OMEGA * OMEGA * left - 2 * OMEGA * speed) * dt
      // shrinking eases too: a run of calls closes as the reply under it
      // starts, and the two nearly cancel — a snapped shrink dropped the
      // whole thread ~11 px for the few frames before the reply caught up
      // (2026-12-11, painted frames)
      shown =
        left > 0
          ? Math.min(target, shown + speed * dt)
          : Math.max(target, shown + speed * dt)
      if (shown === target) speed = 0
      box.style.height = wholePx(shown)
      fresh(shown - from)
      markGrowing(box, true)
      frame = requestAnimationFrame(step)
    }
    /** start easing from rest timing (speed carries over a running ease) */
    const ease = () => {
      if (frame) return
      last = 0
      from = shown
      frame = requestAnimationFrame(step)
    }
    // Until landing ends the box follows its content (no height): it used
    // to hold from the start and snap a frame later (rAF), so each growth
    // while a running session opened painted a frame cut off at the old
    // height — the pane blank, content, blank again (web-frame-probe
    // --status running, 2026-11-25). Held from then on, so a pinned thread
    // keeps its end while the box eases (chat-scroll.ts).
    const hold = () => {
      held = true
      shown = content.getBoundingClientRect().height
      speed = 0
      // clip the bottom only: a list's two-digit marker (11.) hangs left of
      // the box, and overflow: hidden cut its first digit down to a dot
      box.style.overflowY = 'clip'
      box.style.height = wholePx(shown)
    }
    const scroller = box.closest<HTMLElement>('.overflow-y-auto')
    const following = () => !scroller?.hasAttribute('data-unpinned')
    let armed = false
    const arm = () => {
      armed = true
      if (following()) hold()
    }
    const wait = armedAt - performance.now()
    const timer = wait > 0 ? setTimeout(arm, wait) : 0
    if (wait <= 0) arm()
    const settled = new WeakSet<Element>()
    const settling = () => {
      let fresh = false
      for (const row of content.querySelectorAll('.chat-settle'))
        if (!settled.has(row)) {
          settled.add(row)
          fresh = true
        }
      return fresh
    }
    // set the height now, this frame, and keep the reader's distance to the
    // end: chat-scroll.ts observes a shallower element, so its follow comes a
    // frame later and glided (the settled message slid 77 px up). The
    // `data-growing` frame still makes that late follow a hold, not a glide.
    const snap = (target: number) => {
      cancelAnimationFrame(frame)
      const gap = scroller
        ? scroller.scrollHeight - scroller.clientHeight - scroller.scrollTop
        : 0
      shown = target
      speed = 0
      box.style.height = wholePx(shown)
      fresh(0)
      if (scroller && following()) {
        markOwnScroll(scroller, 'hold')
        scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - gap
      }
      markGrowing(box, true)
      frame = requestAnimationFrame(() => {
        frame = 0
        markGrowing(box, false)
        // it grew again meanwhile: that observation found `frame` taken
        if (Math.abs(content.getBoundingClientRect().height - shown) > 0.5)
          ease()
      })
    }
    // An item above the last one grew (a reply still writing above a tool
    // row): eased, the clip pushed everything under it down a line and the
    // box carried it back — the row bobbed with every batch (measured: 22 px
    // down and back each line, 2026-12-03). Snapped, it stays put and the
    // text above moves up instead, like a pinned thread's turn line.
    const grewAbove = lastItemMoves(() => content)
    grewAbove()
    const observer = new ResizeObserver(() => {
      const above = grewAbove()
      if (!held) return
      const target = content.getBoundingClientRect().height
      if (settling() || above) snap(target)
      else ease()
    })
    observer.observe(content)
    const follow = new MutationObserver(() => {
      if (!armed || following() === held) return
      if (held) {
        held = false
        cancelAnimationFrame(frame)
        frame = 0
        speed = 0
        release()
      } else hold()
    })
    if (scroller)
      follow.observe(scroller, {
        attributes: true,
        attributeFilter: ['data-unpinned'],
      })
    return () => {
      follow.disconnect()
      observer.disconnect()
      clearTimeout(timer)
      cancelAnimationFrame(frame)
      release()
    }
  }, [active, armedAt])
  return (
    <div ref={outer} className="min-w-0" data-grow-box="">
      <div ref={inner} className={className}>
        {children}
      </div>
    </div>
  )
}
