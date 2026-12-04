import { useLingui } from '@lingui/react/macro'
import { useQueryClient } from '@tanstack/react-query'
import type { QueryClient, QueryKey } from '@tanstack/react-query'
import { TriangleAlert } from 'lucide-react'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'

import { collabKey } from '#/lib/collab-query'
import { trace } from '#/lib/client-trace'
import { LIST_PARAMS } from '#/lib/ticket-sync'
import { detailKey } from './session-detail-read'

const SESSION_LIST_KEY = ['remote', 'sessions'] as const
const TICKET_KEYS: Array<QueryKey> = [
  collabKey('health'),
  collabKey('list', LIST_PARAMS),
]

export type SyncNotice = Notice
type Notice = {
  phase: 'failed'
  round: number
  previousAt: number
}

const isFailedEnvelope = (data: unknown) =>
  typeof data === 'object' && data !== null && 'ok' in data && data.ok === false

/** The shell keeps non-session reads warm; session views refresh their own query. */
export function foregroundSyncKeys(pathname: string): Array<QueryKey> {
  const keys: Array<QueryKey> = pathname.includes('/console/sessions')
    ? [...TICKET_KEYS]
    : [SESSION_LIST_KEY, ...TICKET_KEYS]
  const ticket = pathname.match(/\/console\/(?:collab|inbox)\/([^/]+)$/)?.[1]
  if (ticket) keys.push(collabKey('show', { id: decodeURIComponent(ticket) }))
  return keys
}

export function foregroundSyncState(
  client: QueryClient,
  key: QueryKey,
  wakeAt = 0,
) {
  const state = client.getQueryState(key)
  const lastAt = state?.dataUpdatedAt ?? 0
  const failed = state?.status === 'error' || isFailedEnvelope(state?.data)
  return {
    lastAt,
    failed,
    fresh: !failed && state?.status === 'success' && lastAt >= wakeAt,
  }
}

export function useForegroundCoreRefresh(pathname: string) {
  const client = useQueryClient()
  useEffect(() => {
    const keys = foregroundSyncKeys(pathname)
    const refresh = () => {
      if (document.visibilityState !== 'visible' || navigator.onLine === false)
        return
      for (const queryKey of keys)
        void client.refetchQueries({ queryKey, exact: true, type: 'active' })
    }
    document.addEventListener('visibilitychange', refresh)
    window.addEventListener('online', refresh)
    return () => {
      document.removeEventListener('visibilitychange', refresh)
      window.removeEventListener('online', refresh)
    }
  }, [client, pathname])
}

export function useForegroundSyncNotice(kind: 'list' | 'detail', id?: string) {
  const client = useQueryClient()
  const key = useMemo(
    () => (kind === 'list' ? SESSION_LIST_KEY : detailKey(id ?? '')),
    [kind, id],
  )
  const round = useRef(0)
  const [notice, setNotice] = useState<Notice | null>(null)
  const refresh = useCallback(() => {
    if (document.visibilityState !== 'visible') return
    const currentRound = ++round.current
    const at = Date.now()
    const previousAt = foregroundSyncState(client, key).lastAt
    if (navigator.onLine === false) {
      setNotice({ phase: 'failed', round: currentRound, previousAt })
      trace('foreground-sync', { scope: kind, outcome: 'offline' })
      return
    }
    // Optimistic reconcile: the warm cache (plus optimistic overlays) is
    // already the visible truth, so a successful background refetch stays
    // silent — only a failed sync earns a notice. Outcomes stay traced.
    const settle = () => {
      if (round.current !== currentRound) return
      const state = foregroundSyncState(client, key, at)
      trace('foreground-sync', {
        scope: kind,
        outcome: state.fresh ? 'synced' : 'failed',
        ms: Date.now() - at,
      })
      setNotice(
        state.fresh
          ? null
          : { phase: 'failed', round: currentRound, previousAt },
      )
    }
    void client
      .refetchQueries({ queryKey: key, exact: true, type: 'active' })
      .then(settle, settle)
  }, [client, key, kind])

  useEffect(() => {
    const onVisible = () => {
      if (document.visibilityState === 'visible') refresh()
      else {
        round.current++
        setNotice(null)
      }
    }
    document.addEventListener('visibilitychange', onVisible)
    window.addEventListener('online', refresh)
    return () => {
      document.removeEventListener('visibilitychange', onVisible)
      window.removeEventListener('online', refresh)
    }
  }, [refresh])

  useEffect(() => {
    if (!notice) return
    const timer = setTimeout(
      () =>
        setNotice((current) =>
          current?.round === notice.round ? null : current,
        ),
      3_000,
    )
    return () => clearTimeout(timer)
  }, [notice])

  return notice
}

/**
 * A failed foreground sync, said in the page's own title bar for 3 s — the
 * session's subtitle, the list's title — the way Telegram's title reads
 * "Connecting…" (docs/web-ux.md §11). It is the page's state, not a toast:
 * a floating pill under the header covered the conversation and looked like
 * no other notice (2026-12-04).
 */
export function ForegroundSyncStatus({
  kind,
  notice,
}: {
  kind: 'list' | 'detail'
  notice: Notice | null
}) {
  const { t } = useLingui()
  if (!notice) return null
  const time = notice.previousAt
    ? new Date(notice.previousAt).toLocaleTimeString([], {
        hour: '2-digit',
        minute: '2-digit',
      })
    : ''
  const text = time
    ? t`Unable to sync · last synced ${time}`
    : t`Unable to sync`
  return (
    <span
      data-testid={`foreground-sync-${kind}`}
      data-state={notice.phase}
      role="status"
      aria-live="polite"
      className="inline-flex min-w-0 items-center gap-1 text-status-waiting"
    >
      <TriangleAlert size={12} aria-hidden className="shrink-0" />
      <span className="min-w-0 truncate">{text}</span>
    </span>
  )
}
