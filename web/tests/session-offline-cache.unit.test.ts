import { QueryClient, dehydrate, hydrate } from '@tanstack/react-query'
import { expect, it } from 'vitest'

import {
  prepareQueryCacheForDisk,
  shouldPersist,
} from '../src/lib/query-provider'

it('reopens with the full list and cached conversation after failed polls', async () => {
  const client = new QueryClient({
    defaultOptions: { queries: { retry: false } },
  })
  const list = ['remote', 'sessions']
  const detail = ['remote', 'session', 'first']
  const neverLoaded = ['remote', 'session', 'second']
  const rows = { sessions: [{ id: 'first' }, { id: 'second' }] }
  const history = { messages: [{ text: 'saved message' }] }
  client.setQueryData(list, rows)
  client.setQueryData(detail, history)

  for (const queryKey of [list, detail, neverLoaded]) {
    await expect(
      client.fetchQuery({
        queryKey,
        queryFn: () => Promise.reject(new Error('host offline')),
      }),
    ).rejects.toThrow('host offline')
  }

  const saved = prepareQueryCacheForDisk({
    buster: 'test',
    timestamp: Date.now(),
    clientState: dehydrate(client, { shouldDehydrateQuery: shouldPersist }),
  })
  const reopened = new QueryClient()
  hydrate(reopened, JSON.parse(JSON.stringify(saved)).clientState)
  expect(reopened.getQueryData(list)).toEqual(rows)
  expect(reopened.getQueryData(detail)).toEqual(history)
  expect(reopened.getQueryState(list)).toMatchObject({
    status: 'success',
    error: null,
  })
  expect(reopened.getQueryState(neverLoaded)).toBeUndefined()
})

it('never persists contact suggestions or their search query', () => {
  const client = new QueryClient()
  client.setQueryData(['remote', 'contact-suggest', 'alice'], {
    items: [{ name: 'Alice', email: 'alice@example.com' }],
  })
  const saved = dehydrate(client, { shouldDehydrateQuery: shouldPersist })
  expect(saved.queries).toEqual([])
})
