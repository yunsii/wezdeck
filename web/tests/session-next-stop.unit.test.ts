import { describe, expect, it } from 'vitest'

import { nextStopOf } from '#/features/session-next-stop'

// the inbox as listed: a, b, c held; b already handled (not a stop)
const walk = { order: ['a', 'b', 'c'], stops: ['a', 'c'] }

describe('下一个 above the composer', () => {
  it('shows the next stop once the open session is handled', () => {
    expect(nextStopOf(walk, 'b', 'c')).toEqual({ id: 'c', index: 3, total: 3 })
  })

  it('hides while the open session still needs you', () => {
    expect(nextStopOf(walk, 'a', 'c')).toBeUndefined()
  })

  it('hides for a session never in the inbox, or with nothing left', () => {
    expect(nextStopOf(walk, 'z', 'a')).toBeUndefined()
    expect(
      nextStopOf({ order: ['b'], stops: [] }, 'b', undefined),
    ).toBeUndefined()
    expect(nextStopOf({ order: ['b'], stops: [] }, 'b', 'b')).toBeUndefined()
  })
})
