// Sticky top bar of a ticket page (the same bar as SessionHeader, web-ux.md §4): mobile back
// button, status LED + tappable ticket title (opens TicketInfo sheet),
// fullscreen Net Diff trigger (`d` shortcut), and ⓘ.
import { useLingui } from '@lingui/react/macro'
import { ExternalLink, GitCompareArrows, Info } from 'lucide-react'
import { useEffect, useState } from 'react'

import { BackButton } from '#/components/deck/back-button'
import {
  DETAIL_ROW,
  DetailTitle,
  detailBar,
} from '#/components/deck/detail-header'
import { Led } from '#/components/deck/led'
import { Button } from '#/components/ui/button'
import type { CollabShow } from '#/lib/runtime-contract'
import { cn } from '#/lib/utils'
import { ticketTone } from './console-collab'
import { TicketDiffSheet } from './ticket-diff'
import { TicketInfo } from './ticket-info'
import { formatOriginLabel, safeExternalUrl } from './ticket-origin'
import { formatRepoRoute, useStatusLabel } from './tickets-view'
import { useStaleRefresh } from '#/lib/use-stale-refresh'
import { RefreshLine } from '#/components/deck/bar'

export function TicketHeader({
  data,
  onBack,
}: {
  data: CollabShow
  onBack?: () => void
}) {
  const { t } = useLingui()
  const statusLabel = useStatusLabel()
  const [infoOpen, setInfoOpen] = useState(false)
  const [diffOpen, setDiffOpen] = useState(false)
  const refreshing = useStaleRefresh(['runtime', 'collab', 'show'])
  const ticket = data.ticket
  const canInspectDiff = Boolean(
    ticket &&
    (ticket.worktree ||
      ticket.branch ||
      data.runs.length > 0 ||
      data.children_detail.length > 0 ||
      data.collab?.integration),
  )

  // Keyboard shortcut: `d` opens the fullscreen net Diff drawer.
  useEffect(() => {
    if (!canInspectDiff) return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        event.key !== 'd' ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        target?.closest('input, textarea, select, [contenteditable="true"]') ||
        document.querySelector('[role="dialog"]')
      ) {
        return
      }
      event.preventDefault()
      setDiffOpen(true)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [canInspectDiff])

  if (!ticket) return null
  const tone = ticketTone(ticket)
  const title = ticket.title || ticket.id
  const route = formatRepoRoute(ticket.from, ticket.to, ticket.repos)
  const handlerRepo = ticket.handler?.repo ?? ''
  const targets =
    ticket.repos.length > 0 ? ticket.repos : ticket.to ? [ticket.to] : []
  const showHandler =
    Boolean(handlerRepo) &&
    handlerRepo !== ticket.from &&
    !targets.includes(handlerRepo)
  const originUrl = safeExternalUrl(data.origin?.url)
  const originLabel = formatOriginLabel(data.origin)

  return (
    <header
      data-testid="ticket-header"
      data-top-bar
      className={cn(
        detailBar,
        'sticky top-0 z-30 -mx-[var(--page-x)] px-[var(--page-x)] pt-[var(--safe-top)] md:pt-0',
      )}
    >
      <div className={DETAIL_ROW}>
        {onBack ? (
          <BackButton
            onClick={onBack}
            label={t`Back`}
            className="-ml-2 md:hidden"
          />
        ) : null}
        <h1 className="grid min-w-0 flex-1">
          {/* like the session title: a tap opens the item's info */}
          <Button
            variant="plain"
            type="button"
            aria-haspopup="dialog"
            data-testid="ticket-title"
            data-ticket-id={ticket.id}
            title={t`Ticket info`}
            onClick={() => setInfoOpen(true)}
            className="flex min-w-0 items-center gap-2.5 rounded-control"
          >
            <DetailTitle
              lead={<Led tone={tone} size={13} />}
              title={title}
              subtitle={
                <span title={ticket.phase ?? undefined}>
                  {statusLabel(ticket)} · {route}
                  {showHandler ? ` · ${t`via ${handlerRepo}`}` : ''}
                </span>
              }
            />
          </Button>
        </h1>
        {originUrl ? (
          <a
            href={originUrl}
            target="_blank"
            rel="noopener noreferrer"
            data-testid="ticket-origin-link"
            aria-label={
              originLabel ? t`Open origin: ${originLabel}` : t`Open origin`
            }
            title={originLabel || originUrl}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-control px-2.5 text-caption text-brand-muted transition-colors hover:bg-brand-soft hover:text-brand-text"
          >
            <ExternalLink size={16} aria-hidden />
            <span className="hidden max-w-28 truncate sm:inline">
              {originLabel || t`Origin`}
            </span>
          </a>
        ) : null}
        {canInspectDiff ? (
          <Button
            variant="ghost"
            size="none"
            type="button"
            aria-haspopup="dialog"
            aria-label={t`Net diff`}
            title={t`Net diff (d)`}
            data-testid="ticket-diff-button"
            onClick={() => setDiffOpen(true)}
            className="inline-flex h-9 shrink-0 items-center gap-1.5 rounded-control px-2.5 text-caption text-brand-muted"
          >
            <GitCompareArrows size={16} aria-hidden />
            <span className="hidden sm:inline">{t`Diff`}</span>
          </Button>
        ) : null}
        <Button
          variant="ghost"
          size="icon"
          type="button"
          aria-haspopup="dialog"
          aria-label={t`Ticket info`}
          title={t`Ticket info`}
          data-testid="ticket-info-button"
          onClick={() => setInfoOpen(true)}
          className="size-9 shrink-0 rounded-control text-brand-muted"
        >
          <Info size={18} aria-hidden />
        </Button>
      </div>
      <RefreshLine on={refreshing} />
      <TicketInfo
        data={data}
        open={infoOpen}
        onClose={() => setInfoOpen(false)}
      />
      <TicketDiffSheet
        ticketId={ticket.id}
        title={title}
        hasManager={Boolean(ticket.manager_session)}
        open={diffOpen}
        onClose={() => setDiffOpen(false)}
      />
    </header>
  )
}
