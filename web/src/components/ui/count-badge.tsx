import { cn } from '#/lib/utils'

/**
 * A count as a badge (docs/web-ux.md §5): one look for the tab bar, rail,
 * filters and list rows. `corner` places it over its anchor's top-right
 * corner without taking room, so a count going 9 → 10, appearing or
 * leaving never moves the label beside it; the anchor needs `relative`.
 * Hidden at 0, `99+` past 99. `action` is a count that asks for something
 * (waiting fill), `neutral` a plain total.
 */
export function CountBadge({
  n,
  tone = 'neutral',
  corner = false,
  className,
}: {
  n: number
  tone?: 'action' | 'neutral' | 'running' | 'done' | 'error'
  corner?: boolean
  className?: string
}) {
  if (!(n > 0)) return null
  return (
    <span
      data-count-badge
      data-tone={tone}
      className={cn(
        'pointer-events-none inline-flex h-4.5 min-w-4.5 items-center justify-center rounded-full px-1 text-meta leading-none font-semibold tabular-nums',
        tone === 'action' && 'bg-brand-waiting text-on-waiting',
        tone === 'running' && 'bg-brand-running text-on-running',
        tone === 'done' && 'bg-brand-done text-on-done',
        tone === 'error' && 'bg-brand-error text-on-error',
        tone === 'neutral' && 'bg-[var(--count-neutral-bg)] text-brand-muted',
        corner && 'absolute -top-1.5 left-full -ml-1',
        className,
      )}
    >
      {n > 99 ? '99+' : n}
    </span>
  )
}
