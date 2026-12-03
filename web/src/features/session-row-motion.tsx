import { DURATION, EASE } from '#/lib/motion'

/** A session row (or repo section) coming or going: its height opens from 0
 * (medium, enter curve) and closes to 0 (exit) — no opacity, no transform, so
 * the wide split's list grows no compositor layer (docs/web-motion.md). Under
 * `AnimatePresence initial={false}`, keyed by view: a view switch, a tag
 * filter or the pager mounts a fresh list and nothing animates. */
export const ROW_PRESENCE = {
  initial: { height: 0, overflow: 'hidden' },
  animate: {
    height: 'auto',
    transition: { duration: DURATION.medium, ease: EASE.enter },
    transitionEnd: { overflow: 'visible' },
  },
  exit: {
    height: 0,
    overflow: 'hidden',
    transition: { duration: DURATION.exit, ease: EASE.exit },
  },
} as const

/** The selected surface of a session row. Swaps at once with the selection:
 * a shared `layoutId` glide crossed the rows between and showed as a flicker
 * on them in the wide split (split-list-stability.cdp.test.ts); it had never
 * run until domMax came in (2026-12-03), so the swap stays instant. */
export function SessionSelection({ active }: { active: boolean }) {
  if (!active) return null
  return (
    <span
      aria-hidden
      className="session-selection pointer-events-none absolute inset-0"
    />
  )
}
