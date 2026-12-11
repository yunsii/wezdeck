// Unified Telegram-style flat ticket rail (工单 / 待处理): edge-to-edge rows on
// bg-brand-surface with inset hairlines, foldable parent-child groups with a
// left vertical rail and bubbled status, context-menu copy reference (a
// sideways swipe switches the status keys instead: ticket-view-swipe), hover/focus prefetch, and a flat folded strip for quiet tickets.
import { ContextMenu } from '@base-ui/react/context-menu'
import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import { Link } from '@tanstack/react-router'
import { ChevronDown, ChevronRight, Hash } from 'lucide-react'
import { createContext, useContext, useState } from 'react'

import { Led } from '#/components/deck/led'
import type { LedTone } from '#/components/deck/led'
import { Button } from '#/components/ui/button'
import { useLocale } from '#/lib/locale-context'
import type { CollabTicket } from '#/lib/runtime-contract'
import {
  readDraft,
  ticketDraftKey,
  useDraftRevision,
  visibleDraft,
} from '#/lib/use-draft'
import { sectionBar } from '#/components/deck/bar'
import { ListSkeleton } from '#/components/deck/list-skeleton'
import { cn } from '#/lib/utils'
import { notePressSource } from '#/lib/slide-indicator'
import { ticketTone } from './console-collab'
import { RowCopyButton, useCopyTicketReference } from './copy-reference'
import { prefetchTicket } from './ticket-autosync'
import { setTicketGroupExpanded, useTicketExpandedMap } from './ticket-collapse'
import { groupIsExpanded } from './ticket-list-groups'
import type {
  TicketBucket,
  TicketBucketKey,
  TicketGroup,
} from './ticket-list-groups'
import { RepoRoute, useAgo, useStatusLabel } from './tickets-view'
import { RowSelectionIndicator, SessionSelection } from './session-row-motion'

const toneText: Record<LedTone, string> = {
  running: 'text-status-running',
  waiting: 'text-status-waiting',
  done: 'text-status-done',
  error: 'text-status-error',
  muted: 'text-brand-label',
}

const menuItemClass =
  'flex cursor-default items-center gap-2 rounded-control px-3 py-2 outline-none data-[highlighted]:bg-brand-soft'

function effectiveGroupTone(group: TicketGroup): LedTone {
  if (group.summary.waiting > 0 || group.root.status === 'waiting_initiator') {
    return 'waiting'
  }
  if (group.summary.running > 0 || group.root.running.length > 0) {
    return 'running'
  }
  if (group.summary.failed > 0) return 'error'
  return ticketTone(group.root)
}

function useBucketMeta() {
  const { t } = useLingui()
  return (key: TicketBucketKey): { label: string; tone: LedTone } => {
    switch (key) {
      case 'attention':
        return {
          label: t({ message: 'Needs attention', context: 'ticket bucket' }),
          tone: 'waiting',
        }
      case 'running':
        return {
          label: t({ message: 'Running', context: 'ticket bucket' }),
          tone: 'running',
        }
      case 'queued':
        return {
          label: t({ message: 'Queued', context: 'ticket bucket' }),
          tone: 'muted',
        }
    }
  }
}

/**
 * The phone list's last-opened ticket (web-ux.md §3, like 会话's recent
 * row): it keeps the selection tint so the way back is one glance. '' on
 * the wide split, which shows the open ticket solid instead.
 */
export const TicketRecent = createContext('')

