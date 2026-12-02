// Query cache persisted to IndexedDB (forge's pattern, docs/web-pwa.md): the
// installed app opens with the last tickets and refreshes in the background;
// when the host is offline the page shows them "as of" their fetch time.
// No IndexedDB (some private modes / in-app views) → no persistence, the app
// still works. Dropped only when CACHE_VERSION (lib/cache-version) changes.
import { QueryClient } from '@tanstack/react-query'
import type { Query } from '@tanstack/react-query'
import { createAsyncStoragePersister } from '@tanstack/query-async-storage-persister'
import { PersistQueryClientProvider } from '@tanstack/react-query-persist-client'
import { createStore, del, get, set } from 'idb-keyval'
import { useEffect, useState } from 'react'
import type { PersistedClient } from '@tanstack/react-query-persist-client'

import { CACHE_VERSION } from './cache-version'
import { requestDurableStorage } from './durable-storage'
import { trimForDisk } from './session-cache'

export function prepareQueryCacheForDisk(
  client: PersistedClient,
): PersistedClient {
  return {
    ...client,
    clientState: {
      ...client.clientState,
      queries: client.clientState.queries.map((query) => {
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
      }),
    },
  }
}

const MAX_AGE = 7 * 24 * 3600 * 1000

function createPersister() {
  if (typeof indexedDB === 'undefined') return null
  try {
    const store = createStore('wezdeck', 'query-cache')
    return createAsyncStoragePersister({
      key: 'wezdeck-query-cache',
      throttleTime: 1000,
      // a session's conversation grows with every 加载更早: only its newest
      // DISK_KEEP messages go to disk (lib/session-cache)
      serialize: (client) => JSON.stringify(prepareQueryCacheForDisk(client)),
      storage: {
        getItem: (key) =>
          get<string>(key, store).then(
            (value) => value ?? null,
            () => null,
          ),
        setItem: (key, value: string) =>
          set(key, value, store).catch(() => undefined),
        removeItem: (key) => del(key, store).catch(() => undefined),
      },
    })
  } catch {
    return null
  }
}

/**
 * Kept offline: collab reads and the remote session list / conversations,
 * so a session opens with its last messages at once and only the new ones
 * arrive (and stream in) after the refresh.
 */
export const shouldPersist = (query: Query) =>
  !(
    query.queryKey[0] === 'remote' && query.queryKey[1] === 'contact-suggest'
  ) &&
  (query.state.status === 'success' ||
    (query.state.data !== undefined &&
      query.queryKey[0] === 'remote' &&
      ['sessions', 'session'].includes(String(query.queryKey[1])))) &&
  ((query.queryKey[0] === 'runtime' && query.queryKey[1] === 'collab') ||
    query.queryKey[0] === 'remote')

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
