import { m } from 'motion/react'
import type { Transition } from 'motion/react'

import { DURATION, EASE } from '#/lib/motion'

const SELECTION_TRANSITION: Transition = {
  duration: DURATION.short,
  ease: EASE.standard,
}

export const SESSION_ROW_LAYOUT_TRANSITION: Transition = {
  duration: 0.2,
  ease: EASE.standard,
}

/** The single selected surface glides between rows instead of repainting two
 * full row backgrounds during a route switch. */
export function SessionSelection({ active }: { active: boolean }) {
  if (!active) return null
  return (
    <m.span
      layoutId="session-selection"
      aria-hidden
      className="session-selection pointer-events-none absolute inset-0"
      transition={SELECTION_TRANSITION}
    />
  )
}
