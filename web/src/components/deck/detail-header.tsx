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
import { BAR_ROW, RefreshLine, barTone } from './bar'
import { useStaleRefresh } from '#/lib/use-stale-refresh'
import { useRef } from 'react'
import { SectionStrip } from './section-strip'

/** the bar's tone and edge (bar.tsx): surface over the paper body */
export const detailBar = barTone

/** the 55 px row; with the hairline the bar is 56 px, level with the
 *  list column's title bar */
export const DETAIL_ROW = BAR_ROW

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

/**
 * A settings-style detail page's bar (主机 / 我的 subpages): back (phone)
 * and the page title on the same 56 px bar as SessionHeader and
 * TicketHeader, bled over the page gutter so its hairline runs edge to
 * edge. Sticky in the page (phone) or the pane (wide) scroller.
 */
export function PageBar({
  title,
  back,
  backClassName = 'md:hidden',
  actions,
  className,
}: {
  title: React.ReactNode
  back?: { label: string; onClick: () => void }
  /** where the back button shows (beside a nested list it hides later) */
  backClassName?: string
  actions?: React.ReactNode
  className?: string
}) {
  // the page's own reads (host snapshots, settings) under this bar
  const refreshing = useStaleRefresh()
  const ref = useRef<HTMLElement>(null)
  return (
    <header
      ref={ref}
      data-testid="page-bar"
      data-top-bar
      className={cn(
        detailBar,
        'sticky top-0 z-30 -mx-[var(--page-x)] px-[var(--page-x)] pt-[var(--safe-top)] md:-mx-6 md:px-6 md:pt-0',
        className,
      )}
    >
      <div className={DETAIL_ROW}>
        {back ? (
          <BackButton
            label={back.label}
            onClick={back.onClick}
            className={cn('-ml-2', backClassName)}
          />
        ) : null}
        <h1 className="min-w-0 flex-1 truncate text-body font-semibold text-brand-text">
          {title}
        </h1>
        {actions}
      </div>
      <RefreshLine on={refreshing} />
      {/* the section the page is in, hung under the bar (section-strip.tsx) */}
      {/* below the bar's hairline (the bar is border-box) */}
      <SectionStrip bar={ref} className="top-[calc(100%+1px)]" />
    </header>
  )
}
