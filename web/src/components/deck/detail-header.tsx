// The top of every detail page (docs/web-ux.md §4): session, ticket, a host
// or 我的 item. 56 px; back (phone) · avatar or LED · title over one line
// of subtitle · icon actions (ⓘ last). Set off from the body by the page
// tone and one hairline only — no frame, no coloured strip.
import { Button } from '#/components/ui/button'
import { cn } from '#/lib/utils'

import { BackButton } from './back-button'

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
  const body = (
    <>
      {lead ? <span className="shrink-0">{lead}</span> : null}
      <span className="grid min-w-0 text-left">
        <span className="truncate text-body leading-5 font-semibold text-brand-text">
          {title}
        </span>
        {subtitle ? (
          <span className="truncate text-meta leading-4 text-brand-muted">
            {subtitle}
          </span>
        ) : null}
      </span>
    </>
  )
  return (
    <header
      data-detail-header
      className={cn(
        'flex h-14 shrink-0 items-center gap-2 border-b border-brand-edge pr-2 pl-1 md:pl-4',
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
