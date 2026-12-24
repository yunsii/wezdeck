import { describe, expect, it } from 'vitest'

import { placeBetween } from '#/features/session-placement'
import { listGroups } from '#/features/session-view-groups'
import type { ChatRepoGroup } from '#/features/session-chats'
import type { SessionCard } from '#/features/session-card'

const order = [
  { key: 'a', sortAt: 300 },
  { key: 'b', sortAt: 200 },
  { key: 'c', sortAt: 100 },
]

describe('placeBetween', () => {
  it('lands between the two rows around the drop', () => {
    // c dropped between a and b
    expect(placeBetween(order, 'c', 1)).toBe(250)
    // a dropped between b and c
    expect(placeBetween(order, 'a', 1)).toBe(150)
  })

  it('goes just above the top row, or just below the bottom one', () => {
    expect(placeBetween(order, 'c', 0)).toBe(301)
    expect(placeBetween(order, 'a', 2)).toBe(99)
  })

  it('does nothing where the row already is, or past the ends', () => {
    expect(placeBetween(order, 'b', 1)).toBeUndefined()
    expect(placeBetween(order, 'a', -1)).toBeUndefined()
    expect(placeBetween(order, 'c', 9)).toBeUndefined()
    expect(placeBetween(order, 'zz', 0)).toBeUndefined()
  })
})

describe('listGroups with a hand placement', () => {
  const row = (id: string, over: Partial<SessionCard>) =>
    ({ id, status: 'done', ts: 0, ...over }) as SessionCard
  const painted = (rows: Array<SessionCard>): Array<ChatRepoGroup> => [
    {
      key: 'repo',
      label: 'repo',
      activity: 0,
      chats: rows.map((r) => ({
        key: r.id,
        worktrees: [r.id],
        title: r.id,
        purpose: '',
        editable: false,
        repoKey: 'repo',
        repoLabel: 'repo',
        sessions: [r],
        focus: r,
      })) as Array<ChatRepoGroup['chats'][number]>,
    },
  ]
  const live = (sortAt?: number, base?: number, at = 100) => ({
    in: true,
    event_at: at,
    sort_at: sortAt,
    sort_base: base,
  })
  const keys = (rows: Array<SessionCard>) =>
    listGroups(painted(rows))[0].chats.map((chat) => [chat.key, chat.placed])

  it('sorts a placed row at its place, marked', () => {
    expect(
      keys([
        row('a', { inbox: live(undefined, undefined, 300) }),
        row('b', { inbox: live(undefined, undefined, 200) }),
        row('c', { inbox: live(250, 100) }),
      ]),
    ).toEqual([
      ['a', false],
      ['c', true],
      ['b', false],
    ])
  })

  it('drops the place once the row has a newer event', () => {
    expect(
      keys([
        row('a', { inbox: live(undefined, undefined, 300) }),
        row('b', { inbox: live(undefined, undefined, 200) }),
        // placed against 100, its event is now at 150
        row('c', { inbox: live(250, 100, 150) }),
      ]),
    ).toEqual([
      ['a', false],
      ['b', false],
      ['c', false],
    ])
  })

  it('drops the place while a turn runs', () => {
    expect(
      keys([
        row('a', { inbox: live(undefined, undefined, 300) }),
        row('b', { inbox: live(undefined, undefined, 200) }),
        row('c', {
          status: 'running',
          order_at: 50,
          inbox: { ...live(250, 100), in: true, starred: true },
        }),
      ]),
    ).toEqual([
      ['a', false],
      ['b', false],
      ['c', false],
    ])
  })
})
