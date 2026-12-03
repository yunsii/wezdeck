import { useQuery, useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { useCallback, useEffect, useMemo, useRef, useState } from 'react'
import {
  applySessionDetailOverlay,
  reconcileSessionDetail,
  useSessionOptimistic,
} from '#/lib/optimistic-state'
import { trace } from '#/lib/client-trace'
import { hostRead } from '#/lib/runtime-client'
import { mergeReply, pollArgs } from '#/lib/session-cache'
import { onSessionChanged } from '#/lib/session-push'
import { traceSessionSync } from '#/lib/session-sync-trace'
import type { Detail } from './console-sessions'
import type { SessionsReply } from './session-delete-state'

export const detailKey = (id: string) => ['remote', 'session', id] as const

/** One incremental read, merged with the latest cache after the request. */
export async function readDetail(client: QueryClient, id: string) {
  const key = detailKey(id)
  const outboxReadStartedAt = Date.now()
  let reply = (await hostRead(
    'session',
    pollArgs(id, client.getQueryData<Detail>(key)),
  )) as Detail
  let have = client.getQueryData<Detail>(key)
  // A session URL outlives its chats (/new, /clear, restart): the cursor of
  // the previous chat means nothing in the next one, so read it whole.
  if (have?.chat_id && reply.chat_id && have.chat_id !== reply.chat_id) {
    reply = (await hostRead('session', pollArgs(id, undefined))) as Detail
    have = undefined
  }
  traceSessionSync(have, reply, id)
  const merged = mergeReply(have, { ...reply, outboxReadStartedAt })
  traceHistoryReset(id, have, reply, merged)
  return merged
}

/**
 * A poll that dropped history the page already had (the pages loaded by
 * scrolling up): content above the reader vanishes and the browser clamps
 * the scroll, which reads as a jump to the bottom (2026-12-01). A new chat
 * starts over on purpose and is not traced (have is undefined then).
 */
export function traceHistoryReset(
  id: string,
  have: Detail | undefined,
  reply: Detail,
  merged: Detail,
) {
  const before = have?.messages?.length ?? 0
  if (!have || !before || (merged.start ?? 0) <= (have.start ?? 0)) return
  trace('chat-history-reset', {
    id,
    span: (reply as { span?: string }).span ?? null,
    before: [have.start ?? 0, before],
    after: [merged.start ?? 0, merged.messages?.length ?? 0],
    total: reply.total ?? null,
    rev: [have.messages_rev ?? 0, reply.messages_rev ?? 0],
  })
}

/** pushes counted between traces: one summary row a while, not one a push */
const PUSH_TRACE_MS = 30_000

/**
 * Read the session at once when the host says it changed (session-push.ts)
 * instead of on the next poll. One read at a time: a push during a read
 * reads once more after it, so a change landing mid-read is not lost.
 * Traced as `session-push` (pushes, reads) at most every 30 s while pushes
 * arrive, so a dead push path shows as the absence of these rows.
 */
function usePushedReads(id: string, refetch: () => Promise<unknown>) {
  const refetchRef = useRef(refetch)
  refetchRef.current = refetch
  useEffect(() => {
    let running = false
    let again = false
    let pushes = 0
    let reads = 0
    let since = performance.now()
    const read = () => {
      if (running) {
        again = true
        return
      }
      running = true
      reads++
      void refetchRef.current().finally(() => {
        running = false
        if (!again) return
        again = false
        read()
      })
    }
    const off = onSessionChanged((changed) => {
      if (changed && changed !== id) return
      pushes++
      read()
      if (performance.now() - since < PUSH_TRACE_MS) return
      trace('session-push', { id, pushes, reads })
      pushes = 0
      reads = 0
      since = performance.now()
    })
    return () => {
      off()
      if (pushes) trace('session-push', { id, pushes, reads })
    }
  }, [id])
}

export function useSessionDetail(
  id: string,
  busyOf: (data: Detail) => boolean,
) {
  const client = useQueryClient()
  const key = detailKey(id)
  const overlay = useSessionOptimistic(id)
  const overlayRef = useRef(overlay)
  overlayRef.current = overlay
  const detail = useQuery({
    queryKey: key,
    enabled: typeof window !== 'undefined',
    refetchInterval: (query) => {
      const activeOverlay = overlayRef.current
      if (activeOverlay && !activeOverlay.settledOn?.detail) return 1_000
      return query.state.data && busyOf(query.state.data) ? 1_000 : 2_500
    },
    queryFn: () => readDetail(client, id),
  })
  usePushedReads(id, detail.refetch)
  useEffect(() => {
    if (!detail.data || !overlay) return
    const listRow = client
      .getQueryData<SessionsReply>(['remote', 'sessions'])
      ?.sessions.find((row) => row.id === id)
    reconcileSessionDetail(id, detail.data, Date.now(), { listRow })
  }, [client, id, detail.data, overlay])
  const data = useMemo(
    () => applySessionDetailOverlay(detail.data, overlay),
    [detail.data, overlay],
  )
  const pagingRef = useRef(false)
  const [pagingIn, setPagingIn] = useState(false)
  const loadEarlier = useCallback(
    async (count: number, onBeforeMerge?: () => void) => {
      const have = client.getQueryData<Detail>(key)
      if (!have || pagingRef.current) return false
      pagingRef.current = true
      setPagingIn(true)
      try {
        const reply = (await hostRead('session', {
          id,
          before: have.start ?? 0,
          messages_rev: have.messages_rev ?? 0,
          limit: count,
        })) as Detail
        onBeforeMerge?.()
        client.setQueryData<Detail>(key, (now) => mergeReply(now, reply))
        return true
      } finally {
        pagingRef.current = false
        setPagingIn(false)
      }
    },
    [client, id, key],
  )
  return { detail, data, rawData: detail.data, pagingIn, loadEarlier }
}
