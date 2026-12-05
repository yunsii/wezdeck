// Top of a session page, pinned while the thread scrolls under it: back,
// which session this is, and three meters — context used,
// the Claude account's 5-hour and 7-day limits (reported by Claude Code to
// its status line, scripts/runtime/claude-statusline-tap.sh). Tapping the
// meters shows the spend (model, output, cache hit), how fresh the limits
// are. The header's height is shared
// as --session-head so the sticky prompt (chat-sticky.tsx) sits under it.
import { MountOnOpen } from '#/components/ui/sheet'
import { useLingui } from '@lingui/react/macro'
import { Info, MoreHorizontal, RefreshCw, Ticket } from 'lucide-react'
import { useCallback, useEffect, useRef, useState } from 'react'
import type { RefObject } from 'react'
import { BackButton } from '#/components/deck/back-button'
import {
  DETAIL_ROW,
  DetailTitle,
  detailBar,
} from '#/components/deck/detail-header'

import { cn } from '#/lib/utils'
import { AgentAvatar } from './agent-avatar'
import { useUnavailableProfile } from './agent-profiles'
import type { MessagePayload } from './composer-images'
import { jumpPending } from './console-jump-keys'
import type { Detail } from './console-sessions'
import { useSessions } from './console-sessions'
import { useAgo } from './tickets-view'
import { SessionInfo } from './session-info'
import {
  NEAR_FULL,
  usageMetrics,
  usagePercent,
  useUsageLabel,
} from './session-usage'
import { useSessionKeys, useSessionNav } from './session-switcher'
import { openGlobalSessionSearch } from './session-global-search'
import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'
import { SessionActionsSheet } from './session-actions'
import {
  ForegroundSyncStatus,
  useForegroundSyncNotice,
} from './foreground-sync'
import { RepoTicketsSheet, useRepoTickets } from './session-tickets'
import { useStaleRefresh } from '#/lib/use-stale-refresh'
import { RefreshLine } from '#/components/deck/bar'

const tokens = (n: number) =>
  n >= 10_000 ? `${(n / 10_000).toFixed(n >= 100_000 ? 0 : 1)} 万` : String(n)

const isoOf = (unixSeconds?: number) =>
  unixSeconds ? new Date(unixSeconds * 1000).toISOString() : undefined

/** One meter: the label, how much is used, and a fill behind it. */
function Meter({
  label,
  percent,
  note,
}: {
  label: string
  percent: number
  note?: string
}) {
  const used = usagePercent(percent)
  const fill =
    used >= 90
      ? 'bg-brand-error'
      : used >= 75
        ? 'bg-brand-waiting'
        : 'bg-brand-running'
  return (
    // the track is the segmented track's tone: on the white composer area a
    // surface-coloured track hid the unused part, and a 93 % fill read as a
    // pill cut off square (2026-12-05)
    <span className="relative inline-flex h-6 shrink-0 items-center gap-1 overflow-hidden rounded-full bg-(--segment-track) px-2 text-meta text-brand-muted">
      <span
        aria-hidden
        className={cn('absolute inset-y-0 left-0 opacity-20', fill)}
        style={{ width: `${used}%` }}
      />
      <span className="relative">{label}</span>
      <span className="relative font-semibold text-brand-text">{used}%</span>
      {note ? <span className="relative text-brand-label">{note}</span> : null}
    </span>
  )
}