/** Unified flat ticket list with optional 3-tier urgency buckets and foldable parent-child groups. */
export function TicketKeys({
  groups,
  buckets,
  older,
  empty,
  base,
  selected,
}: {
  groups: Array<TicketGroup>
  /** optional urgency buckets (used inside `open` / 待处理) */
  buckets?: Array<TicketBucket>
  /** wide split: the open ticket, marked; rows replace instead of push */
  selected?: string
  /** stale groups (>14d untouched, not live), folded at the end */
  older: Array<TicketGroup>
  empty: React.ReactNode
  base: 'collab' | 'inbox'
}) {
  const { t } = useLingui()
  const bucketMeta = useBucketMeta()
  const [showOlder, setShowOlder] = useState(false)
  const expandedMap = useTicketExpandedMap()
  useDraftRevision()

  const hasPrimary = buckets ? buckets.length > 0 : groups.length > 0
  if (!hasPrimary && older.length === 0) {
    return typeof empty === 'string' ? (
      <p className="px-4 py-12 text-center text-caption text-brand-muted">
        {empty}
      </p>
    ) : (
      empty
    )
  }
  const count = older.length
  const olderExpanded = showOlder || !hasPrimary
  return (
    <div
      className="relative grid grid-cols-[minmax(0,1fr)] bg-brand-surface"
      data-row-indicator
      onPointerDownCapture={notePressSource}
    >
      {buckets ? (
        buckets.map((bucket) => {
          const meta = bucketMeta(bucket.key)
          return (
            <section key={bucket.key} data-ticket-bucket={bucket.key}>
              <div className={cn(sectionBar, 'justify-between')}>
                <span className="inline-flex items-center gap-1.5">
                  <Led tone={meta.tone} size={8} />
                  <span>{meta.label}</span>
                </span>
                <span className="font-mono text-meta font-normal tabular-nums">
                  {bucket.groups.length}
                </span>
              </div>
              <ul aria-label={meta.label} className="ticket-list">
                {bucket.groups.map((group) => (
                  <TicketGroupItem
                    key={group.root.id}
                    group={group}
                    expanded={groupIsExpanded(group, expandedMap, selected)}
                    base={base}
                    selected={selected}
                  />
                ))}
              </ul>
            </section>
          )
        })
      ) : groups.length ? (
        <ul aria-label={t`Collab tickets`} className="ticket-list">
          {groups.map((group) => (
            <TicketGroupItem
              key={group.root.id}
              group={group}
              expanded={groupIsExpanded(group, expandedMap, selected)}
              base={base}
              selected={selected}
            />
          ))}
        </ul>
      ) : null}
      {count ? (
        <section className="bg-brand-surface">
          <Button
            variant="plain"
            type="button"
            aria-expanded={olderExpanded}
            onClick={() => setShowOlder(!olderExpanded)}
            data-testid="tickets-older"
            className={cn(
              sectionBar,
              'w-full justify-between text-left transition-colors hover:text-brand-text',
            )}
          >
            {t`Quiet for over 14 days (${count})`}
            <span
              aria-hidden
              className={cn(
                'transition-transform',
                olderExpanded && 'rotate-90',
              )}
            >
              ›
            </span>
          </Button>
          {olderExpanded ? (
            <ul className="ticket-list bg-brand-surface">
              {older.map((group) => (
                <TicketGroupItem
                  key={group.root.id}
                  group={group}
                  expanded={groupIsExpanded(group, expandedMap, selected)}
                  base={base}
                  selected={selected}
                />
              ))}
            </ul>
          ) : null}
        </section>
      ) : null}
      <RowSelectionIndicator value={selected} />
    </div>
  )
}

function TicketGroupItem({
  group,
  expanded,
  base,
  selected,
}: {
  group: TicketGroup
  expanded: boolean
  base: 'collab' | 'inbox'
  selected?: string
}) {
  const { t } = useLingui()
  const hasChildren = group.children.length > 0
  const waitingCount = group.summary.waiting
  const runningCount = group.summary.running
  const groupTone = hasChildren
    ? effectiveGroupTone(group)
    : ticketTone(group.root)

  return (
    <li data-ticket-group={group.root.id}>
      <TicketRow
        ticket={group.root}
        toneOverride={groupTone}
        base={base}
        selected={selected}
        groupMeta={
          hasChildren ? (
            <span className="inline-flex items-center gap-1">
              <Button
                variant="plain"
                size="none"
                type="button"
                aria-expanded={expanded}
                aria-label={
                  expanded ? t`Collapse child tickets` : t`Expand child tickets`
                }
                data-testid="ticket-group-toggle"
                data-parent={group.root.id}
                onClick={(event) => {
                  event.preventDefault()
                  event.stopPropagation()
                  setTicketGroupExpanded(group.root.id, !expanded)
                }}
                className="inline-flex min-h-6 items-center gap-0.5 rounded-md bg-brand-soft px-1.5 py-0.5 font-mono text-meta text-brand-muted tabular-nums hover:bg-brand-deck hover:text-brand-text"
              >
                {expanded ? (
                  <ChevronDown size={12} aria-hidden />
                ) : (
                  <ChevronRight size={12} aria-hidden />
                )}
                <span>
                  {group.summary.done}/{group.summary.total}
                </span>
              </Button>
              {waitingCount > 0 ? (
                <span
                  data-testid="ticket-group-waiting"
                  className="inline-flex items-center rounded-full bg-brand-waiting/20 px-1.5 py-0.5 text-meta font-semibold text-status-waiting tabular-nums"
                >
                  {t`${waitingCount} waiting`}
                </span>
              ) : null}
              {runningCount > 0 ? (
                <span className="inline-flex items-center rounded-full bg-brand-running/15 px-1.5 py-0.5 text-meta font-medium text-status-running tabular-nums">
                  {t`${runningCount} running`}
                </span>
              ) : null}
            </span>
          ) : undefined
        }
      />
      {hasChildren && expanded ? (
        <ul
          data-testid="ticket-group-children"
          aria-label={t`Child tickets`}
          className="relative ml-4 border-l-2 border-brand-edge/70 bg-brand-surface"
        >
          {group.children.map((child) => (
            <li key={child.id}>
              <TicketRow
                ticket={child}
                base={base}
                selected={selected}
                nested
              />
            </li>
          ))}
        </ul>
      ) : null}
    </li>
  )
}

/** a top-level ticket row's box (TicketRow), shared with its skeleton */
export const TICKET_ROW_PAD = 'px-3 py-2.5'

