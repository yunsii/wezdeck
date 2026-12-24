import { useLingui } from '@lingui/react/macro'
import { Search, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'
import type { RefObject } from 'react'

import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'

import { AgentAvatar, agentLabel } from './agent-avatar'
import type { AskState, SearchItem } from './session-global-search-types'
import { ListSkeleton } from '#/components/deck/list-skeleton'

export function GlobalSearchResults({
  query,
  onQuery,
  inputRef,
  items,
  total,
  indexing,
  pending,
  error,
  more,
  loadingMore,
  onMore,
  onSelect,
  partial = false,
  ask,
  onAsk,
  onLeaveAsk,
}: {
  query: string
  onQuery: (value: string) => void
  inputRef: RefObject<HTMLInputElement | null>
  items: Array<SearchItem>
  total: number
  indexing: boolean
  pending: boolean
  error?: string
  more: boolean
  loadingMore: boolean
  onMore: () => void
  onSelect: (key: string, rank?: number) => void
  partial?: boolean
  /** 让 agent 找: on screen in place of the keyword results */
  ask: AskState | null
  onAsk: () => void
  onLeaveAsk: () => void
}) {
  const { t } = useLingui()
  const asked = query.trim()
  const asking = Boolean(asked) && !ask
  return (
    <>
      <div className="sticky top-0 z-10 border-b border-brand-edge bg-brand-deck px-4 py-3">
        <label className="relative block">
          <Search
            size={17}
            aria-hidden
            className="pointer-events-none absolute top-1/2 left-3 -translate-y-1/2 text-brand-muted"
          />
          <Input
            ref={inputRef}
            type="search"
            value={query}
            onChange={(event) => onQuery(event.target.value)}
            onKeyDown={(event) => {
              // Ctrl+Enter (⌘+Enter): ask the agent instead
              if (
                event.key === 'Enter' &&
                (event.ctrlKey || event.metaKey) &&
                query.trim()
              ) {
                event.preventDefault()
                onAsk()
              }
            }}
            placeholder={t`Search sessions`}
            aria-label={t`Search sessions`}
            data-testid="global-session-search-input"
            className="pl-10"
          />
        </label>
        {asking ? (
          <Button
            variant="plain"
            type="button"
            onClick={onAsk}
            data-testid="session-search-ask"
            className="mt-2 flex min-h-9 w-full items-center gap-2 rounded-control px-2 text-left text-caption text-brand-text hover:bg-brand-soft"
          >
            <Sparkles
              size={15}
              aria-hidden
              className="shrink-0 text-brand-running"
            />
            <span className="min-w-0 flex-1 truncate">
              {t`Ask an agent to find “${asked}”`}
            </span>
            <kbd className="shrink-0 text-meta text-brand-label">
              Ctrl+Enter
            </kbd>
          </Button>
        ) : null}
      </div>
      {ask ? (
        <AskResults
          ask={ask}
          onSelect={onSelect}
          onRetry={onAsk}
          onLeave={onLeaveAsk}
        />
      ) : pending ? (
        <ListSkeleton
          rows={4}
          lead="avatar"
          lines={2}
          rowClassName="min-h-16 px-4"
        />
      ) : error ? (
        <p role="alert" className="px-4 py-6 text-caption text-status-error">
          {error}
        </p>
      ) : (
        <>
          <div className="px-4 py-2 text-meta text-brand-label">
            {query
              ? partial
                ? t`Partial matches`
                : t`Search results`
              : t`Recent conversations`}{' '}
            · {total}
            {indexing ? ` · ${t`Updating…`}` : ''}
          </div>
          {items.length === 0 && !indexing ? (
            <p className="px-4 py-8 text-caption text-brand-muted">
              {query
                ? t`No sessions match that search. Ctrl+Enter asks an agent.`
                : t`No sessions match that search.`}
            </p>
          ) : null}
          <ResultList items={items} onSelect={onSelect} />
          {more ? (
            <Button
              variant="plain"
              type="button"
              disabled={loadingMore}
              onClick={onMore}
              className="min-h-11 w-full justify-center"
            >
              {loadingMore ? t`Loading…` : t`Load more`}
            </Button>
          ) : null}
        </>
      )}
    </>
  )
}

function ResultList({
  items,
  onSelect,
}: {
  items: Array<SearchItem>
  onSelect: (key: string, rank: number) => void
}) {
  const { t } = useLingui()
  return (
    <ul className="divide-y divide-brand-edge">
      {items.map((item, rank) => (
        <li key={item.key}>
          <Button
            variant="plain"
            type="button"
            onClick={() => onSelect(item.key, rank)}
            className="flex min-h-16 w-full items-center gap-3 px-4 py-2 text-left"
            data-search-session={item.id}
          >
            <AgentAvatar
              agent={item.agent}
              profile={item.profile}
              size={32}
              tone="idle"
            />
            <span className="grid min-w-0 flex-1 gap-0.5">
              <span className="truncate text-body font-medium">
                {item.title || item.prompt || t`Untitled session`}
              </span>
              {item.why ? (
                <span
                  data-testid="session-search-why"
                  className="flex min-w-0 items-center gap-1 text-caption text-brand-text"
                >
                  <Sparkles
                    size={12}
                    aria-hidden
                    className="shrink-0 text-brand-running"
                  />
                  <span className="truncate">{item.why}</span>
                </span>
              ) : (
                <span className="truncate text-caption text-brand-muted">
                  {item.matched_task || item.prompt || item.worktree}
                </span>
              )}
              <span className="truncate text-meta text-brand-label">
                {item.repo_label} · {item.worktree.split('/').at(-1)} ·{' '}
                {agentLabel(item.agent, item.profile)} ·{' '}
                {item.open ? t`Open` : t`History`}
              </span>
            </span>
          </Button>
        </li>
      ))}
    </ul>
  )
}

/** seconds since `from`, ticking while `on` */
function useElapsed(from: number, on: boolean) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    if (!on) return
    const timer = setInterval(() => setNow(Date.now()), 1_000)
    return () => clearInterval(timer)
  }, [on])
  return Math.max(0, Math.round((now - from) / 1_000))
}

