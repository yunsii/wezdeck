import { useLingui } from '@lingui/react/macro'
import { useLayoutEffect, useRef } from 'react'

import { cn } from '#/lib/utils'

/**
 * Every breathing dot on one beat: a CSS animation starts when its element
 * gets the class, so dots mounted at different moments (tool calls started
 * one after another) breathed out of step (2026-12-07). Pinning each
 * animation's start to the document timeline's origin puts them all on the
 * same phase.
 */
function useSharedBeat(ref: React.RefObject<HTMLElement | null>, on: boolean) {
  useLayoutEffect(() => {
    const el = ref.current
    // jsdom (unit tests) has neither
    if (!on || !el || !('getAnimations' in el)) return
    if (typeof CSSAnimation === 'undefined') return
    for (const animation of el.getAnimations({ subtree: true }))
      if (
        animation instanceof CSSAnimation &&
        animation.animationName === 'led-breathe'
      )
        animation.startTime = 0
  }, [ref, on])
}

export type LedTone = 'running' | 'waiting' | 'done' | 'error' | 'muted'

const fill: Record<LedTone, string> = {
  running: 'bg-brand-running',
  waiting: 'bg-brand-waiting',
  done: 'bg-brand-done',
  error: 'bg-brand-error',
  // no state: a hollow ring
  muted: 'border-[1.5px] border-brand-label',
}

/**
 * A status mark: one solid dot in the status colour, the session avatar's
 * corner dot on its own (docs/web-ux.md §12). The ● ▲ ✓ ✕ shapes are gone:
 * every status reads the same way, and the words beside it (or `label`, read
 * aloud) say which. `size` is the box it sits in; the dot is 8–10 px.
 */
export function Led({
  tone,
  size = 12,
  className,
  label,
  announce = false,
}: {
  tone: LedTone
  size?: number
  className?: string
  label?: string
  /** no status words beside the dot: read the tone's own word aloud */
  announce?: boolean
}) {
  const { t } = useLingui()
  if (!label && announce)
    label = {
      running: t`In progress`,
      waiting: t`Needs attention`,
      done: t`OK`,
      error: t`Failed`,
      muted: t`No status`,
    }[tone]
  const dot = Math.min(10, Math.max(8, size))
  const box = useRef<HTMLSpanElement>(null)
  useSharedBeat(
    box,
    tone === 'running' || Boolean(className?.includes('led-running')),
  )
  return (
    <span
      ref={box}
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      data-led={tone}
      className={cn(
        // block, as the svg it replaced was (preflight): an inline box sat
        // on the line's baseline, half a line below its text (2026-12-05)
        'grid shrink-0 place-items-center',
        tone === 'running' && 'led-running',
        className,
      )}
      style={{ width: size, height: size }}
    >
      <span
        className={cn('box-border rounded-full', fill[tone])}
        // the breath mixes this colour (chat.css .led-running)
        style={
          {
            width: dot,
            height: dot,
            '--led-color': `var(--brand-${tone})`,
          } as React.CSSProperties
        }
      />
    </span>
  )
}
