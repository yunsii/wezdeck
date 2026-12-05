// A section's first load (docs/web-ux.md §8): nothing for the first 150 ms
// (useDelayedLoading — a fast answer never flashes a placeholder), then rows
// in the loaded rows' own geometry. Replaces a page or section's `Loading…`
// line; `Loading…` stays only inside a button or an inline action.
//
// The geometry comes from the loaded list, not from here: a caller passes
// the real row's box class (exported beside the row), its lead, and the text
// styles of its lines — each placeholder line is one line box of that text
// (`h-[1lh]`), so a row of bars is as tall as a row of words.
import { useLingui } from '@lingui/react/macro'

import { SkeletonGroup } from '#/components/ui/skeleton'
import { useDelayedLoading } from '#/lib/use-delayed-loading'
import { cn } from '#/lib/utils'

const bar = 'skeleton-bar block rounded-full'
const WIDTHS = [0.58, 0.42, 0.5, 0.64, 0.46]

/** the default line styles: a body title over a caption line */
const TITLE = 'text-body'
const META = 'text-caption'

export function ListSkeleton({
  rows = 3,
  lead = 'none',
  leadSize,
  leadClassName,
  lines = 1,
  lineClasses,
  linesClassName,
  trailing,
  section,
  sectionTextClassName,
  rowClassName,
  className,
  delay = true,
}: {
  rows?: number
  /** what leads each loaded row: an avatar, an icon, a status dot, nothing */
  lead?: 'avatar' | 'icon' | 'dot' | 'none'
  /** the lead's px size (avatar 48, icon 20, dot 12 by default) */
  leadSize?: number
  /** the lead's box in the row, e.g. the loaded row's `pt-1` */
  leadClassName?: string
  /** text lines per row: a title, then meta lines */
  lines?: number
  /** each line's text style (and margin), as the loaded row sets it */
  lineClasses?: ReadonlyArray<string>
  /** the text block's gap, as the loaded row sets it */
  linesClassName?: string
  /** a short trailing label (a time) in this text style */
  trailing?: string
  /** a section bar above the rows (the loaded list's `sectionBar`) */
  section?: string
  /** the section title's own box inside the bar (SECTION_HEADING_PAD) */
  sectionTextClassName?: string
  /** the loaded rows' box: height, padding, gaps, alignment */
  rowClassName?: string
  className?: string
  /** false: show at once (the caller already waited) */
  delay?: boolean
}) {
  const { t } = useLingui()
  const shown = useDelayedLoading(true, 'skeleton')
  if (delay && !shown) return null
  const size = leadSize ?? (lead === 'avatar' ? 48 : lead === 'icon' ? 20 : 12)
  const styleOf = (index: number) =>
    lineClasses?.[index] ?? (index === 0 ? TITLE : META)
  const line = (style: string, width: number) => (
    <span className={cn(style, 'flex h-[1lh] items-center')}>
      <span
        className={cn(bar, 'h-[0.75em]')}
        style={{ width: `${width * 100}%` }}
      />
    </span>
  )
  return (
    <SkeletonGroup
      role="status"
      aria-label={t`Loading…`}
      data-testid="list-skeleton"
      className={cn('grid', className)}
    >
      {section ? (
        <div className={section} data-skeleton-section>
          <span className={cn('block', sectionTextClassName)}>
            <span className="flex h-[1lh] items-center">
              <span className={cn(bar, 'h-[0.75em] w-20')} />
            </span>
          </span>
        </div>
      ) : null}
      {Array.from({ length: rows }, (_, index) => {
        const width = WIDTHS[index % WIDTHS.length]
        return (
          <div
            key={index}
            data-skeleton-row
            className={cn(
              'flex items-center gap-3 px-3',
              lines >= 2 ? 'min-h-14' : 'min-h-11',
              rowClassName,
            )}
          >
            {lead !== 'none' ? (
              <span className={cn('shrink-0', leadClassName)}>
                <span
                  className={cn(
                    bar,
                    lead === 'icon' ? 'rounded-control' : 'rounded-full',
                  )}
                  style={{
                    width: lead === 'dot' ? Math.min(size, 10) : size,
                    height: lead === 'dot' ? Math.min(size, 10) : size,
                    margin:
                      lead === 'dot' ? (size - Math.min(size, 10)) / 2 : 0,
                  }}
                />
              </span>
            ) : null}
            <span className={cn('grid min-w-0 flex-1', linesClassName)}>
              {Array.from({ length: lines }, (_line, at) => (
                <span key={at} className="contents">
                  {line(styleOf(at), Math.min(0.9, width + at * 0.14))}
                </span>
              ))}
            </span>
            {trailing ? (
              <span
                className={cn(
                  trailing,
                  'flex h-[1lh] w-10 shrink-0 items-center',
                )}
              >
                <span className={cn(bar, 'h-[0.75em] w-full')} />
              </span>
            ) : null}
          </div>
        )
      })}
    </SkeletonGroup>
  )
}

/** one placeholder line: a line box of `style` holding a bar `width` wide */
export function SkeletonLine({
  style,
  width,
}: {
  style: string
  width: string
}) {
  return (
    <span className={cn(style, 'flex h-[1lh] items-center')}>
      <span className={cn(bar, 'h-[0.75em]', width)} />
    </span>
  )
}

/**
 * A skeleton of another shape (meters, a stacked row) built from the loaded
 * layout's constants: the same delay, status role and test hook as
 * ListSkeleton.
 */
export function SkeletonFrame({
  className,
  children,
}: {
  className?: string
  children: React.ReactNode
}) {
  const { t } = useLingui()
  const shown = useDelayedLoading(true, 'skeleton')
  if (!shown) return null
  return (
    <SkeletonGroup
      role="status"
      aria-label={t`Loading…`}
      data-testid="list-skeleton"
      className={className}
    >
      {children}
    </SkeletonGroup>
  )
}