export function SessionUsageAlerts({
  data,
  visibleUsage,
}: {
  data?: Detail
  visibleUsage?: string
}) {
  const { t } = useLingui()
  const label = useUsageLabel()
  const ago = useAgo()
  const [open, setOpen] = useState(false)
  const { usage, account } = data ?? {}
  const visible = visibleUsage?.split(' ')
  const alerts = usageMetrics(usage, account).filter(
    (metric) => metric.percent >= NEAR_FULL && !visible?.includes(metric.id),
  )
  if (!alerts.length) return null
  const usedTokens = tokens(usage?.context ?? 0)
  const limitTokens = tokens(usage?.context_limit ?? 0)
  const outputTokens = tokens(usage?.output ?? 0)
  const limitsAt = ago(isoOf(account?.at))
  const hit =
    usage && usage.input + usage.cache_read
      ? Math.round((usage.cache_read / (usage.input + usage.cache_read)) * 100)
      : 0
  return (
    <div className="grid gap-1">
      <Button
        variant="plain"
        type="button"
        data-testid="session-usage"
        aria-expanded={open}
        onClick={() => setOpen(!open)}
        className="flex min-w-0 flex-wrap items-center gap-1.5 text-left"
      >
        {alerts.map((metric) => {
          const reset = ago(isoOf(metric.resetsAt))
          return (
            <Meter
              key={metric.id}
              label={label(metric.id)}
              percent={metric.percent}
              note={reset ? t`resets ${reset}` : undefined}
            />
          )
        })}
      </Button>
      {open ? (
        <p className="flex flex-wrap gap-x-3 px-1 text-meta text-brand-label">
          {usage?.model ? <span>{usage.model}</span> : null}
          {usage?.context_limit ? (
            <span>{t`Context ${usedTokens} / ${limitTokens}`}</span>
          ) : null}
          {usage ? <span>{t`output ${outputTokens}`}</span> : null}
          {usage ? <span>{t`cache hit ${hit}%`}</span> : null}
          {account ? <span>{t`limits as of ${limitsAt}`}</span> : null}
        </p>
      ) : null}
    </div>
  )
}

