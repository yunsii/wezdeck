import { useLingui } from '@lingui/react/macro'

import { cn } from '#/lib/utils'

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
  return (
    <span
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
        style={{ width: dot, height: dot }}
      />
    </span>
  )
}
