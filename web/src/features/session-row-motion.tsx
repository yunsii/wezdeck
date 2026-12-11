import { DURATION, EASE, MotionScale, useMotionScale } from '#/lib/motion'

/**
 * A session row (or repo section) coming or going. Leaving, a veil of the
 * list's surface fades in over it (`--row-veil`, li[data-worktree]::before)
 * and then its height closes; arriving, its height opens in the same frames
 * and the veil lifts once it is mostly open — the row fades out where it
 * was and in where it lands, the rows around closing up (the reference's
 * checklist, 2026-12-10).
 *
 * Both heights run in lockstep — one delay, one duration, one curve — so a
 * row that jumps (its old copy closing while the new one opens,
 * session-row-moves.ts) moves the rows between by exactly one row and the
 * rows below not at all. They used to differ (opening at once on the enter
 * curve, closing a beat later on the exit curve) and every row below the
 * old place dropped ~67 px and sprang back (measured 2026-12-11).
 *
 * No opacity, no transform: the veil is a background-color, paint only, so
 * the wide split's list grows no compositor layer (docs/web-motion.md). Under
 * `AnimatePresence initial={false}`, keyed by view: a view switch, a tag
 * filter or the pager mounts a fresh list and nothing animates.
 * `scale` stretches every duration (交互调试's slow motion).
 */
export function rowPresence(scale = 1) {
  const s = (seconds: number) => seconds * scale
  // the one height motion both copies share
  const height = {
    duration: s(DURATION.medium),
    delay: s(DURATION.exit),
    ease: EASE.standard,
  }
  return {
    initial: { height: 0, overflow: 'hidden', '--row-veil': 1 },
    animate: {
      height: 'auto',
      '--row-veil': 0,
      transition: {
        height,
        '--row-veil': {
          duration: s(DURATION.short),
          delay: s(DURATION.exit + DURATION.medium / 2),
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
        height,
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
