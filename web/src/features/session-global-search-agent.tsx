// 让 agent 找 in the search sheet: the row under the box (always there, one
// height, so nothing below it moves) and the agent's answer.
import { useLingui } from '@lingui/react/macro'
import { ArrowLeft, Sparkles } from 'lucide-react'
import { useEffect, useState } from 'react'

import { ListSkeleton } from '#/components/deck/list-skeleton'
import { Button } from '#/components/ui/button'

import { useAskStatus } from './session-global-search-recents'
import { SearchRows } from './session-global-search-rows'
import type { SearchRecent } from './session-global-search-types'
import { askFor, askJobOf, markAskSeen } from './session-search-store'
import { useAgo } from './tickets-view'

const ROW =
  'flex h-9 min-w-0 flex-1 items-center gap-2 rounded-control px-2 text-left text-caption text-brand-text'

export function AskRow({
  query,
  recents,
  viewing,
  onAsk,
  onView,
  onLeave,
}: {
  query: string
  recents: Array<SearchRecent>
  viewing?: SearchRecent
  onAsk: () => void
  onView: (ask: SearchRecent) => void
  onLeave: () => void
}) {
  const { t } = useLingui()
  const status = useAskStatus()
  const asked = query.trim()
  const own = askFor(recents, asked)
  const standing = own ? status(own) : ''
  // another question still running, or answered and not looked at yet
  const other = asked
    ? recents.find(
        (r) =>
          r.kind === 'agent' &&
          r !== own &&
          (r.stage === 'running' || r.seen === false),
      )
    : undefined
  const spark = (
    <Sparkles size={15} aria-hidden className="shrink-0 text-brand-running" />
  )
  return (
    <div className="mt-2 flex h-9 items-center gap-1">
      {viewing ? (
        <Button
          variant="plain"
          size="none"
          type="button"
          onClick={onLeave}
          data-testid="session-search-keywords"
          className={`${ROW} hover:bg-brand-soft`}
        >
          <ArrowLeft
            size={15}
            aria-hidden
            className="shrink-0 text-brand-label"
          />
          <span className="truncate">{t`Keyword results`}</span>
        </Button>
      ) : asked ? (
        <Button
          variant="plain"
          size="none"
          type="button"
          onClick={onAsk}
          data-testid="session-search-ask"
          className={`${ROW} hover:bg-brand-soft`}
        >
          {spark}
          <span className="min-w-0 flex-1 truncate">
            {own
              ? t`The agent's answer · ${standing}`
              : t`Ask an agent to find “${asked}”`}
          </span>
          {other ? null : (
            <kbd className="shrink-0 text-meta text-brand-label">
              Ctrl+Enter
            </kbd>
          )}
        </Button>
      ) : (
        <p className={`${ROW} text-brand-muted`}>
          {spark}
          <span className="min-w-0 flex-1 truncate">
            {t`Say what you remember and let an agent find it`}
          </span>
          <kbd className="shrink-0 text-meta text-brand-label">Ctrl+Enter</kbd>
        </p>
      )}
      {other ? (
        <Button
          variant="plain"
          size="none"
          type="button"
          onClick={() => onView(other)}
          title={other.q}
          data-testid="session-search-other"
          className="flex h-9 max-w-[45%] shrink-0 items-center gap-1 rounded-control px-2 text-meta text-brand-label hover:bg-brand-soft"
        >
          <span className="truncate">{other.q}</span>
          <span className="shrink-0">· {status(other)}</span>
        </Button>
      ) : null}
    </div>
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

export function AskResults({
  ask,
  onSelect,
  onRetry,
}: {
  ask: SearchRecent
  onSelect: (key: string, rank: number) => void
  onRetry: () => void
}) {
  const { t } = useLingui()
  const ago = useAgo()
  const job = askJobOf(ask)
  const failed = ask.stage === 'failed'
  const running = ask.stage === 'running'
  // answered earlier, its rows not read on this page yet
  const loading = !failed && !running && !job
  const seconds = useElapsed(ask.at, running)
  const items = job?.items ?? []
  const found = items.length
  const when = ago(new Date(ask.answered ?? ask.at).toISOString())
  useEffect(() => markAskSeen(ask), [ask])
  return (
    <div
      data-testid="session-search-ask-results"
      data-stage={loading ? 'loading' : ask.stage}
    >
      <div className="flex h-9 items-center gap-2 px-4 text-meta text-brand-label">
        <Sparkles
          size={12}
          aria-hidden
          className="shrink-0 text-brand-running"
        />
        <span className="min-w-0 flex-1 truncate" role="status">
          {running
            ? t`The agent is looking · ${seconds}s`
            : failed
              ? t`The agent search failed`
              : loading
                ? t`Found by the agent · ${when}`
                : t`Found by the agent · ${found} · ${when}`}
        </span>
        {running || failed ? null : (
          <Button
            variant="plain"
            size="none"
            type="button"
            onClick={onRetry}
            data-testid="session-search-ask-again"
            className="shrink-0 rounded-control px-2 py-1 text-meta text-brand-label hover:bg-brand-soft"
          >
            {t`Search again`}
          </Button>
        )}
      </div>
      {running || loading ? (
        <>
          {running ? (
            <p className="px-4 pb-2 text-caption text-brand-muted">
              {t`You can close this or search for something else; you will be told when it is done.`}
            </p>
          ) : null}
          <ListSkeleton
            rows={3}
            lead="avatar"
            lines={2}
            rowClassName="min-h-16 px-4"
          />
        </>
      ) : failed ? (
        <div className="grid gap-3 px-4 py-6">
          <p role="alert" className="text-caption text-status-error">
            {ask.error}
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
        <SearchRows items={items} onSelect={onSelect} />
      )}
    </div>
  )
}
