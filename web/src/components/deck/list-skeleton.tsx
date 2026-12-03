// A section's first load (docs/web-ux.md §8): nothing for the first 150 ms
// (useDelayedLoading — a fast answer never flashes a placeholder), then rows
// at the real row height with the lead the loaded rows will have. Replaces
// a page or section's `Loading…` line; `Loading…` stays only inside a
// button or an inline action.
import { useLingui } from '@lingui/react/macro'

import { SkeletonGroup } from '#/components/ui/skeleton'
import { useDelayedLoading } from '#/lib/use-delayed-loading'
import { cn } from '#/lib/utils'

const bar = 'skeleton-bar block rounded-full'
const WIDTHS = [0.58, 0.42, 0.5, 0.64, 0.46]

export function ListSkeleton({
  rows = 3,
  lead = 'none',
  lines = 1,
  rowClassName,
  className,
  delay = true,
}: {
  rows?: number
  /** what leads each loaded row: an avatar (48 px), an icon (20 px), nothing */
  lead?: 'avatar' | 'icon' | 'none'
  /** text lines per row: a title, or a title over a meta line */
  lines?: 1 | 2
  /** the loaded rows' height and padding, so nothing moves on arrival */
  rowClassName?: string
  className?: string
  /** false: show at once (the caller already waited) */
  delay?: boolean
}) {
  const { t } = useLingui()
  const shown = useDelayedLoading(true, 'skeleton')
  if (delay && !shown) return null
  return (
    <SkeletonGroup
      role="status"
      aria-label={t`Loading…`}
      data-testid="list-skeleton"
      className={cn('grid', className)}
    >
      {Array.from({ length: rows }, (_, index) => {
        const width = WIDTHS[index % WIDTHS.length]
        return (
          <div
            key={index}
            className={cn(
              'flex items-center gap-3 px-3',
              lines === 2 ? 'min-h-14' : 'min-h-11',
              rowClassName,
            )}
          >
            {lead === 'avatar' ? (
              <span className={cn(bar, 'size-12 shrink-0')} />
            ) : lead === 'icon' ? (
              <span className={cn(bar, 'size-5 shrink-0 rounded-control')} />
            ) : null}
            <span className="grid min-w-0 flex-1 gap-1.5">
              <span
                className={cn(bar, 'h-3.5')}
                style={{ width: `${width * 100}%` }}
              />
              {lines === 2 ? (
                <span
                  className={cn(bar, 'h-3')}
                  style={{ width: `${(width + 0.14) * 100}%` }}
                />
              ) : null}
            </span>
          </div>
        )
      })}
    </SkeletonGroup>
  )
}
