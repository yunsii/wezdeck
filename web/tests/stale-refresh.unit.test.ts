// covers: web/src/lib/use-stale-refresh.ts
// docs/web-ux.md §7: the refresh line shows only while a cached answer
// older than 30 s is being refreshed — never over a fresh 5 s poll.
import type { Query } from '@tanstack/react-query'
import { describe, expect, it } from 'vitest'

import { STALE_SHOWN_MS, refreshingStale } from '#/lib/use-stale-refresh'

const query = (state: Partial<Query['state']>) =>
  ({
    state: {
      fetchStatus: 'idle',
      data: undefined,
      dataUpdatedAt: 0,
      ...state,
    },
  }) as Query

const now = 1_000_000

describe('refreshingStale', () => {
  it('shows over a cached answer older than the threshold', () => {
    expect(
      refreshingStale(
        query({
          fetchStatus: 'fetching',
          data: { ok: true },
          dataUpdatedAt: now - STALE_SHOWN_MS - 1,
        }),
        now,
      ),
    ).toBe(true)
  })

  it('stays hidden over a fresh poll', () => {
    expect(
      refreshingStale(
        query({
          fetchStatus: 'fetching',
          data: { ok: true },
          dataUpdatedAt: now - 5_000,
        }),
        now,
      ),
    ).toBe(false)
  })

  it('stays hidden on a first load (skeleton, §8) and when idle', () => {
    expect(refreshingStale(query({ fetchStatus: 'fetching' }), now)).toBe(false)
    expect(
      refreshingStale(
        query({ data: { ok: true }, dataUpdatedAt: now - 60_000 }),
        now,
      ),
    ).toBe(false)
  })
})
