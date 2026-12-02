import { useQuery } from '@tanstack/react-query'
import type { UseQueryResult } from '@tanstack/react-query'
import { createContext, useContext, useEffect } from 'react'

import {
  getRuntimeSnapshot,
  getWslBridgeStatus,
  getBrowserSlot,
  probePosix,
  probeRuntime,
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
  const probe = useQuery({
    queryKey: ['runtime', 'probe'],
    queryFn: probeRuntime,
    enabled: typeof window !== 'undefined',
    refetchInterval: 5_000,
  })
  // the POSIX entry serves sessions, tickets, host and diagnostics on its
  // own: with the Windows Runtime stopped this is still the host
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

  // the POSIX entry counts open pages itself; an older one leaves it to the Runtime
  const eventsBase = posix.data?.health.capabilities.includes('events')
    ? posix.data.baseUrl
    : probe.data?.baseUrl
  useEffect(() => {
    const baseUrl = eventsBase
    if (!baseUrl || typeof window === 'undefined') return
    // presence only: the Runtime counts open sockets per origin (本机来源
    // 正在打开). Its only message is an unconditional 2 s tick, so refetching
    // on it overrode every refetchInterval below (≈4× the reads on both
    // entries); each query keeps its own interval
    const socket = new WebSocket(runtimeEventsUrl(baseUrl))
    return () => socket.close()
  }, [eventsBase])

  const refreshAll = () =>
    Promise.all([
      snapshot.refetch(),
      probe.refetch(),
      posix.refetch(),
      wsl.refetch(),
      browser.refetch(),
    ]).then(() => undefined)
  const data = snapshot.data
  // a failed read keeps the last sample: past a couple of missed polls a
  // Runtime that went away reads as 离线, not as the old 就绪 (one slow
  // read alone must not flash it — queries do not retry)
  const connected =
    Boolean(data?.health.ready) &&
    !(snapshot.isError && Date.now() - snapshot.dataUpdatedAt > 12_000)
  useRuntimeRestartNotice(data?.health.instance_id, snapshot.dataUpdatedAt)

  return {
    data,
    snapshot,
    probe,
    wsl,
    browser,
    /** the Windows Runtime answers (snapshot, /events, Windows-only actions) */
    connected,
    /** a loopback entry answers — the Windows Runtime or the POSIX one */
    localReachable: connected || Boolean(posix.data),
    eventReady: Boolean(probe.data),
    // Only true before the initial Runtime check has ever settled: a failed
    // remote poll retries every 5 s and must never flip useConsoleMode() back
    // to 'checking' (which flashed pages keyed by mode, 2026-11-27).
    loading:
      (snapshot.isPending &&
        snapshot.failureCount === 0 &&
        !snapshot.isFetched) ||
      (probe.isPending && probe.failureCount === 0 && !probe.isFetched) ||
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
