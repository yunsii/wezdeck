// 会话 left rail as an IM chat list (Telegram Web orientation): one row per
// workstation, repo as a quiet section head, unread = waiting or done-unseen.
// A workstation with several sessions becomes a foldable header plus one
// stable sub-row per session (session-chat-group) — no focus repaint, every
// session directly reachable. No status Segmented. Opening a single-session
// row resolves the focus session (session-chats) and navigates to
// /sessions/$id. Order is fixed (session-chats buildChatGroups): repos and
// workstations by name, so the status strip's cycle walks a list that holds.
import { useLingui } from '@lingui/react/macro'
import { AnimatePresence, m } from 'motion/react'
import { Link } from '@tanstack/react-router'
import { PanelsTopLeft, Search } from 'lucide-react'
import { useEffect, useRef, useState } from 'react'

import { AgentAvatar, agentLabel } from './agent-avatar'
import { StickyBar } from '#/components/deck/sticky-bar'
import { SplitColumn } from '#/components/deck/split-column'
import { Button } from '#/components/ui/button'
import { cn } from '#/lib/utils'
import { useLoadingDebug } from '#/lib/loading-debug'
import { useOpenRecentOnSpace } from './session-space'
import { useLocale } from '#/lib/locale-context'
import { trace } from '#/lib/client-trace'
import { ChatListItem } from './session-list-item'
import { SessionRowMenu } from './session-row-menu'
import { useIsWide } from '#/lib/use-media'
import { NOT_PAIRED } from '#/lib/remote-link'
import { RepoLinksSheet } from './repo-links'
import { MountOnOpen } from '#/components/ui/sheet'
import type { RepoLinksTarget } from './repo-links'
import { RepoSectionHeader } from './repo-section-header'
import { SessionListSkeleton } from './session-skeleton'
import { SessionViewTabs, ViewEmpty } from './session-view-tabs'
import { viewGroups } from './session-view-groups'
import { useHeldQueue, useSessionView } from './session-views'
import type { SessionView } from './session-views'
import { ViewSwipeArea } from './session-view-swipe'
import { useRecentRowMark } from './session-recent'
import {
  ReorderBar,
  reorderListProps,
  useChatOrder,
  useReorderKeys,
  useReorderRepo,
} from './session-reorder'
import { NewSessionButton } from './session-new'
import { useStageText } from './session-new-panels'
import { isVirtualSessionId, jobSessionId } from './session-new-route'
import type { NewSessionJob } from './session-new-route'
import { buildChatGroups, chatPreview, repoHeaderOf } from './session-chats'
import { openGlobalSessionSearch } from './session-global-search'
import type { SessionChat } from './session-chats'
import {
  chatTimeBucket,
  formatChatClock,
  formatChatDate,
  formatChatWeekday,
} from './chat-time'
import { retainPendingRouteRow } from './session-stable'
import { useSessionListTrace } from './session-list-trace'
import { SelectedRowEdgeBar } from './session-list-reveal'
import {
  ForegroundSyncNotice,
  useForegroundSyncNotice,
} from './foreground-sync'
import { useSessions } from './console-sessions'
import type { SessionCard } from './console-sessions'
import { useReplyPreviews } from './session-reply-preview'
import { readDraft, sessionDraftKey, useDraftRevision } from '#/lib/use-draft'
import { openTerminalWindows } from './terminal-windows'
import { SessionTagsProvider } from './session-tags-editor'
import { SessionTagFilter, useSessionTagFilter } from './session-tag-filter'
import { ROW_PRESENCE, SessionSelection } from './session-row-motion'

function useRowsDuringPendingHandoff(
  rows: Array<SessionCard>,
  selected?: string,
) {
  const held = useRef<SessionCard | undefined>(undefined)
  const wasHolding = useRef(false)
  const current = rows.find((row) => row.id === selected)
  useEffect(() => {
    if (current) held.current = current
    else if (!selected?.startsWith('pending-')) held.current = undefined
  }, [current, selected])
  const result = retainPendingRouteRow(rows, selected ?? '', held.current)
  const holding = result !== rows
  useEffect(() => {
    if (holding && !wasHolding.current)
      trace('session-follow', { action: 'pending-row-held', id: selected })
    wasHolding.current = holding
  }, [holding, selected])
  return result
}

export function useChatPreviewLabels() {
  const { t } = useLingui()
  return {
    waiting: t`Waiting on you`,
    needsConfirm: t`Needs a decision`,
    done: t`Done`,
    failed: t`Failed`,
    working: t`Working`,
    empty: t`No human message yet`,
  }
}

