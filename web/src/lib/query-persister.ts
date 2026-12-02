// The TanStack query cache on disk, one record per query (docs/web-pwa.md
// "Offline data"). Records: `q:<queryHash>` → that query, `meta` → the cache
// version, write time and paused mutations. A flush writes only the queries
// whose data changed since the last one and deletes the ones the cache let
// go, so a streaming conversation rewrites itself, not every session; a
// record that cannot be read is dropped alone, not the whole cache.
// Replaces the single `wezdeck-query-cache` blob (before 2026-12-03), which
// the first restore migrates. Every restore, failed write, large write and
// removal reports as `query-cache` (docs/web-observability.md "Offline
// cache"). The store is injected (IndexedDB in the app, a Map in tests).
import type {
  PersistedClient,
  Persister,
} from '@tanstack/react-query-persist-client'

import { trace } from './client-trace'

type Query = PersistedClient['clientState']['queries'][number]
type Mutation = PersistedClient['clientState']['mutations'][number]
type Meta = { version: string; timestamp: number; mutations?: Array<Mutation> }

export type QueryStore = {
  entries: () => Promise<Array<[IDBValidKey, unknown]>>
  setMany: (rows: Array<[IDBValidKey, unknown]>) => Promise<void>
  delMany: (keys: Array<IDBValidKey>) => Promise<void>
}

export const META_KEY = 'meta'
export const LEGACY_KEY = 'wezdeck-query-cache'
const PREFIX = 'q:'
/** one flush writing more than this is worth a look */
const LARGE_WRITE = 1_000_000

export const queryRecordKey = (query: Pick<Query, 'queryHash'>) =>
  PREFIX + query.queryHash
const stampOf = (query: Query) =>
  `${query.state.dataUpdatedAt}:${query.state.status}`
const errorName = (error: unknown) =>
  error instanceof Error ? error.name : 'unknown'

export function createQueryPersister({
  store,
  version,
  maxAge,
  prepare,
  throttleMs = 1000,
  now = Date.now,
}: {
  store: QueryStore
  version: string
  maxAge: number
  /** what a query looks like on disk (trimmed conversation, no error) */
  prepare: (query: Query) => Query
  throttleMs?: number
  now?: () => number
}): Persister & { flush: () => Promise<void> } {
  /** record key → stamp of what is on disk */
  const written = new Map<string, string>()
  let pending: PersistedClient | undefined
  let timer: ReturnType<typeof setTimeout> | undefined
  let running: Promise<void> | undefined

  async function write(client: PersistedClient) {
    const rows: Array<[string, string]> = []
    const stamps: Array<[string, string]> = []
    const keep = new Set<string>()
    let bytes = 0
    for (const query of client.clientState.queries) {
      const key = queryRecordKey(query)
      keep.add(key)
      const stamp = stampOf(query)
      if (written.get(key) === stamp) continue
      const raw = JSON.stringify(prepare(query))
      bytes += raw.length
      rows.push([key, raw])
      stamps.push([key, stamp])
    }
    const gone = [...written.keys()].filter((key) => !keep.has(key))
    if (!rows.length && !gone.length) return
    const meta: Meta = {
      version,
      timestamp: client.timestamp,
      mutations: client.clientState.mutations,
    }
    rows.push([META_KEY, JSON.stringify(meta)])
    try {
      await store.setMany(rows)
      if (gone.length) await store.delMany(gone)
    } catch (error) {
      trace('query-cache', {
        action: 'write',
        outcome: 'failed',
        reason: errorName(error),
        count: stamps.length,
        length: bytes,
      })
      return
    }
    for (const [key, stamp] of stamps) written.set(key, stamp)
    for (const key of gone) written.delete(key)
    if (bytes > LARGE_WRITE)
      trace('query-cache', {
        action: 'write',
        outcome: 'large',
        count: stamps.length,
        length: bytes,
      })
  }

  /** write what is pending now (after the throttle, or on page hide) */
  async function flush() {
    if (timer) clearTimeout(timer)
    timer = undefined
    if (running) await running
    const client = pending
    pending = undefined
    if (!client) return
    running = write(client).finally(() => {
      running = undefined
    })
    await running
  }

  async function restoreClient(): Promise<PersistedClient | undefined> {
    const started = now()
    let rows: Array<[IDBValidKey, unknown]>
    try {
      rows = await store.entries()
    } catch (error) {
      trace('query-cache', {
        action: 'restore',
        outcome: 'failed',
        reason: errorName(error),
      })
      return undefined
    }
    let bytes = 0
    const parse = <T>(raw: unknown): T | undefined => {
      if (typeof raw !== 'string') return undefined
      bytes += raw.length
      try {
        return JSON.parse(raw) as T
      } catch {
        return undefined
      }
    }
    const records = new Map(rows.map(([key, raw]) => [String(key), raw]))
    const meta = parse<Meta>(records.get(META_KEY))
    const drop: Array<string> = []
    const queries: Array<Query> = []
    let unreadable = 0
    let expired = 0
    const fresh = (query: Query) => {
      if (now() - query.state.dataUpdatedAt <= maxAge) return true
      expired += 1
      return false
    }
    let outcome: string
    if (meta?.version === version) {
      outcome = 'restored'
      for (const [key, raw] of records) {
        if (!key.startsWith(PREFIX)) continue
        const query = parse<Query>(raw)
        if (!query?.queryHash || typeof query.state !== 'object') {
          unreadable += 1
          drop.push(key)
        } else if (!fresh(query)) drop.push(key)
        else {
          queries.push(query)
          written.set(key, stampOf(query))
        }
      }
    } else if (meta) {
      // written by a build that reads the cache differently
      outcome = 'version'
      drop.push(...records.keys())
    } else {
      // the single blob of before 2026-12-03: same shapes, older version tag
      const legacy = parse<PersistedClient>(records.get(LEGACY_KEY))
      const old = legacy?.clientState.queries
      outcome = old ? 'migrated' : records.size ? 'unreadable' : 'empty'
      if (old) queries.push(...old.filter(fresh))
      drop.push(...records.keys())
    }
    if (outcome === 'migrated' && queries.length) {
      // on disk at once in the new layout: nothing is lost if the page
      // closes before the cache next changes
      pending = {
        timestamp: now(),
        buster: version,
        clientState: { queries, mutations: [] },
      }
    }
    try {
      // write the migrated queries before the old records go
      if (pending) await flush()
      const stale = drop.filter((key) => !written.has(key))
      if (stale.length) await store.delMany(stale)
    } catch {
      // a later restore drops them again
    }
    trace('query-cache', {
      action: 'restore',
      outcome,
      count: queries.length,
      skipped: unreadable,
      total: expired,
      length: bytes,
      ms: Math.round(now() - started),
    })
    if (!queries.length) return undefined
    return {
      timestamp: now(),
      buster: version,
      clientState: { queries, mutations: meta?.mutations ?? [] },
    }
  }

  return {
    persistClient: (client) => {
      pending = client
      timer ??= setTimeout(() => void flush(), throttleMs)
      return Promise.resolve()
    },
    restoreClient,
    removeClient: async () => {
      // TanStack drops a cache it could not hydrate
      trace('query-cache', { action: 'remove' })
      written.clear()
      pending = undefined
      try {
        const rows = await store.entries()
        await store.delMany(rows.map(([key]) => key))
      } catch {
        // nothing more to do
      }
    },
    flush,
  }
}
