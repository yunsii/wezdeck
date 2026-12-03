// The top of every detail page (docs/web-ux.md §4): session, ticket, a host
// or 我的 item. 56 px; back (phone) · avatar or LED · title over one line
// of subtitle · icon actions (ⓘ last). A bar is the surface tone over the
// paper reading area, set off by one hairline only — no glass tint, no
// frame, no coloured strip (§1 background levels). SessionHeader and
// TicketHeader keep their own sticky wrappers and share `detailBar`,
// `DETAIL_ROW` and `DetailTitle`.
import { Button } from '#/components/ui/button'
import { cn } from '#/lib/utils'

import { BackButton } from './back-button'

/** the bar's tone and edge: surface over the paper body, one hairline */
export const detailBar = 'border-b border-brand-edge bg-brand-surface'

/** the row every detail header lays its controls on: 55 px, so with the
 *  hairline the bar is 56 px, level with the list column's head */
export const DETAIL_ROW = 'flex h-[calc(3.5rem-1px)] min-w-0 items-center gap-1'

/** lead (avatar / LED in a 28 px box) · title over one line of subtitle */
export function DetailTitle({
  lead,
  title,
  subtitle,
  muted,
}: {
  lead?: React.ReactNode
  title: React.ReactNode
  subtitle?: React.ReactNode
  /** an untitled item: the placeholder title reads as a label */
  muted?: boolean
}) {
  return (
    <>
      {lead ? (
        <span className="grid size-7 shrink-0 place-items-center">{lead}</span>
      ) : null}
      <span className="grid min-w-0 text-left">
        <span
          className={cn(
            'truncate text-body leading-5 font-semibold',
            muted ? 'text-brand-label' : 'text-brand-text',
          )}
        >
          {title}
        </span>
        {subtitle ? (
          <span className="truncate text-meta leading-4 font-normal text-brand-muted">
            {subtitle}
          </span>
        ) : null}
      </span>
    </>
  )
}

export function DetailHeader({
  back,
  lead,
  title,
  subtitle,
  actions,
  onTitleClick,
  titleLabel,
  className,
}: {
  /** phone back: what it goes to and how (BackButton) */
  back?: { label: string; onClick: () => void }
  /** avatar or status LED */
  lead?: React.ReactNode
  title: React.ReactNode
  subtitle?: React.ReactNode
  /** HeaderIconButton(s), ⓘ last */
  actions?: React.ReactNode
  /** a tap on the title opens the item's info (会话信息) */
  onTitleClick?: () => void
  /** what the title tap opens, for screen readers */
  titleLabel?: string
  className?: string
}) {
  const body = <DetailTitle lead={lead} title={title} subtitle={subtitle} />
  return (
    <header
      data-detail-header
      className={cn(
        DETAIL_ROW,
        detailBar,
        'shrink-0 pr-2 pl-1 md:pl-4',
        className,
      )}
    >
      {back ? (
        <BackButton
          label={back.label}
          onClick={back.onClick}
          className="md:hidden"
        />
      ) : null}
      {onTitleClick ? (
        <Button
          variant="plain"
          type="button"
          title={titleLabel}
          onClick={onTitleClick}
          className="flex min-w-0 flex-1 cursor-pointer items-center gap-2.5 rounded-control"
        >
          {body}
        </Button>
      ) : (
        <div className="flex min-w-0 flex-1 items-center gap-2.5">{body}</div>
      )}
      {actions ? (
        <div className="flex shrink-0 items-center gap-0.5">{actions}</div>
      ) : null}
    </header>
  )
}
