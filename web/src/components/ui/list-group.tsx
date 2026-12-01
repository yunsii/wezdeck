// A grouped list (Telegram's settings lists): rows on one surface, set apart
// by inset hairlines that start at the text column, not at the icon. The
// group is a Surface with no padding; a row is a 44 px+ touch target. The
// hairline rule is shared with the ticket / diagnostics rails (deck.css
// `.list-group`), so every list in the console draws the same divider.
import type { ComponentProps, ReactNode } from 'react'

import { cn } from '#/lib/utils'
import { Surface } from './surface'
import type { SurfaceProps } from './surface'

export function ListGroup({
  className,
  inset,
  ...props
}: Omit<SurfaceProps<'ul'>, 'as' | 'pad'> & {
  /** where the hairline starts (CSS length); 3rem = ListRow's text column
   *  past its 20 px icon. Pass '1rem' for rows without an icon. */
  inset?: string
}) {
  return (
    <Surface
      as="ul"
      pad="none"
      className={cn('list-group overflow-hidden', className)}
      style={{ ['--list-inset' as string]: inset ?? '3rem' }}
      {...props}
    />
  )
}

export function ListRow({
  icon,
  title,
  detail,
  trailing,
  className,
  children,
  ...props
}: Omit<ComponentProps<'li'>, 'title'> & {
  icon?: ReactNode
  title?: ReactNode
  /** the quiet second line under the title */
  detail?: ReactNode
  /** right side: a value, a switch, a chevron */
  trailing?: ReactNode
}) {
  return (
    <li
      className={cn(
        'flex min-h-11 min-w-0 items-center gap-3 px-4 py-2.5',
        className,
      )}
      {...props}
    >
      {icon ? (
        <span className="flex size-5 shrink-0 items-center justify-center text-brand-muted">
          {icon}
        </span>
      ) : null}
      {title || detail ? (
        <span className="grid min-w-0 flex-1">
          {title ? (
            <span className="truncate text-body text-brand-text">{title}</span>
          ) : null}
          {detail ? (
            <span className="truncate text-caption text-brand-muted">
              {detail}
            </span>
          ) : null}
        </span>
      ) : null}
      {children}
      {trailing ? <span className="shrink-0">{trailing}</span> : null}
    </li>
  )
}
