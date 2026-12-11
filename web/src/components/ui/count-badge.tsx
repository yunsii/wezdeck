import { RollingNumber } from '#/components/ui/roll'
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
        // --count-* (deck.css): light paints white on a deeper fill — dark
        // ink on the status hues read muddy there; dark keeps bright on ink
        tone === 'action' &&
          'bg-(--count-action-bg) text-(color:--count-action-text)',
        tone === 'running' &&
          'bg-(--count-running-bg) text-(color:--count-running-text)',
        tone === 'done' &&
          'bg-(--count-done-bg) text-(color:--count-done-text)',
        tone === 'error' &&
          'bg-(--count-error-bg) text-(color:--count-error-text)',
        tone === 'neutral' && 'bg-[var(--count-neutral-bg)] text-brand-muted',
        corner && 'absolute -top-1.5 left-full -ml-1',
        className,
      )}
    >
      <RollingNumber value={n > 99 ? '99+' : n} />
    </span>
  )
}
