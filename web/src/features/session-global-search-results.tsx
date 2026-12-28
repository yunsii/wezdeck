import { useLingui } from '@lingui/react/macro'
import { Search } from 'lucide-react'
import { useLayoutEffect, useRef } from 'react'
import type { RefObject } from 'react'

import { ListSkeleton } from '#/components/deck/list-skeleton'
import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'

import { AskResults, AskRow } from './session-global-search-agent'
import { SearchRecents } from './session-global-search-recents'
import { SearchRows } from './session-global-search-rows'
import type { SearchItem, SearchRecent } from './session-global-search-types'
import { rememberSearch } from './session-search-store'

export type KeywordSearch = {
  /** the query `items` answer: behind the box while the next one loads */
  shownQuery: string
  items: Array<SearchItem>
  total: number
  indexing: boolean
  partial: boolean
  pending: boolean
  error?: string
  more: boolean
  loadingMore: boolean
  onMore: () => void
}

export function GlobalSearchResults({
  query,
  onQuery,
  onComposing,
  inputRef,
  search,
  onSelect,
  recents,
  onRecent,
  viewing,
  onAsk,
  onView,
  onLeaveAsk,
}: {
  query: string
  onQuery: (value: string) => void
  onComposing: (composing: boolean) => void
  inputRef: RefObject<HTMLInputElement | null>
  search: KeywordSearch
  onSelect: (key: string, rank?: number) => void
  recents: Array<SearchRecent>
  onRecent: (recent: SearchRecent) => void
  /** 让 agent 找: on screen in place of the keyword results */
  viewing?: SearchRecent
  onAsk: (fresh?: boolean) => void
  onView: (ask: SearchRecent) => void
  onLeaveAsk: () => void
}) {
  const { t } = useLingui()
  const list = useRef<HTMLDivElement>(null)
  const shown = viewing ? `agent:${viewing.q}` : search.shownQuery
  // other results start at their top
  useLayoutEffect(() => {
    list.current?.scrollTo({ top: 0 })
  }, [shown])
  return (
    <>
      <div className="shrink-0 border-b border-brand-edge bg-brand-deck px-4 pt-2 pb-2">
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
            onCompositionStart={() => onComposing(true)}
            onCompositionEnd={() => onComposing(false)}
            onBlur={() => onComposing(false)}
            onKeyDown={(event) => {
              if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
              // Ctrl+Enter (⌘+Enter): ask the agent instead
              if (event.ctrlKey || event.metaKey) {
                event.preventDefault()
                onAsk()
              } else if (!viewing) rememberSearch(query)
            }}
            placeholder={t`Search sessions`}
            aria-label={t`Search sessions`}
            data-testid="global-session-search-input"
            className="pl-10"
          />
        </label>
        <AskRow
          query={query}
          recents={recents}
          viewing={viewing}
          onAsk={() => onAsk()}
          onView={onView}
          onLeave={onLeaveAsk}
        />
      </div>
      <div
        ref={list}
        data-testid="session-search-list"
        data-shown={shown}
        className="min-h-0 flex-1 overflow-y-auto overscroll-contain [scrollbar-gutter:stable]"
      >
        {viewing ? (
          <AskResults
            key={viewing.at}
            ask={viewing}
            onSelect={onSelect}
            onRetry={() => onAsk(true)}
          />
        ) : (
          <>
            {search.shownQuery || search.pending ? null : (
              <SearchRecents recents={recents} onPick={onRecent} />
            )}
            <KeywordResults search={search} onSelect={onSelect} />
          </>
        )}
      </div>
    </>
  )
}

function KeywordResults({
  search,
  onSelect,
}: {
  search: KeywordSearch
  onSelect: (key: string, rank: number) => void
}) {
  const { t } = useLingui()
  if (search.pending)
    return (
      <ListSkeleton
        rows={4}
        lead="avatar"
        lines={2}
        rowClassName="min-h-16 px-4"
      />
    )
  if (search.error)
    return (
      <p role="alert" className="px-4 py-6 text-caption text-status-error">
        {search.error}
      </p>
    )
  return (
    <>
      <div className="px-4 py-2 text-meta text-brand-label">
        {search.shownQuery
          ? search.partial
            ? t`Partial matches`
            : t`Search results`
          : t`Recent conversations`}{' '}
        · {search.total}
        {search.indexing ? ` · ${t`Updating…`}` : ''}
      </div>
      {search.items.length === 0 && !search.indexing ? (
        <p className="px-4 py-8 text-caption text-brand-muted">
          {search.shownQuery
            ? t`No sessions match that search. Ctrl+Enter asks an agent.`
            : t`No sessions match that search.`}
        </p>
      ) : null}
      <SearchRows items={search.items} onSelect={onSelect} />
      {search.more ? (
        <Button
          variant="plain"
          type="button"
          disabled={search.loadingMore}
          onClick={search.onMore}
          className="min-h-11 w-full justify-center"
        >
          {search.loadingMore ? t`Loading…` : t`Load more`}
        </Button>
      ) : null}
    </>
  )
}
