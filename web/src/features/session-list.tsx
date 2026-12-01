// 会话 left rail as an IM chat list (Telegram Web orientation): one row per
// workstation, repo as a quiet section head, unread = waiting or done-unseen.
// A workstation with several sessions becomes a foldable header plus one
// stable sub-row per session (session-chat-group) — no focus repaint, every
// session directly reachable. No status Segmented. Opening a single-session
// row resolves the focus session (session-chats) and navigates to
// /sessions/$id. Order: unread first within a repo, then activity time —
// frozen while you work (session-stable).
import { useLingui } from '@lingui/react/macro'
import { Link } from '@tanstack/react-router'
import { PanelsTopLeft, Search } from 'lucide-react'
import { m } from 'motion/react'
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
import { ChatGroupRow } from './session-chat-group'
import { ChatRow } from './session-chat-row'
import { useIsWide } from '#/lib/use-media'
import { NOT_PAIRED } from '#/lib/remote-link'
import { RepoLinksSheet } from './repo-links'
import type { RepoLinksTarget } from './repo-links'
import { RepoSectionHeader } from './repo-section-header'
import { SessionListSkeleton } from './session-skeleton'
import { SessionStatusStrip } from './session-status-strip'
import { NewSessionButton } from './session-new'
import { useStageText } from './session-new-panels'
import { isVirtualSessionId, jobSessionId } from './session-new-route'
import type { NewSessionJob } from './session-new-route'
import {
  buildChatGroups,
  chatPreview,
  promoteSessionPins,
} from './session-chats'
import { openGlobalSessionSearch } from './session-global-search'
import type { SessionChat } from './session-chats'
import {
  chatTimeBucket,
  formatChatClock,
  formatChatDate,
  formatChatWeekday,
} from './chat-time'
import { retainPendingRouteRow, useStableChatOrder } from './session-stable'
import { useSessionPinRows } from './session-pin'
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
import {
  SESSION_ROW_LAYOUT_TRANSITION,
  SessionSelection,
} from './session-row-motion'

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

function useChatPreviewLabels() {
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

function useChatTimeLabel() {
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
  if (jobs.length === 0) return null
  return (
    <section
      data-testid="creating-sessions"
      aria-label={t`Creating sessions`}
      className="border-b border-brand-edge bg-brand-surface"
    >
      <ul className="chat-list">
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
              layout="position"
              transition={SESSION_ROW_LAYOUT_TRANSITION}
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
      </ul>
    </section>
  )
}

export function SessionList({
  selected,
  split = false,
}: { selected?: string; split?: boolean } = {}) {
  const { t } = useLingui()
  const sessions = useSessions()
  const forceLoading = useLoadingDebug('sessions')
  const syncNotice = useForegroundSyncNotice('list')
  const rows = useSessionPinRows(sessions.data?.sessions ?? [])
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
  const groups = useStableChatOrder(
    buildChatGroups(
      tagFilter
        ? rowsWithDrafts.filter((row) => row.tags?.includes(tagFilter))
        : rowsWithDrafts,
    ),
    sessions.data?.host_epoch,
  )
  const previewLabels = useChatPreviewLabels()
  const timeOf = useChatTimeLabel()
  const [linksTarget, setLinksTarget] = useState<RepoLinksTarget | null>(null)
  const [linksOpen, setLinksOpen] = useState(false)
  const wide = useIsWide()
  const listRoot = useRef<HTMLDivElement>(null)
  const listHeadRow = useRef<HTMLDivElement>(null)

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

  const previewOf = (chat: SessionChat) =>
    chatPreview(chat.focus, previewLabels)

  const painted = groups.map((repo) => ({
    ...repo,
    chats: promoteSessionPins(repo.chats),
  }))
  useOpenRecentOnSpace(
    painted.flatMap((repo) => repo.chats.map((chat) => chat.focus.id)),
  )

  useSessionListTrace(painted, selected)

  const visibleCreating = creatingJobs

  const replaceSession =
    wide &&
    (rows.some((row) => row.id === selected) || isVirtualSessionId(selected))
  const loading = forceLoading || sessions.isPending
  const empty =
    painted.every((repo) => repo.chats.length === 0) &&
    visibleCreating.length === 0
  const title = <SessionTitle />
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
      {empty ? (
        sessions.isError && !forceLoading ? null : loading ? (
          <SessionListSkeleton />
        ) : (
          <p className="px-4 py-12 text-center text-caption text-brand-muted">
            {tagFilter
              ? t`No sessions with this tag.`
              : t`No agent sessions are running.`}
          </p>
        )
      ) : (
        <div
          aria-label={t`Agent sessions`}
          className="grid grid-cols-[minmax(0,1fr)] bg-brand-surface"
          data-testid="session-chats"
        >
          <CreatingSessionsList
            jobs={visibleCreating}
            selected={selected}
            replace={replaceSession}
            timeOf={timeOf}
          />
          {painted.map((repo) => (
            <section
              key={repo.key}
              className="group/repo-section bg-brand-surface"
              data-repo={repo.label}
              data-repo-key={repo.key}
            >
              <RepoSectionHeader
                label={repo.label}
                repoRoot={repo.repoRoot}
                fallbackCwd={repo.chats[0]?.focus.cwd}
                onOpen={(target) => {
                  setLinksTarget(target)
                  setLinksOpen(true)
                }}
              />
              <ul className="chat-list">
                {repo.chats.map((chat) => (
                  <m.li
                    layout="position"
                    transition={SESSION_ROW_LAYOUT_TRANSITION}
                    key={
                      chat.grouped || chat.sessions.length > 1
                        ? chat.key
                        : `session:${chat.focus.id}`
                    }
                    data-worktree={chat.title}
                    data-group={
                      chat.grouped || chat.sessions.length > 1 ? '' : undefined
                    }
                  >
                    {chat.grouped || chat.sessions.length > 1 ? (
                      <ChatGroupRow
                        chat={chat}
                        selectedId={selected}
                        replace={replaceSession}
                        preview={previewOf(chat)}
                        timeOf={timeOf}
                      />
                    ) : (
                      <ChatRow
                        chat={chat}
                        selectedId={selected}
                        replace={replaceSession}
                        preview={previewOf(chat)}
                        timeLabel={timeOf(chat.focus.ts)}
                      />
                    )}
                  </m.li>
                ))}
              </ul>
            </section>
          ))}
        </div>
      )}
      <RepoLinksSheet
        open={linksOpen}
        onOpenChange={setLinksOpen}
        target={linksTarget}
      />
    </SessionTagsProvider>
  )
  if (split)
    return (
      <SplitColumn
        label={t`Agent sessions`}
        className="bg-brand-surface [--split-pad:0.75rem]"
        headClassName="relative z-20 overflow-visible"
        foot={<SessionStatusStrip selected={selected} replace />}
        overlay={<SelectedRowEdgeBar selected={selected} painted={painted} />}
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
        <SessionStatusStrip selected={selected} replace={replaceSession} head />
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
