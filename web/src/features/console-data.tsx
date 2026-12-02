import { useQuery } from '@tanstack/react-query'
import type { UseQueryResult } from '@tanstack/react-query'
import { createContext, useContext, useEffect } from 'react'

import {
  getRuntimeSnapshot,
  getWslBridgeStatus,
  getBrowserSlot,
  probePosix,
  dispatchLocalNudge,
  runtimeEventsUrl,
} from '#/lib/runtime-client'
import { useRuntimeRestartNotice } from './runtime-restart'

type RuntimeData = ReturnType<typeof useRuntimeDataQuery>

const emptyQuery = {
  data: undefined,
  error: null,
  isPending: false,
  isError: false,
  refetch: () => Promise.resolve({} as never),
} as const

/** Older provider values omit queries added after the page was written. */
export function runtimeQuery<T>(
  query: UseQueryResult<T> | undefined,
): UseQueryResult<T> {
  return (query ?? emptyQuery) as UseQueryResult<T>
}

const RuntimeDataContext = createContext<RuntimeData | null>(null)

function useRuntimeDataQuery() {
  const snapshot = useQuery({
    queryKey: ['runtime', 'snapshot'],
    queryFn: getRuntimeSnapshot,
    enabled: typeof window !== 'undefined',
    refetchInterval: 5_000,
  })
  // the page's one loopback entry (wezdeck-host local): sessions, tickets,
  // diagnostics, and the Windows capabilities through its desktop adapter
  const posix = useQuery({
    queryKey: ['runtime', 'posix'],
    queryFn: probePosix,
    enabled: typeof window !== 'undefined',
    refetchInterval: 5_000,
  })
  const wsl = useQuery({
    queryKey: ['runtime', 'wsl'],
    queryFn: getWslBridgeStatus,
    enabled: typeof window !== 'undefined',
    refetchInterval: 15_000,
    throwOnError: false,
  })

  const browser = useQuery({
    queryKey: ['runtime', 'browser'],
    queryFn: getBrowserSlot,
    enabled: typeof window !== 'undefined',
    refetchInterval: 15_000,
    throwOnError: false,
  })

  // the entry counts open pages (本机来源 正在打开)
  const eventsBase = posix.data?.health.capabilities.includes('events')
    ? posix.data.baseUrl
    : undefined
  useEffect(() => {
    const baseUrl = eventsBase
    if (!baseUrl || typeof window === 'undefined') return
    // presence, plus nudges (dispatchLocalNudge); never data: each query
    // keeps its own refetchInterval (refetching on a socket tick once
    // multiplied the reads)
    const socket = new WebSocket(runtimeEventsUrl(baseUrl))
    socket.onmessage = (event) => dispatchLocalNudge(event.data)
    return () => socket.close()
  }, [eventsBase])

  const refreshAll = () =>
    Promise.all([
      snapshot.refetch(),
      posix.refetch(),
      wsl.refetch(),
      browser.refetch(),
    ]).then(() => undefined)
  const data = snapshot.data
  // a failed read keeps the last sample: past a couple of missed polls an
  // entry that went away reads as 离线, not as the old 就绪 (one slow read
  // alone must not flash it — queries do not retry)
  const connected =
    Boolean(data?.health.ready) &&
    !(snapshot.isError && Date.now() - snapshot.dataUpdatedAt > 12_000)
  useRuntimeRestartNotice(data?.health.instance_id, snapshot.dataUpdatedAt)

  return {
    data,
    snapshot,
    wsl,
    browser,
    /** the page's loopback entry answers and is ready */
    connected,
    /** the loopback entry answers at all */
    localReachable: connected || Boolean(posix.data),
    /** the Windows capabilities (input method, focus, VS Code) answer */
    desktopReady: Boolean(connected && data?.health.desktop?.ready),
    endpoint: data?.baseUrl ?? posix.data?.baseUrl,
    eventReady: Boolean(eventsBase),
    // Only true before the initial Runtime check has ever settled: a failed
    // remote poll retries every 5 s and must never flip useConsoleMode() back
    // to 'checking' (which flashed pages keyed by mode, 2026-11-27).
    loading:
      (snapshot.isPending &&
        snapshot.failureCount === 0 &&
        !snapshot.isFetched) ||
      (posix.isPending && posix.failureCount === 0 && !posix.isFetched),
    error: snapshot.error instanceof Error ? snapshot.error.message : undefined,
    refreshAll,
  }
}

export function RuntimeDataProvider({
  children,
}: {
  children: React.ReactNode
}) {
  const value = useRuntimeDataQuery()
  return (
    <RuntimeDataContext.Provider value={value}>
      {children}
    </RuntimeDataContext.Provider>
  )
}

export function useRuntimeData() {
  const value = useContext(RuntimeDataContext)
  if (!value) {
    throw new Error('useRuntimeData must be used inside RuntimeDataProvider')
  }
  return value
}
