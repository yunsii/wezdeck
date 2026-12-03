// docs/web-ux.md §7: while a page shows a cached answer and refreshes it
// behind, its bar runs a thin progress line (Telegram's 更新中…). Only an
// answer older than STALE_SHOWN_MS counts — a cold open from disk, a return
// after the host was unreachable — so a 5 s poll over fresh data never
// draws it.
import { useQueryClient } from '@tanstack/react-query'
import type { Query } from '@tanstack/react-query'
import { useCallback, useSyncExternalStore } from 'react'

export const STALE_SHOWN_MS = 30_000

/** is this query refreshing over an answer older than STALE_SHOWN_MS */
export function refreshingStale(query: Query, now: number): boolean {
  return (
    query.state.fetchStatus === 'fetching' &&
    query.state.data !== undefined &&
    now - query.state.dataUpdatedAt > STALE_SHOWN_MS
  )
}

/**
 * True while an active query under `prefix` (every active query when none)
 * refreshes stale data.
 */
export function useStaleRefresh(prefix?: ReadonlyArray<unknown>): boolean {
  const cache = useQueryClient().getQueryCache()
  const key = prefix ? JSON.stringify(prefix) : ''
  const get = useCallback(() => {
    const now = Date.now()
    return cache
      .findAll({
        queryKey: key ? (JSON.parse(key) as Array<unknown>) : undefined,
        type: 'active',
      })
      .some((query) => refreshingStale(query, now))
  }, [cache, key])
  return useSyncExternalStore(
    useCallback((notify) => cache.subscribe(notify), [cache]),
    get,
    () => false,
  )
}
