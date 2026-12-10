import { createContext, useContext } from 'react'

import { DURATION, EASE } from '#/lib/motion'
import { SlideIndicator } from '#/lib/slide-indicator'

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

/** how much slower than spec the rows move (1: as specced; 交互调试 sets 4) */
export const RowMotionScale = createContext(1)
export const useRowPresence = () => {
  const scale = useContext(RowMotionScale)
  return scale === 1 ? ROW_PRESENCE : rowPresence(scale)
}

/** A phone's just-returned row: a tint on that row alone. The open row of a
 *  split list is RowSelectionIndicator instead. */
export function SessionSelection({ active }: { active: boolean }) {
  if (!active) return null
  return (
    <span
      aria-hidden
      className="session-selection pointer-events-none absolute inset-0"
    />
  )
}

/** px: a jump farther than about three rows fades in on the row instead of
 *  sliding over the rows between (12-03: a long glide read as a flicker) */
const FAR = 240

// a row closing in its old section still carries the key: skip it
const liveRow = (key: string) =>
  `[data-slide-key="${CSS.escape(key)}"]:not([data-leaving] *)`

/**
 * The open session's tint in a split list: one block that slides from the
 * old row to the new (SlideIndicator: a CSS transform the compositor runs,
 * started on the click). It sits above the rows (z 3), so no row paints over
 * it: a moving layer under rows makes Chromium promote every row it passes
 * (Overlap) and flips their text antialiasing on HiDPI — the 12-03 glide's
 * flicker. Rows mark themselves with `data-slide-key` (their session id); the
 * container is `[data-row-indicator]`, positioned. Since 2026-12-10.
 */
export function RowSelectionIndicator({
  value,
  scale = 1,
}: {
  value: string | undefined
  scale?: number
}) {
  return (
    <SlideIndicator
      value={value}
      ms={Math.round(DURATION.short * 1000 * 1.2 * scale)}
      far={FAR}
      selector={liveRow}
      className="session-selection z-[3]"
    />
  )
}