function AskResults({
  ask,
  onSelect,
  onRetry,
  onLeave,
}: {
  ask: AskState
  onSelect: (key: string, rank: number) => void
  onRetry: () => void
  onLeave: () => void
}) {
  const { t } = useLingui()
  const running = !ask.error && (!ask.job || ask.job.stage === 'running')
  const seconds = useElapsed(ask.started, running)
  const failed = ask.error || (ask.job?.stage === 'failed' && ask.job.error)
  const items = ask.job?.stage === 'done' ? (ask.job.items ?? []) : []
  const found = items.length
  const candidates = ask.job?.candidates || '…'
  return (
    <div
      data-testid="session-search-ask-results"
      data-stage={running ? 'running' : failed ? 'failed' : 'done'}
    >
      <div className="flex items-center gap-2 px-4 py-2 text-meta text-brand-label">
        <Sparkles
          size={12}
          aria-hidden
          className="shrink-0 text-brand-running"
        />
        <span className="min-w-0 flex-1 truncate" role="status">
          {running
            ? ask.job
              ? t`The agent is reading ${candidates} conversations · ${seconds}s`
              : t`Asking the agent · ${seconds}s`
            : failed
              ? t`The agent search failed`
              : t`Found by the agent · ${found}`}
        </span>
        <Button
          variant="plain"
          size="none"
          type="button"
          onClick={onLeave}
          className="shrink-0 rounded-control px-2 py-1 text-meta text-brand-label hover:bg-brand-soft"
        >
          {t`Keyword results`}
        </Button>
      </div>
      {running ? (
        <ListSkeleton
          rows={3}
          lead="avatar"
          lines={2}
          rowClassName="min-h-16 px-4"
        />
      ) : failed ? (
        <div className="grid gap-3 px-4 py-6">
          <p role="alert" className="text-caption text-status-error">
            {failed}
          </p>
          <Button
            type="button"
            variant="ghost"
            onClick={onRetry}
            className="justify-self-start"
          >
            {t`Try again`}
          </Button>
        </div>
      ) : items.length === 0 ? (
        <p className="px-4 py-8 text-caption text-brand-muted">
          {t`The agent found no conversation that fits. Say it another way, or add when or where it was.`}
        </p>
      ) : (
        <ResultList items={items} onSelect={onSelect} />
      )}
    </div>
  )
}
