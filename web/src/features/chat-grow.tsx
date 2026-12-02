// The live thread grows smoothly: a streaming reply lays out a line at a
// time, a new run of tool calls adds its whole block at once (measured: the
// turn line dropped 128 px and glided back). The box around the thread's
// items eases its height toward theirs every frame — a quarter of what is
// left — and marks itself `data-growing` meanwhile; a pinned thread then
// holds its end each frame instead of gliding after it (chat-scroll.ts), so
// the turn line under it stays put while everything above moves up smoothly.
// Shrinking is immediate. A queued message settling in (`.chat-settle`)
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
    let frame = 0
    let held = false
    const release = () => {
      box.style.removeProperty('height')
      box.style.removeProperty('overflow-y')
      box.removeAttribute('data-growing')
    }
    const step = () => {
      const target = content.getBoundingClientRect().height
      const left = target - shown
      if (Math.abs(left) <= 0.5) {
        shown = target
        frame = 0
        box.style.height = `${shown}px`
        box.removeAttribute('data-growing')
        return
      }
      shown += left > 0 ? Math.max(0.5, left * 0.25) : left
      box.style.height = `${shown}px`
      box.setAttribute('data-growing', '')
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
      // clip the bottom only: a list's two-digit marker (11.) hangs left of
      // the box, and overflow: hidden cut its first digit down to a dot
      box.style.overflowY = 'clip'
      box.style.height = `${shown}px`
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
      box.style.height = `${shown}px`
      if (scroller && following()) {
        markOwnScroll(scroller, 'hold')
        scroller.scrollTop = scroller.scrollHeight - scroller.clientHeight - gap
      }
      box.setAttribute('data-growing', '')
      frame = requestAnimationFrame(() => {
        frame = 0
        box.removeAttribute('data-growing')
        // it grew again meanwhile: that observation found `frame` taken
        if (Math.abs(content.getBoundingClientRect().height - shown) > 0.5)
          frame = requestAnimationFrame(step)
      })
    }
    const observer = new ResizeObserver(() => {
      if (!held) return
      const target = content.getBoundingClientRect().height
      if (settling()) snap(target)
      else if (!frame) frame = requestAnimationFrame(step)
    })
    observer.observe(content)
    const follow = new MutationObserver(() => {
      if (!armed || following() === held) return
      if (held) {
        held = false
        cancelAnimationFrame(frame)
        frame = 0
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
    <div ref={outer} className="min-w-0">
      <div ref={inner} className={className}>
        {children}
      </div>
    </div>
  )
}
