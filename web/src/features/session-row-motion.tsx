import { DURATION, EASE, MotionScale, useMotionScale } from '#/lib/motion'

/**
 * A session row (or repo section) coming or going. Leaving, a veil of the
 * list's surface fades in over it (`--row-veil`, li[data-worktree]::before)
 * and its height closes a beat later; arriving, its height opens and the
 * veil lifts a beat after — the row fades out where it was and in where it
 * lands, the rows around closing up (the reference's checklist, 2026-12-10).
 * No opacity, no transform: the veil is a background-color, paint only, so
 * the wide split's list grows no compositor layer (docs/web-motion.md). Under
 * `AnimatePresence initial={false}`, keyed by view: a view switch, a tag
 * filter or the pager mounts a fresh list and nothing animates.
 * `scale` stretches every duration (交互调试's slow motion).
 */
export function rowPresence(scale = 1) {
  const s = (seconds: number) => seconds * scale
  return {
    initial: { height: 0, overflow: 'hidden', '--row-veil': 1 },
    animate: {
      height: 'auto',
      '--row-veil': 0,
      transition: {
        height: { duration: s(DURATION.medium), ease: EASE.enter },
        '--row-veil': {
          duration: s(DURATION.short),
          delay: s(DURATION.exit),
          ease: EASE.enter,
        },
      },
      transitionEnd: { overflow: 'visible' },
    },
    exit: {
      height: 0,
      overflow: 'hidden',
      '--row-veil': 1,
      transition: {
        '--row-veil': { duration: s(DURATION.exit), ease: EASE.exit },
        height: {
          duration: s(DURATION.short),
          delay: s(DURATION.exit),
          ease: EASE.exit,
        },
      },
    },
  } as const
}

export const ROW_PRESENCE = rowPresence()

/** how much slower than spec the rows move: the global slow motion
 * (lib/motion.tsx), which the row demo's own switch stretches further */
export const RowMotionScale = MotionScale
export const useRowPresence = () => {
  const scale = useMotionScale()
  return scale === 1 ? ROW_PRESENCE : rowPresence(scale)
}

/** A phone's just-returned row: a tint on that row alone. The open row of a
 *  split list tints itself (data-selected, deck.css). */
export function SessionSelection({ active }: { active: boolean }) {
  if (!active) return null
  return (
    <span
      aria-hidden
      className="session-selection pointer-events-none absolute inset-0"
    />
  )
}