export function useChatTimeLabel() {
  const { t } = useLingui()
  const { locale } = useLocale()
  return (ms?: number) => {
    if (!ms) return ''
    const bucket = chatTimeBucket(ms)
    if (bucket === 'today') return formatChatClock(ms, locale)
    if (bucket === 'yesterday') return t`Yesterday`
    if (bucket === 'weekday') return formatChatWeekday(ms, locale)
    return formatChatDate(ms, locale)
  }
}

function ChatSearch() {
  const { t } = useLingui()
  return (
    <Button
      variant="plain"
      type="button"
      data-search
      data-testid="chat-search"
      aria-haspopup="dialog"
      title={t`Search sessions`}
      onClick={openGlobalSessionSearch}
      className="flex h-9 min-h-9 min-w-0 flex-1 items-center gap-2 rounded-md border border-brand-edge px-2.5 text-left text-caption text-brand-muted"
    >
      <Search size={16} aria-hidden className="shrink-0" />
      <span className="truncate">{t`Search sessions`}</span>
    </Button>
  )
}

function SessionListControls({
  rows,
  tag,
  onTag,
}: {
  rows: SessionCard[]
  tag: string
  onTag: (tag: string) => void
}) {
  const { t } = useLingui()
  return (
    <>
      <ChatSearch />
      <SessionTagFilter rows={rows} selected={tag} onSelect={onTag} />
      <Button
        variant="plain"
        size="none"
        type="button"
        aria-label={t({ message: 'Terminal windows' })}
        title={t({ message: 'Terminal windows' })}
        data-testid="terminal-windows-button"
        onClick={() => openTerminalWindows()}
        className="flex size-9 shrink-0 items-center justify-center rounded-md border border-brand-edge text-brand-muted hover:bg-brand-soft"
      >
        <PanelsTopLeft size={17} aria-hidden />
      </Button>
      <NewSessionButton />
    </>
  )
}

function SessionTitle() {
  const { t } = useLingui()
  return (
    <h1 className="hidden text-body font-semibold md:block">
      {t({ message: 'Sessions', context: 'nav' })}
    </h1>
  )
}

function CreatingSessionsList({
  jobs,
  selected,
  replace,
  timeOf,
}: {
  jobs: Array<NewSessionJob>
  selected?: string
  replace: boolean
  timeOf: (ms?: number) => string
}) {
  const { t } = useLingui()
  const { locale } = useLocale()
  const localeParam = locale === 'en' ? undefined : locale
  const stageText = useStageText()
  return (
    <AnimatePresence initial={false}>
      {jobs.length ? (
        <m.section
          key="creating"
          {...ROW_PRESENCE}
          data-testid="creating-sessions"
          aria-label={t`Creating sessions`}
          className="border-b border-brand-edge bg-brand-surface"
        >
          <ul className="chat-list">
            <AnimatePresence initial={false}>
              {jobs.map((job) => {
                const virtualId = jobSessionId(job.job)
                const active = selected === virtualId
                const tone =
                  job.stage === 'failed'
                    ? 'error'
                    : job.stage === 'waiting_trust'
                      ? 'waiting'
                      : 'running'
                const title =
                  job.group_name ||
                  job.repo_label ||
                  job.repo?.split('/').pop() ||
                  t`New session`
                const status = stageText({
                  stage: job.stage,
                  branch: job.branch,
                  error: job.error,
                  mode: job.mode,
                })
                return (
                  <m.li
                    key={job.job}
                    {...ROW_PRESENCE}
                    data-creating-job={job.job}
                  >
                    <Link
                      to="/{-$locale}/console/sessions/$id"
                      params={{ locale: localeParam, id: virtualId }}
                      replace={replace}
                      aria-current={active ? 'page' : undefined}
                      className={cn(
                        'list-row flex h-18 items-center gap-3 px-3 py-0.5',
                        active && 'row-selected',
                      )}
                    >
                      <SessionSelection active={active} />
                      <AgentAvatar
                        profile={job.agent_profile}
                        size={48}
                        tone={tone}
                      />
                      <span className="grid min-w-0 flex-1 gap-0.5">
                        <span className="flex items-baseline justify-between gap-2">
                          <span className="truncate text-body font-semibold text-brand-text">
                            {title} · {agentLabel('', job.agent_profile)}
                          </span>
                          {job.created_at ? (
                            <span className="shrink-0 text-meta text-brand-label tabular-nums">
                              {timeOf(job.created_at)}
                            </span>
                          ) : null}
                        </span>
                        <span className="truncate text-caption leading-5 text-brand-muted">
                          {job.prompt ? `${status} · ${job.prompt}` : status}
                        </span>
                      </span>
                    </Link>
                  </m.li>
                )
              })}
            </AnimatePresence>
          </ul>
        </m.section>
      ) : null}
    </AnimatePresence>
  )
}

