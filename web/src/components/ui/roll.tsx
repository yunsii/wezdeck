import { useState } from 'react'
import { AnimatePresence, m, useReducedMotion } from 'motion/react'

import { DURATION, EASE, useMotionScale } from '#/lib/motion'
import { cn } from '#/lib/utils'

/**
 * A value changing in place rolls instead of blinking (docs/web-motion.md,
 * after motion-craft-lab's RollingNumber / BlurSwap): the old one leaves
 * through the top (or bottom) of a clipped slot while the new one comes in
 * from the other edge, one line apart on every frame.
 *
 * It moves `top`, not `transform`, and fades nothing: an opacity or
 * transform animation makes Chromium promote a GPU layer and overlap-promote
 * its neighbours, which flickered text on fractional-DPR screens
 * (2026-11-27). `top` on a few glyphs is a tiny layout + paint per frame and
 * no layer. The first paint and reduced motion do not roll.
 */
function Slot({
  value,
  dir,
  className,
}: {
  value: string
  dir: 1 | -1
  className?: string
}) {
  const scale = useMotionScale()
  const still = useReducedMotion()
  const transition = still
    ? { duration: 0 }
    : { duration: DURATION.medium * scale, ease: EASE.standard }
  return (
    // one grid cell holds both: the slot is as wide as the wider of the two
    // while they pass, and clips what is outside its line
    <span
      data-roll-slot
      className={cn(
        'relative inline-grid overflow-hidden align-top whitespace-pre [&>*]:[grid-area:1/1]',
        className,
      )}
    >
      <AnimatePresence initial={false} custom={dir}>
        <m.span
          key={value}
          custom={dir}
          variants={{
            from: (d: 1 | -1) => ({ top: `${d * 100}%` }),
            at: { top: '0%' },
            to: (d: 1 | -1) => ({ top: `${d * -100}%` }),
          }}
          initial="from"
          animate="at"
          exit="to"
          transition={transition}
          className="relative"
        >
          {value}
        </m.span>
      </AnimatePresence>
    </span>
  )
}

/** a short text swapping for another (复制 → 已复制): the new one rolls up */
export function TextSwap({
  children,
  className,
}: {
  children: string
  className?: string
}) {
  return <Slot value={children} dir={1} className={className} />
}

/**
 * A number (or a short string of digits and marks: `99+`, `42%`) where each
 * digit that changed rolls on its own, up when the value grew and down when
 * it shrank, like an odometer; marks stay put. Digits are keyed from the
 * right so 9 → 10 adds a column on the left and the ones stay in place.
 * Give its parent `tabular-nums` so columns keep their width.
 */
export function RollingNumber({
  value,
  className,
}: {
  value: number | string
  className?: string
}) {
  const text = String(value)
  const num = Number.parseFloat(text.replace(/[^0-9.-]/g, ''))
  // the direction of the last change, adjusted while rendering (React's
  // "storing information from previous renders")
  const [last, setLast] = useState({ num, dir: 1 as 1 | -1 })
  let dir = last.dir
  if (Number.isFinite(num) && num !== last.num) {
    if (Number.isFinite(last.num)) dir = num > last.num ? 1 : -1
    setLast({ num, dir })
  }
  const chars = Array.from(text)
  return (
    <span data-rolling={text} className={cn('inline-flex', className)}>
      {chars.map((char, i) => {
        const key = chars.length - 1 - i
        return char >= '0' && char <= '9' ? (
          <Slot key={key} value={char} dir={dir} />
        ) : (
          <span key={`${key}${char}`} className="whitespace-pre">
            {char}
          </span>
        )
      })}
    </span>
  )
}