function useTicketsShortcut(enabled: boolean, onOpen: () => void) {
  useEffect(() => {
    if (!enabled) return
    const onKey = (event: KeyboardEvent) => {
      const target = event.target as HTMLElement | null
      if (
        event.key !== 't' ||
        event.metaKey ||
        event.ctrlKey ||
        event.altKey ||
        event.shiftKey ||
        target?.closest('input, textarea, select, [contenteditable="true"]') ||
        document.querySelector('[role=dialog], [role=alertdialog]') ||
        jumpPending()
      )
        return
      event.preventDefault()
      trace('session-controls', {
        action: 'open',
        type: 'tickets',
        via: 'keyboard',
      })
      onOpen()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [enabled, onOpen])
}

function HeaderAvatar({ agent, profile }: { agent: string; profile?: string }) {
  const unavailable = useUnavailableProfile(profile)
  return (
    <AgentAvatar
      agent={agent}
      profile={profile}
      size={28}
      unavailable={unavailable ? (unavailable.note ?? '') : undefined}
    />
  )
}

/** Publish the header's height (--session-head on the page) whenever it
 * resizes. Toasts drop under it by its `data-top-bar` (page-toasts.ts). */
function useHeadMetrics(head: RefObject<HTMLElement | null>) {
  useEffect(() => {
    const el = head.current
    const page = document.getElementById('console-main')
    if (!el || !page || typeof ResizeObserver === 'undefined') return
    // no write that changes nothing: a write between two reads forced a
    // second whole-document layout in the session switch's long task
    // (2026-12-03)
    let last = 0
    const observer = new ResizeObserver(() => {
      const height = el.offsetHeight
      if (height === last) return
      last = height
      page.style.setProperty('--session-head', `${height}px`)
    })
    observer.observe(el)
    return () => {
      observer.disconnect()
      page.style.removeProperty('--session-head')
    }
  }, [])
}

/**
 * /new is starting a new conversation in this agent: said in the header's
 * subtitle while the host accepts the command (docs/web-ux.md §11) — it is
 * the page's state; a pill floating under the header covered the
 * conversation (2026-12-04).
 */
export function SessionTransitionStatus() {
  const { t } = useLingui()
  return (
    <span
      role="status"
      data-testid="session-transition-status"
      className="inline-flex min-w-0 items-center gap-1 text-brand-running"
    >
      <RefreshCw size={12} aria-hidden className="shrink-0 animate-spin" />
      <span className="min-w-0 truncate">
        {t`A new conversation is starting in this agent`}
      </span>
    </span>
  )
}

export function SessionHeader({
  id,
  data,
  starting,
  onBack,
  onRename,
  renameDisabled,
  visibleUsage,
  canWrite,
  onRun,
  onNewConversation,
  onSwitchConversation,
  onTicketUse,
}: {
  id: string
  data: Detail | undefined
  /** /new is starting a new conversation: said in the subtitle's place,
   *  before a failed sync (docs/web-ux.md §11) */
  starting?: boolean
  onBack: () => void
  /** Paste `/rename <title>` into the agent TUI (Claude and Grok both honor it). */
  onRename?: (title: string) => void
  visibleUsage?: string
  renameDisabled?: boolean
  canWrite: boolean
  onRun: (
    action: 'key' | 'session.restart',
    args: Record<string, unknown>,
  ) => Promise<boolean>
  onNewConversation: () => Promise<boolean>
  onSwitchConversation: () => void
  onTicketUse?: (payload: MessagePayload) => void
}) {
  const { t } = useLingui()
  const syncNotice = useForegroundSyncNotice('detail', id)
  const [infoOpen, setInfoOpen] = useState(false)
  const [ticketsOpen, setTicketsOpen] = useState(false)
  const [actionsOpen, setActionsOpen] = useState(false)
  const repoTickets = useRepoTickets(id, Boolean(data))
  const ticketCount = repoTickets.openTickets.length
  const openTickets = useCallback(() => setTicketsOpen(true), [])
  useTicketsShortcut(Boolean(data), openTickets)
  const focusSearchOrList = useCallback(() => {
    openGlobalSessionSearch()
  }, [])
  const nav = useSessionNav(id)
  const sessions = useSessions()
  const listRow = sessions.data?.sessions.find((row) => row.id === id)
  const profile = data?.agent_profile || listRow?.agent_profile
  useSessionKeys(nav.jump, focusSearchOrList)
  const head = useRef<HTMLElement>(null)
  // the conversation on screen is a cached copy being refreshed
  const refreshing = useStaleRefresh(['remote', 'session', id])
  useHeadMetrics(head)
  const agent = data?.agent ?? listRow?.agent
  const title = data
    ? data.title || t`Untitled session`
    : listRow
      ? listRow.title || listRow.name || t`Untitled session`
      : ''
  return (
    // opaque: at 95 % a dark user bubble scrolling under it greyed the
    // header (and an image's loading pulse flickered through)
    <header
      ref={head}
      data-testid="session-header"
      data-top-bar
      className={cn(
        detailBar,
        // alerts and the sync notice, when present, sit under the 56 px row
        'sticky top-[var(--safe-top)] z-30 -mx-2.5 -mt-1 grid gap-1.5 px-2.5 has-[>:nth-child(2)]:pb-1.5 md:relative md:mx-0 md:mt-0 md:shrink-0 md:px-[var(--page-x)]',
      )}
    >
      <div className={DETAIL_ROW}>
        {/* the list sits beside the conversation on a wide screen */}
        <BackButton
          onClick={onBack}
          label={t({ message: 'Sessions', context: 'nav' })}
          className="-ml-2 md:hidden"
        />
        <div className="grid min-w-0 flex-1">
          {/* Telegram style: tapping the conversation title opens Session info */}
          <Button
            variant="plain"
            type="button"
            disabled={!data}
            onClick={() => setInfoOpen(true)}
            aria-haspopup="dialog"
            data-testid="session-title"
            data-session-id={data?.id}
            data-chat-id={data?.chat_id ?? data?.id}
            title={t`Session info`}
            className="flex min-w-0 items-center gap-2.5 rounded-control"
          >
            <DetailTitle
              lead={
                agent ? (
                  <HeaderAvatar agent={agent} profile={profile} />
                ) : (
                  <span aria-hidden className="size-7" />
                )
              }
              title={title || t`Loading…`}
              muted={Boolean(data && !data.title)}
              subtitle={
                // the page's state takes the subtitle's place for a moment
                starting ? (
                  <SessionTransitionStatus />
                ) : syncNotice ? (
                  <ForegroundSyncStatus kind="detail" notice={syncNotice} />
                ) : data?.subtitle ? (
                  <span data-testid="session-subtitle">{data.subtitle}</span>
                ) : undefined
              }
            />
          </Button>
          {/* agent, branch, git, node, worktrees and background tasks
              live in the status bar under the composer (session-statusbar) */}
        </div>
        <Button
          variant="ghost"
          size="none"
          type="button"
          disabled={!data}
          onClick={() => setInfoOpen(true)}
          aria-label={t`Session info`}
          aria-haspopup="dialog"
          data-testid="session-info-button"
          className={cn(
            'hidden size-9 shrink-0 items-center justify-center rounded-control text-brand-muted md:inline-flex',
            !data && 'invisible',
          )}
        >
          <Info size={19} aria-hidden />
        </Button>
        <Button
          variant="ghost"
          size="none"
          type="button"
          disabled={!data}
          onClick={() => {
            trace('session-controls', {
              action: 'open',
              type: 'tickets',
              count: ticketCount,
            })
            setTicketsOpen(true)
          }}
          aria-label={t`Repo tickets`}
          title={t`Repo tickets (t)`}
          aria-haspopup="dialog"
          data-testid="session-tickets-button"
          className={cn(
            'relative inline-flex size-9 shrink-0 items-center justify-center rounded-control text-brand-muted',
            !data && 'invisible',
          )}
        >
          <Ticket size={19} aria-hidden />
          {ticketCount ? (
            <span className="absolute -top-0.5 -right-0.5 min-w-4 rounded-full bg-brand-running px-0.5 text-center text-meta leading-4 text-on-running tabular-nums">
              {ticketCount}
            </span>
          ) : null}
        </Button>
        <Button
          variant="ghost"
          size="none"
          type="button"
          disabled={!data}
          onClick={() => {
            trace('session-controls', { action: 'open', type: 'actions' })
            setActionsOpen(true)
          }}
          aria-label={t`Session actions`}
          aria-haspopup="dialog"
          data-testid="session-actions-button"
          className={cn(
            'inline-flex size-9 shrink-0 items-center justify-center rounded-control text-brand-muted',
            !data && 'invisible',
          )}
        >
          <MoreHorizontal size={20} aria-hidden />
        </Button>
        {/* inside the row: a header child would trip its has-[>:nth-child(2)] padding */}
        <RefreshLine on={refreshing} />
      </div>
      <SessionUsageAlerts data={data} visibleUsage={visibleUsage} />
      {data ? (
        <>
          <SessionInfo
            data={data}
            open={infoOpen}
            onClose={() => setInfoOpen(false)}
            onRename={onRename}
            renameDisabled={renameDisabled}
          />
          <MountOnOpen open={ticketsOpen}>
            <RepoTicketsSheet
              session={id}
              writable={canWrite}
              open={ticketsOpen}
              onOpenChange={setTicketsOpen}
              onUsePayload={onTicketUse}
            />
          </MountOnOpen>
          <MountOnOpen open={actionsOpen}>
            <SessionActionsSheet
              id={id}
              agent={data.agent}
              agentProfile={profile}
              running={
                data.status === 'running' &&
                data.running_kind !== 'background' &&
                !data.interrupt_pending
              }
              disabled={!canWrite}
              open={actionsOpen}
              onOpenChange={setActionsOpen}
              onRun={onRun}
              onNewConversation={onNewConversation}
              onSwitchConversation={onSwitchConversation}
            />
          </MountOnOpen>
        </>
      ) : null}
    </header>
  )
}
