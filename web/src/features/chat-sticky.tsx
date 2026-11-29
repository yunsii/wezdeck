// Reading back through a long session, the question the visible replies
// answer has long scrolled away. Pin it at the top: once the user's message
// that owns the content at the top of the screen is fully out of view, show
// it as one truncated line; tapping it glides back to that message (shown in
// full, briefly highlighted). Hidden near the bottom and while that message is
// on screen. The bar sits in a zero-height sticky box, so showing or hiding
// it never moves the thread.
import { useLingui } from '@lingui/react/macro'
import { CornerLeftUp } from 'lucide-react'
import { AnimatePresence, m, useMotionValue } from 'motion/react'
import { useEffect, useRef, useState } from 'react'

import { trace } from '#/lib/client-trace'
import { DURATION, EASE } from '#/lib/motion'
import { useIsWidePhoneFirst } from '#/lib/use-media'
import { typedText } from './chat-attachments'
import type { Message } from './chat-thread'
import { Button } from '#/components/ui/button'

/** room the bar takes at the top (its height plus a little air) */
/** the sticky prompt's height (also the room chat-scroll leaves above a jump) */
export const BAR = 52
const NEAR_BOTTOM = 48
const STICKY_HYSTERESIS = 4
const HANDOFF_DISTANCE = 20
const JUMP_TIMEOUT_MS = 1_600
const stickyMotion = {
  initial: { opacity: 0, y: -3 },
  animate: {
    opacity: 1,
    y: 0,
    transition: { duration: DURATION.short, ease: EASE.enter },
  },
  exit: {
    opacity: 0,
    transition: { duration: DURATION.short, ease: EASE.standard },
  },
} as const

const reducedMotion = () =>
  matchMedia('(prefers-reduced-motion: reduce)').matches

