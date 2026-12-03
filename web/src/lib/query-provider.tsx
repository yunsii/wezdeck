// Query cache persisted to IndexedDB, one record per query (lib/query-persister;
// forge's pattern, docs/web-pwa.md): the
// installed app opens with the last tickets and refreshes in the background;
// when the host is offline the page shows them "as of" their fetch time.
// No IndexedDB (some private modes / in-app views) → no persistence, the app
// still works. Dropped only when CACHE_VERSION (lib/cache-version) changes.
import { QueryClient } from '@tanstack/react-query'
import type { Query } from '@tanstack/react-query'
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'
import { createStore, delMany, entries, setMany } from 'idb-keyval'
import { useEffect, useState } from 'react'
import type { PersistedClient } from '@tanstack/react-query-persist-client'

import { CACHE_VERSION } from './cache-version'
import { requestDurableStorage } from './durable-storage'
import { createQueryPersister } from './query-persister'
import { trimForDisk } from './session-cache'

type PersistedQuery = PersistedClient['clientState']['queries'][number]

/** a query as it goes to disk: its last data without a transport error, a
 * conversation trimmed to its newest DISK_BUDGET bytes of messages */
export function prepareQueryForDisk(query: PersistedQuery): PersistedQuery {
  const state = { ...query.state }
  if (state.status === 'error') {
    // Persist the last loaded data without replaying a transport error.
    state.status = 'success'
    state.error = null
    state.errorUpdatedAt = 0
    state.fetchFailureCount = 0
    state.fetchFailureReason = null
  }
  if (
    query.queryKey[0] === 'remote' &&
    query.queryKey[1] === 'session' &&
    state.data
  ) {
    state.data = trimForDisk(state.data as { messages?: Array<unknown> })
  }
  return { ...query, state }
}

export function prepareQueryCacheForDisk(
  client: PersistedClient,
): PersistedClient {
  return {
    ...client,
    clientState: {
      ...client.clientState,
      queries: client.clientState.queries.map(prepareQueryForDisk),
    },
  }
}

const MAX_AGE = 7 * 24 * 3600 * 1000

function createPersister() {
  if (typeof indexedDB === 'undefined') return null
  try {
    const db = createStore('wezdeck', 'query-cache')
    const persister = createQueryPersister({
      store: {
        entries: () => entries(db),
        setMany: (rows) => setMany(rows, db),
        delMany: (keys) => delMany(keys, db),
      },
      version: CACHE_VERSION,
      maxAge: MAX_AGE,
      prepare: prepareQueryForDisk,
    })
    // a phone may kill a hidden page: write what is pending as it hides
    document.addEventListener('visibilitychange', () => {
      if (document.visibilityState === 'hidden') void persister.flush()
    })
    return persister
  } catch {
    return null
  }
}

/**
 * The persisted tier (docs/web-ux.md §7): what a cold open shows at once and
 * refreshes behind. Collab reads and every `remote/*` read (the session list
 * and conversations, so a session opens with its last messages and only the
 * new ones stream in), plus the host snapshots, settings and reports that
 * used to start blank. Not listed = memory tier (live log polls such as
 * `runtime/diagnostics`, transient jobs of other roots).
 */
const PERSISTED_RUNTIME = new Set([
  'collab',
  'snapshot',
  'clients',
  'wsl',
  'browser',
  'posix',
])
const PERSISTED_ROOTS = new Set([
  'host.resources',
  'host.warp.status',
  'host.oppo.status',
  'habit-report',
  'habit-schedule',
  'scheduled-tasks',
  'push',
  'terminal-client',
])

export const persistedKey = (key: ReadonlyArray<unknown>) => {
  const [root, sub] = key
  if (root === 'remote') return sub !== 'contact-suggest'
  if (root === 'runtime') return PERSISTED_RUNTIME.has(String(sub))
  // the resources page, not the shell's alert strip (['host.resources']):
  // a copy from disk slid an old alert in on every cold open, then out
  // when the refetch landed (2026-12-04)
  if (root === 'host.resources') return sub === 'history'
  return PERSISTED_ROOTS.has(String(root))
}

export const shouldPersist = (query: Query) =>
  persistedKey(query.queryKey) &&
  (query.state.status === 'success' ||
    (query.state.data !== undefined &&
      query.queryKey[0] === 'remote' &&
      ['sessions', 'session'].includes(String(query.queryKey[1]))))

export function QueryProvider({ children }: { children: React.ReactNode }) {
  const [queryClient] = useState(
    () =>
      new QueryClient({
        defaultOptions: {
          queries: {
            staleTime: 2_000,
            gcTime: MAX_AGE,
            refetchOnWindowFocus: false,
            retry: false,
          },
        },
      }),
  )
  const [persister] = useState(createPersister)
  // keep the cache from being evicted (lib/durable-storage)
  useEffect(() => {
    if (persister) void requestDurableStorage()
  }, [persister])
  return (
    <PersistQueryClientProvider
      client={queryClient}
      persistOptions={
        persister
          ? {
              persister,
              maxAge: MAX_AGE,
              buster: CACHE_VERSION,
              dehydrateOptions: { shouldDehydrateQuery: shouldPersist },
            }
          : { persister: noopPersister, maxAge: 0 }
      }
    >
      {children}
    </PersistQueryClientProvider>
  )
}

const noopPersister = {
  persistClient: async () => undefined,
  restoreClient: async () => undefined,
  removeClient: async () => undefined,
}