/** the phone list's sticky head height, as --session-list-head on the list */
function useListHeadHeight(
  split: boolean,
  listRoot: React.RefObject<HTMLDivElement | null>,
  listHeadRow: React.RefObject<HTMLDivElement | null>,
) {
  useEffect(() => {
    if (split) return
    const root = listRoot.current
    const bar = listHeadRow.current?.parentElement
    if (!root || !bar || typeof ResizeObserver === 'undefined') return
    // the exact (fractional) height: offsetHeight rounds, and a 3.5× phone
    // showed the rounding as a seam under the head
    const syncHeadHeight = () => {
      const height = bar.getBoundingClientRect().height
      root.style.setProperty('--session-list-head', `${height}px`)
    }
    syncHeadHeight()
    const observer = new ResizeObserver(syncHeadHeight)
    observer.observe(bar)
    return () => {
      observer.disconnect()
      root.style.removeProperty('--session-list-head')
    }
  }, [split])
}

export function SessionList({
  selected,
  split = false,
}: { selected?: string; split?: boolean } = {}) {
  const { t } = useLingui()
  const sessions = useSessions()
  const forceLoading = useLoadingDebug('sessions')
  const syncNotice = useForegroundSyncNotice('list')
  const rows = sessions.data?.sessions ?? []
  const { selected: tagFilter, select: setTagFilter } = useSessionTagFilter()
  const stableRows = useRowsDuringPendingHandoff(rows, selected)
  const rowsWithReplies = useReplyPreviews(stableRows)
  const creatingJobs = sessions.data?.creating_jobs ?? []
  useDraftRevision()
  // Keep the raw trimmed draft on each row so sub-rows can preserve their
  // compact/two-line height when selected; each row hides its Draft pill on
  // the active item via visibleDraft().
  const rowsWithDrafts = rowsWithReplies.map((row) => ({
    ...row,
    draft: readDraft(sessionDraftKey(row.id)).trim(),
  }))
  const savedOrder = sessions.data?.chat_order
  const chatOrder = useChatOrder(savedOrder)
  const reorderRepo = useReorderRepo()
  const view = useSessionView()
  const tagged = tagFilter
    ? rowsWithDrafts.filter((row) => row.tags?.includes(tagFilter))
    : rowsWithDrafts
  const groups = buildChatGroups(tagged, chatOrder)
  const previewLabels = useChatPreviewLabels()
  const timeOf = useChatTimeLabel()
  const [linksTarget, setLinksTarget] = useState<RepoLinksTarget | null>(null)
  const [linksOpen, setLinksOpen] = useState(false)
  const wide = useIsWide()
  const listRoot = useRef<HTMLDivElement>(null)
  const listHeadRow = useRef<HTMLDivElement>(null)

  useListHeadHeight(split, listRoot, listHeadRow)

  const previewOf = (chat: SessionChat) =>
    chatPreview(chat.focus, previewLabels)

  // 收件箱 / 进行中 filter the same sections and rows (session-view-groups)
  const held = useHeldQueue(rowsWithDrafts)
  const shown = viewGroups(groups, held, view)
  useOpenRecentOnSpace(
    shown.flatMap((repo) => repo.chats.map((chat) => chat.focus.id)),
  )

  useSessionListTrace(shown, selected)
  useRecentRowMark(!split, shown)
  // order is the 全部 map's: a view sorts by state, so it does not drag
  useReorderKeys(view === 'all' ? groups : [], savedOrder)

  const replaceSession =
    wide &&
    (rows.some((row) => row.id === selected) || isVirtualSessionId(selected))
  const loading = forceLoading || sessions.isPending
  const empty =
    groups.every((repo) => repo.chats.length === 0) && creatingJobs.length === 0
  const title = <SessionTitle />
  // one view's rows (pure): the pager renders the view shown and, mid-swipe,
  // the one beside it
  const renderView = (v: SessionView) =>
    empty ? (
      sessions.isError && !forceLoading ? null : loading ? (
        <SessionListSkeleton />
      ) : (
        <p className="px-4 py-12 text-center text-caption text-brand-muted">
          {tagFilter
            ? t`No sessions with this tag.`
            : t`No agent sessions are running.`}
        </p>
      )
    ) : v !== 'all' && viewGroups(groups, held, v).length === 0 ? (
      <ViewEmpty view={v} />
    ) : (
      <SessionRowMenu>
        <div
          // a fresh list per view and tag: switching them animates no row
          key={`${v}|${tagFilter}`}
          aria-label={t`Agent sessions`}
          className="grid grid-cols-[minmax(0,1fr)] bg-brand-surface"
          data-testid="session-chats"
          data-view={v}
        >
          <CreatingSessionsList
            jobs={v === 'all' ? creatingJobs : []}
            selected={selected}
            replace={replaceSession}
            timeOf={timeOf}
          />
          <AnimatePresence initial={false}>
            {viewGroups(groups, held, v).map((repo) => (
              <m.section
                key={repo.key}
                {...ROW_PRESENCE}
                className="group/repo-section bg-brand-surface"
                data-repo={repo.label}
                data-repo-key={repo.key}
              >
                <RepoSectionHeader
                  {...repoHeaderOf(repo, sessions.data?.repo_capacity)}
                  onOpen={(target) => {
                    setLinksTarget(target)
                    setLinksOpen(true)
                  }}
                />
                {v === 'all' && reorderRepo === repo.key ? (
                  <ReorderBar />
                ) : null}
                <ul
                  className="chat-list"
                  {...reorderListProps(v === 'all' && reorderRepo === repo.key)}
                >
                  <AnimatePresence initial={false}>
                    {repo.chats.map((chat) => (
                      <ChatListItem
                        // the worktree (one per repo): a row that gains a second
                        // session stays the same row instead of leaving and coming
                        key={chat.key}
                        repo={repo}
                        chat={chat}
                        reordering={v === 'all' && reorderRepo === repo.key}
                        section={chat.section}
                        dimmed={chat.handled}
                        saved={savedOrder?.[repo.key]}
                        selected={selected}
                        replace={replaceSession}
                        preview={previewOf(chat)}
                        timeOf={timeOf}
                      />
                    ))}
                  </AnimatePresence>
                </ul>
              </m.section>
            ))}
          </AnimatePresence>
        </div>
      </SessionRowMenu>
    )
  // a sideways swipe pages 收件箱 / 进行中 / 全部 (not while dragging order)
  const body = (
    <SessionTagsProvider>
      {sessions.isError ? (
        <p
          role="status"
          className="border-b border-l-[3px] border-b-brand-edge border-l-brand-waiting bg-brand-waiting/10 px-3 py-2.5 text-caption break-words"
        >
          {sessions.error.message === NOT_PAIRED
            ? t`Sessions come over the remote link, and this device is not paired yet. On the host run scripts/dev/install-remote-relay.sh --pair and open the link here.`
            : String(sessions.error.message)}
        </p>
      ) : null}
      <ViewSwipeArea
        enabled={!loading && !empty && !reorderRepo}
        slide={!split}
        render={renderView}
      />
      <MountOnOpen open={linksOpen}>
        <RepoLinksSheet
          open={linksOpen}
          onOpenChange={setLinksOpen}
          target={linksTarget}
        />
      </MountOnOpen>
    </SessionTagsProvider>
  )
  if (split)
    return (
      <SplitColumn
        label={t`Agent sessions`}
        className="bg-brand-surface [--split-pad:0.75rem]"
        headClassName="relative z-20 overflow-visible"
        foot={<SessionViewTabs selected={selected} />}
        overlay={<SelectedRowEdgeBar selected={selected} painted={shown} />}
        head={
          <>
            <div className="flex min-w-0 items-center gap-2">
              {title}
              <SessionListControls
                rows={rows}
                tag={tagFilter}
                onTag={setTagFilter}
              />
            </div>
            <ForegroundSyncNotice
              kind="list"
              notice={selected ? null : syncNotice}
            />
          </>
        }
      >
        {body}
      </SplitColumn>
    )
  return (
    <div
      ref={listRoot}
      className="flex min-h-full w-full flex-1 flex-col bg-brand-surface"
    >
      <h1 className="sr-only md:hidden">
        {t({ message: 'Sessions', context: 'nav' })}
      </h1>
      <StickyBar className="session-list-head top-0 mx-0 my-0 border-b border-brand-edge bg-brand-surface/95 px-3 pt-[max(var(--safe-top),0.5rem)] pb-2 md:static md:border-b-0 md:bg-transparent md:px-3 md:py-2.5 md:shadow-[inset_0_-1px_0_var(--brand-edge)] md:backdrop-blur-none">
        <div ref={listHeadRow} className="flex min-w-0 items-center gap-2">
          {title}
          <SessionListControls
            rows={rows}
            tag={tagFilter}
            onTag={setTagFilter}
          />
        </div>
        <SessionViewTabs selected={selected} />
        <ForegroundSyncNotice
          kind="list"
          notice={selected ? null : syncNotice}
        />
      </StickyBar>
      {body}
    </div>
  )
}

// Legacy exports: wide split / remember-opened used a status filter. The IM
// list has no filter; callers that still import these get a no-op "all".
export type SessionFilter = 'all'
export const SESSION_FILTERS: Record<
  SessionFilter,
  (row: SessionCard) => boolean
> = { all: () => true }
export const useSessionFilter = (): [
  SessionFilter,
  (value: SessionFilter) => void,
] => ['all', () => {}]
export const readSessionFilter = (): SessionFilter => 'all'

// re-export for switcher / tests that counted waiting sessions
export { needsYou } from './console-sessions'