export function StickyPrompt({
  end,
  messages,
  start,
  following,
}: {
  end: React.RefObject<HTMLDivElement | null>
  messages: Array<Message>
  /** absolute index of messages[0] */
  start: number
  /**
   * the thread is pinned to its bottom (chat-scroll): no bar. Geometry alone
   * flashed it — content landing under a pinned thread (a session switch,
   * a streaming reply) puts the bottom > NEAR_BOTTOM away for the few frames
   * the glide takes to catch up.
   */
  following: boolean
}) {
  const { t } = useLingui()
  const [owner, setOwner] = useState<number | null>(null)
  const box = useRef<HTMLDivElement>(null)
  const measuredOwner = useRef<number | null>(null)
  const jumpTarget = useRef<number | null>(null)
  const stopJump = useRef<(() => void) | null>(null)
  const overlapOpacity = useMotionValue(1)
  const wide = useIsWidePhoneFirst()
  const followingRef = useRef(following)
  followingRef.current = following
  const scroller = () =>
    end.current?.closest<HTMLElement>('.overflow-y-auto') ?? null

  useEffect(() => {
    const el = scroller()
    if (!el) return
    let frame = 0
    const publish = (next: number | null) => {
      if (next === measuredOwner.current) return
      const previous = measuredOwner.current
      measuredOwner.current = next
      setOwner(next)
      trace('chat-sticky', { from: previous, to: next })
    }
    const measure = () => {
      frame = 0
      if (jumpTarget.current !== null) return
      if (
        followingRef.current ||
        el.scrollHeight - el.scrollTop - el.clientHeight < NEAR_BOTTOM
      ) {
        overlapOpacity.set(1)
        publish(null)
        return
      }
      const line = (box.current?.getBoundingClientRect().top ?? 0) + BAR
      let found: HTMLElement | null = null
      for (const node of el.querySelectorAll<HTMLElement>('[data-user-at]')) {
        if (node.getBoundingClientRect().top < line) found = node
        else break
      }
      const at = found ? Number(found.dataset.userAt) : null
      const threshold =
        at === measuredOwner.current
          ? line + STICKY_HYSTERESIS
          : line - STICKY_HYSTERESIS
      const bottom = found?.getBoundingClientRect().bottom ?? Infinity
      if (found && at === measuredOwner.current && !reducedMotion()) {
        overlapOpacity.set(
          Math.max(0, Math.min(1, (threshold - bottom) / HANDOFF_DISTANCE)),
        )
      } else if (bottom <= threshold) {
        overlapOpacity.set(1)
      }
      publish(bottom <= threshold ? at : null)
    }
    const onScroll = () => {
      if (!frame) frame = requestAnimationFrame(measure)
    }
    el.addEventListener('scroll', onScroll, { passive: true })
    onScroll()
    return () => {
      el.removeEventListener('scroll', onScroll)
      cancelAnimationFrame(frame)
    }
    // re-measure when the thread changes, pin state flips, or wide scroller swaps
  }, [end, messages.length, start, following, wide, overlapOpacity])

  useEffect(() => () => stopJump.current?.(), [])

  const message =
    owner === null || following ? undefined : messages[owner - start]
  const text = message ? typedText(message.text).replace(/\s+/g, ' ') : ''

  const jump = (keyboard: boolean) => {
    if (owner === null) return
    const el = scroller()
    const node = el?.querySelector<HTMLElement>(`[data-user-at="${owner}"]`)
    if (!el || !node) return
    stopJump.current?.()
    jumpTarget.current = owner
    overlapOpacity.set(1)
    const pinTop = box.current?.getBoundingClientRect().top ?? 0
    const top = Math.max(
      0,
      Math.min(
        el.scrollTop + node.getBoundingClientRect().top - pinTop - 12,
        el.scrollHeight - el.clientHeight,
      ),
    )
    const started = performance.now()
    let frame = 0
    const finish = (arrived: boolean) => {
      cancelAnimationFrame(frame)
      el.removeEventListener('wheel', interrupt)
      el.removeEventListener('touchstart', interrupt)
      el.removeEventListener('keydown', interruptKey)
      jumpTarget.current = null
      stopJump.current = null
      if (arrived) {
        measuredOwner.current = null
        setOwner(null)
        node.classList.add('chat-flash')
        setTimeout(() => node.classList.remove('chat-flash'), 1_400)
        if (keyboard) {
          node.tabIndex = -1
          node.focus({ preventScroll: true })
        }
      }
      trace('chat-jump-prompt', {
        at: owner,
        outcome: arrived ? 'arrived' : 'interrupted',
        durationMs: Math.round(performance.now() - started),
      })
    }
    const interrupt = () => {
      el.scrollTo({ top: el.scrollTop, behavior: 'instant' })
      finish(false)
    }
    const interruptKey = (event: KeyboardEvent) => {
      if (
        [
          'PageUp',
          'PageDown',
          'Home',
          'End',
          'ArrowUp',
          'ArrowDown',
          'Escape',
        ].includes(event.key)
      )
        interrupt()
    }
    const measureArrival = () => {
      if (!node.isConnected || performance.now() - started > JUMP_TIMEOUT_MS) {
        finish(false)
      } else if (Math.abs(el.scrollTop - top) <= 2) {
        finish(true)
      } else {
        frame = requestAnimationFrame(measureArrival)
      }
    }
    stopJump.current = interrupt
    el.addEventListener('wheel', interrupt, { passive: true })
    el.addEventListener('touchstart', interrupt, { passive: true })
    el.addEventListener('keydown', interruptKey)
    el.scrollTo({ top, behavior: reducedMotion() ? 'auto' : 'smooth' })
    measureArrival()
  }

  return (
    <div
      ref={box}
      // the thread's visible top under the header: chat-scroll aligns to it
      data-chat-top
      className="sticky top-[calc(env(safe-area-inset-top)+var(--session-head,0px))] z-20 -mb-2 h-0 md:top-0"
    >
      {/* The bar holds its position while different prompts pass the edge. */}
      <AnimatePresence>
        {text ? (
          <m.div
            key="sticky"
            {...stickyMotion}
            className="absolute inset-x-0 top-0 pt-1"
          >
            {/* the 4 px between the header and the bar, on the page's own
                ground: the thread showed through it (a dark user bubble
                peeking under the header) */}
            <span
              aria-hidden
              className="absolute -inset-x-2.5 top-0 h-1 bg-brand-deck"
            />
            <m.div style={{ opacity: overlapOpacity }}>
              <Button
                variant="plain"
                type="button"
                data-testid="sticky-prompt"
                onClick={(event) => jump(event.detail === 0)}
                aria-label={t`Jump to your message: ${text}`}
                // the user's own bubble, folded to one line (same fill, ink,
                // radius and size): it used to be a dark bordered strip that
                // read as a different thing from the message it points back to
                className="flex h-10 w-full items-center gap-2 rounded-xl message-user bg-(--message-user-bg) px-3.5 text-left text-body text-(color:--message-user-text) shadow-[0_8px_20px_-12px_rgb(0_0_0/0.45)]"
              >
                <CornerLeftUp
                  size={15}
                  aria-hidden
                  className="shrink-0 opacity-60"
                />
                <m.span
                  key={owner}
                  initial={{ opacity: 0.65 }}
                  animate={{ opacity: 1 }}
                  transition={{ duration: DURATION.short, ease: EASE.standard }}
                  className="min-w-0 flex-1 truncate"
                >
                  {text}
                </m.span>
              </Button>
            </m.div>
          </m.div>
        ) : null}
      </AnimatePresence>
    </div>
  )
}
