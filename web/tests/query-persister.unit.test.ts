import { QueryClient, dehydrate } from '@tanstack/react-query'
import type { PersistedClient } from '@tanstack/react-query-persist-client'
import { describe, expect, it } from 'vitest'

import {
  LEGACY_KEY,
  META_KEY,
  createQueryPersister,
  queryRecordKey,
} from '#/lib/query-persister'
import type { QueryStore } from '#/lib/query-persister'

const DAY = 24 * 3600 * 1000

/** a Map behind the store interface; `fail` makes the next write throw */
function memoryStore() {
  const map = new Map<string, unknown>()
  const writes: Array<Array<string>> = []
  let fail = false
  const store: QueryStore = {
    entries: () => Promise.resolve([...map.entries()]),
    setMany: (rows) => {
      if (fail) {
        fail = false
        return Promise.reject(new DOMException('full', 'QuotaExceededError'))
      }
      writes.push(rows.map(([key]) => String(key)))
      for (const [key, value] of rows) map.set(String(key), value)
      return Promise.resolve()
    },
    delMany: (keys) => {
      for (const key of keys) map.delete(String(key))
      return Promise.resolve()
    },
  }
  return { map, writes, store, failNext: () => (fail = true) }
}

const persisted = (client: QueryClient): PersistedClient => ({
  timestamp: Date.now(),
  buster: 'v1',
  clientState: dehydrate(client),
})

const make = (store: QueryStore, version = 'v1') =>
  createQueryPersister({
    store,
    version,
    maxAge: 7 * DAY,
    prepare: (query) => query,
    throttleMs: 60_000,
  })

const sessionKey = (id: string) => ['remote', 'session', id]
const hashOf = (id: string) => JSON.stringify(sessionKey(id))

describe('query persister (one record per query)', () => {
  it('writes only the queries that changed, and forgets the ones let go', async () => {
    const mem = memoryStore()
    const persister = make(mem.store)
    const client = new QueryClient()
    client.setQueryData(sessionKey('a'), { messages: ['a1'] })
    client.setQueryData(sessionKey('b'), { messages: ['b1'] })
    await persister.persistClient(persisted(client))
    await persister.flush()
    expect(mem.writes.at(-1)).toEqual([
      queryRecordKey({ queryHash: hashOf('a') }),
      queryRecordKey({ queryHash: hashOf('b') }),
      META_KEY,
    ])
    // a streams a message: only a (and meta) is written again
    await new Promise((resolve) => setTimeout(resolve, 2))
    client.setQueryData(sessionKey('a'), { messages: ['a1', 'a2'] })
    await persister.persistClient(persisted(client))
    await persister.flush()
    expect(mem.writes.at(-1)).toEqual([
      queryRecordKey({ queryHash: hashOf('a') }),
      META_KEY,
    ])
    // b leaves the cache: its record goes too
    client.removeQueries({ queryKey: sessionKey('b') })
    await persister.persistClient(persisted(client))
    await persister.flush()
    expect(mem.map.has(queryRecordKey({ queryHash: hashOf('b') }))).toBe(false)

    const restored = await make(mem.store).restoreClient()
    expect(restored?.clientState.queries.map((q) => q.queryHash)).toEqual([
      hashOf('a'),
    ])
    expect(restored?.clientState.queries[0].state.data).toEqual({
      messages: ['a1', 'a2'],
    })
  })

  it('skips a query whose data did not change (a poll with nothing new)', async () => {
    const mem = memoryStore()
    const persister = make(mem.store)
    const client = new QueryClient()
    client.setQueryData(sessionKey('a'), { messages: ['a1'] })
    await persister.persistClient(persisted(client))
    await persister.flush()
    const before = mem.writes.length
    // the poll sets equal data: a new update time, nothing to write
    await new Promise((resolve) => setTimeout(resolve, 2))
    client.setQueryData(sessionKey('a'), { messages: ['a1'] })
    await persister.persistClient(persisted(client))
    await persister.flush()
    expect(mem.writes.length).toBe(before)
    // a restored record is known too: no rewrite after reopening
    const reopened = make(mem.store)
    const restored = await reopened.restoreClient()
    await reopened.persistClient(restored!)
    await reopened.flush()
    expect(mem.writes.length).toBe(before)
  })

  it('drops an unreadable or expired record alone, keeping the rest', async () => {
    const mem = memoryStore()
    const persister = make(mem.store)
    const client = new QueryClient()
    client.setQueryData(sessionKey('good'), { messages: ['ok'] })
    client.setQueryData(
      sessionKey('old'),
      { messages: ['old'] },
      {
        updatedAt: Date.now() - 8 * DAY,
      },
    )
    await persister.persistClient(persisted(client))
    await persister.flush()
    mem.map.set('q:["remote","session","broken"]', '{not json')

    const restored = await make(mem.store).restoreClient()
    expect(restored?.clientState.queries.map((q) => q.queryHash)).toEqual([
      hashOf('good'),
    ])
    expect([...mem.map.keys()].sort()).toEqual(
      [META_KEY, queryRecordKey({ queryHash: hashOf('good') })].sort(),
    )
  })

  it('drops a cache written under another version', async () => {
    const mem = memoryStore()
    const persister = make(mem.store, 'v1')
    const client = new QueryClient()
    client.setQueryData(sessionKey('a'), { messages: ['a1'] })
    await persister.persistClient(persisted(client))
    await persister.flush()

    expect(await make(mem.store, 'v2').restoreClient()).toBeUndefined()
    expect(mem.map.size).toBe(0)
  })

  it('migrates the single blob of before 2026-12-03 into records', async () => {
    const mem = memoryStore()
    const client = new QueryClient()
    client.setQueryData(sessionKey('a'), { messages: ['a1'] })
    client.setQueryData(['remote', 'sessions'], { sessions: [{ id: 'a' }] })
    mem.map.set(
      LEGACY_KEY,
      JSON.stringify({ ...persisted(client), buster: 'contract-hash' }),
    )

    const restored = await make(mem.store).restoreClient()
    expect(restored?.clientState.queries).toHaveLength(2)
    expect(mem.map.has(LEGACY_KEY)).toBe(false)
    expect(mem.map.has(queryRecordKey({ queryHash: hashOf('a') }))).toBe(true)
    // and a later load reads the new layout
    const again = await make(mem.store).restoreClient()
    expect(again?.clientState.queries).toHaveLength(2)
  })

  it('retries a failed write on the next flush', async () => {
    const mem = memoryStore()
    const persister = make(mem.store)
    const client = new QueryClient()
    client.setQueryData(sessionKey('a'), { messages: ['a1'] })
    mem.failNext()
    await persister.persistClient(persisted(client))
    await persister.flush()
    expect(mem.map.size).toBe(0)
    // nothing changed since, but a is still unwritten: the next save writes it
    await persister.persistClient(persisted(client))
    await persister.flush()
    expect(mem.map.has(queryRecordKey({ queryHash: hashOf('a') }))).toBe(true)
  })
})
