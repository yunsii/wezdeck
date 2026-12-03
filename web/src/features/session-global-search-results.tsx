import { useLingui } from '@lingui/react/macro'
import { Search } from 'lucide-react'
import type { RefObject } from 'react'

import { Button } from '#/components/ui/button'
import { Input } from '#/components/ui/input'

import { AgentAvatar, agentLabel } from './agent-avatar'
import type { SearchItem } from './session-global-search-types'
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
  onSelect: (key: string) => void
}) {
  const { t } = useLingui()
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
            placeholder={t`Search sessions`}
            aria-label={t`Search sessions`}
            data-testid="global-session-search-input"
            className="min-h-11 w-full pl-10"
          />
        </label>
      </div>
      {pending ? (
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
            {query ? t`Search results` : t`Recent conversations`} · {total}
            {indexing ? ` · ${t`Updating…`}` : ''}
          </div>
          {items.length === 0 && !indexing ? (
            <p className="px-4 py-8 text-caption text-brand-muted">
              {t`No sessions match that search.`}
            </p>
          ) : null}
          <ul className="divide-y divide-brand-edge">
            {items.map((item) => (
              <li key={item.key}>
                <Button
                  variant="plain"
                  type="button"
                  onClick={() => onSelect(item.key)}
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
                    <span className="truncate text-caption text-brand-muted">
                      {item.matched_task || item.prompt || item.worktree}
                    </span>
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