/** the list's first load in TicketRow's geometry (docs/web-ux.md §8): a
 *  12 px dot, a body title over the meta line of tags, the time trailing;
 *  `grouped` adds the 待处理 urgency bucket's bar above */
export function TicketListSkeleton({ grouped }: { grouped: boolean }) {
  return (
    <ListSkeleton
      rows={4}
      lead="dot"
      leadSize={12}
      leadClassName="pt-1"
      lines={2}
      // the tag line is chips in the row's 24 px line box
      lineClasses={['text-body', 'leading-6']}
      linesClassName="gap-1"
      trailing="text-meta pt-0.5"
      section={grouped ? sectionBar : undefined}
      rowClassName={cn('min-h-0 items-start gap-x-2.5', TICKET_ROW_PAD)}
    />
  )
}

function TicketRow({
  ticket,
  toneOverride,
  base,
  selected,
  nested = false,
  groupMeta,
}: {
  ticket: CollabTicket
  toneOverride?: LedTone
  base: 'collab' | 'inbox'
  selected?: string
  nested?: boolean
  groupMeta?: React.ReactNode
}) {
  const { t } = useLingui()
  const active = selected === ticket.id
  const recent = useContext(TicketRecent) === ticket.id
  const { locale } = useLocale()
  const client = useQueryClient()
  const ago = useAgo()
  const statusLabel = useStatusLabel()
  const tone = toneOverride ?? ticketTone(ticket)
  const copyReference = useCopyTicketReference()
  const hasDraft = Boolean(
    visibleDraft(ticket.id, selected, readDraft(ticketDraftKey(ticket.id))),
  )
  const warm = () => prefetchTicket(client, ticket.id)
  const copy = () => copyReference(ticket.id)

  return (
    <>
      <ContextMenu.Root>
        <ContextMenu.Trigger
          data-testid="ticket-row-menu"
          className={cn(
            'group/row relative block w-full select-none outline-none [-webkit-touch-callout:none]',
            'data-[popup-open]:bg-brand-soft',
          )}
        >
          <Link
            to={
              base === 'inbox'
                ? '/{-$locale}/console/inbox/$id'
                : '/{-$locale}/console/collab/$id'
            }
            params={{
              locale: locale === 'en' ? undefined : locale,
              id: ticket.id,
            }}
            data-ticket={ticket.id}
            data-slide-key={ticket.id}
            data-nested={nested ? 'true' : undefined}
            replace={selected !== undefined}
            aria-current={active ? 'page' : undefined}
            onPointerEnter={warm}
            onPointerDown={warm}
            onFocus={warm}
            data-selected={active ? '' : undefined}
            data-recent={recent ? true : undefined}
            className={cn(
              'list-row grid w-full grid-cols-[auto_minmax(0,1fr)_auto] items-start gap-x-2.5 gap-y-1 text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-running focus-visible:ring-inset',
              nested ? 'py-2 pr-3 pl-3' : TICKET_ROW_PAD,
            )}
          >
            <SessionSelection active={!active && recent} />
            <span className="pt-1">
              <Led tone={tone} size={nested ? 9 : 12} />
            </span>
            <span
              className={cn(
                'line-clamp-2 leading-snug font-medium text-brand-text',
                nested ? 'text-caption' : 'text-body',
              )}
            >
              {ticket.title || ticket.id}
            </span>
            <span className="pt-0.5 text-meta text-brand-label tabular-nums">
              {ago(ticket.updated_at)}
            </span>
            <span className="col-start-2 col-end-4 flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1">
              {hasDraft ? (
                <span
                  data-testid="ticket-draft"
                  className="inline-flex shrink-0 items-center rounded bg-brand-waiting/15 px-1.5 py-0.5 text-meta leading-none font-semibold text-status-waiting"
                >
                  {t`Draft`}
                </span>
              ) : null}
              <span className={cn('text-meta font-medium', toneText[tone])}>
                {statusLabel(ticket)}
              </span>
              {groupMeta}
              <RepoRoute
                from={nested ? null : ticket.from}
                to={ticket.to}
                repos={ticket.repos}
                handler={nested ? null : ticket.handler?.repo}
              />
            </span>
          </Link>
          <RowCopyButton
            id={ticket.id}
            copy={copyReference}
            className="hidden md:left-1.5 md:grid"
          />
        </ContextMenu.Trigger>
        <ContextMenu.Portal>
          <ContextMenu.Positioner className="z-[60]">
            <ContextMenu.Popup
              data-deck
              data-testid="ticket-row-context-menu"
              className="motion-pop min-w-44 rounded-card border border-brand-edge bg-brand-surface p-1 text-body text-brand-text shadow-lg outline-none"
            >
              <ContextMenu.Item
                data-testid="ticket-row-copy-reference"
                className={menuItemClass}
                onClick={() => void copy()}
              >
                <Hash size={14} aria-hidden />
                {t`Copy reference`}
              </ContextMenu.Item>
            </ContextMenu.Popup>
          </ContextMenu.Positioner>
        </ContextMenu.Portal>
      </ContextMenu.Root>
    </>
  )
}
