import { describe, expect, it } from 'vitest'

import {
  isReadItem,
  queueRows,
  queueStops,
  sectionOf,
  setInboxTags,
} from '#/features/session-views'
import { listGroups } from '#/features/session-view-groups'
import { patchInbox } from '#/features/session-inbox'
import type { ChatRepoGroup } from '#/features/session-chats'
import type { SessionCard } from '#/features/session-card'

type Row = Parameters<typeof sectionOf>[0]
const row = (id: string, over: Partial<Row>): Row => ({
  id,
  status: 'idle',
  ts: 0,
  ...over,
})
const IN = { in: true, unread: true }
const READ = { in: true }
const waiting = (id: string) =>
  row(id, { status: 'waiting', waiting_kind: 'permission', inbox: IN })
const done = (id: string, inbox = IN) => row(id, { status: 'done', inbox })
// read: the host reports a read finished turn as idle (session_inbox.go)
const read = (id: string) => row(id, { status: 'idle', inbox: READ })
const failed = (id: string) =>
  row(id, { status: 'done', turn_failed: true, inbox: IN })
const running = (id: string, inbox = { in: false }) =>
  row(id, { status: 'running', inbox })

describe('sectionOf', () => {
  it('sorts rows by the host inbox: 需要你 / 已完成 / 待跟进 / 进行中', () => {
    expect(sectionOf(waiting('a'))).toBe('problem')
    expect(sectionOf(failed('b'))).toBe('problem')
    expect(sectionOf(done('c'))).toBe('done')
    // read stays in, dimmed (the old seen-ack dropped it out of the inbox)
    expect(sectionOf(read('d'))).toBe('done')
    expect(isReadItem(read('d'))).toBe(true)
    expect(isReadItem(done('c'))).toBe(false)
    // handled (处理完) or snoozed: out
    expect(sectionOf(row('e', { inbox: { in: false } }))).toBeUndefined()
    expect(
      sectionOf(row('s', { inbox: { in: false, snooze_until: 9e12 } })),
    ).toBeUndefined()
    // a due snooze is back and unread
    const due = row('u', { inbox: { in: true, due: true } })
    expect(sectionOf(due)).toBe('done')
    expect(isReadItem(due)).toBe(false)
    // starred: 待跟进, whatever its state, unless it needs you
    expect(sectionOf(row('f', { inbox: { in: true, starred: true } }))).toBe(
      'follow',
    )
    expect(
      sectionOf({ ...waiting('g'), inbox: { in: true, starred: true } }),
    ).toBe('problem')
    expect(sectionOf(running('r'))).toBe('running')
    expect(sectionOf({ ...waiting('t'), ticket_id: 't' })).toBeUndefined()
  })

  it('falls back to live state when the host sends no inbox', () => {
    expect(sectionOf(row('a', { status: 'done' }))).toBe('done')
    expect(
      sectionOf(row('b', { status: 'waiting', waiting_kind: 'permission' })),
    ).toBe('problem')
    expect(sectionOf(row('c', {}))).toBeUndefined()
  })
})

describe('queueRows', () => {
  it('lists each section in the list order; read rows are no stops', () => {
    const rows = [
      done('d1'),
      waiting('w2'),
      running('r'),
      read('x'),
      failed('f'),
    ]
    const ids = (sections: Array<'problem' | 'done' | 'running'>) =>
      queueRows(rows, sections).map((item) => item.row.id)
    expect(ids(['problem', 'done'])).toEqual(['w2', 'f', 'd1', 'x'])
    expect(ids(['running'])).toEqual(['r'])
    expect(queueStops(rows, ['problem', 'done'])).toEqual(['w2', 'f', 'd1'])
  })
})

describe('listGroups', () => {
  const group = (rows: Array<Row>): Array<ChatRepoGroup> => [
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
        sessions: [r as SessionCard],
        focus: r as SessionCard,
      })) as Array<ChatRepoGroup['chats'][number]>,
    },
  ]
  const shown = (rows: Array<Row>) =>
    listGroups(group(rows)).map((section) => [
      section.key,
      section.chats.map((chat) => [chat.key, chat.section, chat.handled]),
    ])

  it('keeps a finished, read row in the list, dimmed, until handled', () => {
    expect(
      shown([
        row('a', { status: 'idle', inbox: { in: true, event_at: 20 } }),
        row('b', { status: 'done', inbox: { ...IN, event_at: 10 } }),
      ]),
    ).toEqual([
      [
        'active',
        [
          ['a', 'done', true],
          ['b', 'done', false],
        ],
      ],
    ])
    // 处理完: moves to 已处理
    expect(shown([row('a', { inbox: { in: false } })])).toEqual([
      ['handled', [['a', undefined, false]]],
    ])
  })

  it('a group member marked 处理完 leaves the group for 已处理', () => {
    const member = (id: string, over: Partial<Row>) =>
      ({ ...row(id, over), cwd: `/${id}`, repo: id }) as SessionCard
    const pending = { key: 'p', title: 'p', repo_label: 'c', agent: '' }
    const sessions = [
      member('a', { inbox: { in: false, handled_at: 30 } }),
      member('b', { status: 'done', inbox: { ...IN, event_at: 20 } }),
      // never had anything to say: not yours to put away, it stays
      member('c', { inbox: { in: false } }),
    ]
    const painted = group([row('g', {})])
    Object.assign(painted[0].chats[0], {
      sessions,
      focus: sessions[0],
      spawn: { id: 'g', pending: [pending], repos: ['a', 'b', 'c'] },
    })
    expect(
      listGroups(painted).map(({ key, chats }) => [
        key,
        chats.map((chat) => [
          chat.sessions.map(({ id }) => id),
          chat.focus.id,
          chat.spawn?.repos,
          chat.spawn?.pending.length,
          chat.at,
        ]),
      ]),
    ).toEqual([
      ['active', [[['b', 'c'], 'b', ['b', 'c'], 1, 20]]],
      ['handled', [[['a'], 'a', ['a'], 0, 30]]],
    ])
  })

  it('is one list then 已处理: running rows are not a section of their own', () => {
    const rows = [row('h', {}), running('a'), done('b')]
    expect(shown(rows).map(([key]) => key)).toEqual(['active', 'handled'])
  })

  it('sorts by the newest event alone, whatever the state', () => {
    setInboxTags(['待跟进'])
    const rows = [
      row('s', { inbox: { in: true, starred: true, event_at: 400 } }),
      row('t', { tags: ['待跟进'], order_at: 100 }),
      row('d', { status: 'done', inbox: { ...IN, event_at: 300 } }),
      row('w', {
        status: 'waiting',
        waiting_kind: 'permission',
        inbox: { ...IN, event_at: 200 },
      }),
    ]
    expect(shown(rows)).toEqual([
      [
        'active',
        [
          ['s', 'follow', false],
          ['d', 'done', false],
          ['w', 'problem', false],
          ['t', 'follow', false],
        ],
      ],
    ])
    setInboxTags([])
  })

  it('置底 stays under older rows, whatever happens to it, in time order', () => {
    const sunk = (id: string, at: number, over: Partial<Row> = {}) =>
      row(id, {
        status: 'done',
        ...over,
        inbox: { ...IN, event_at: at, sunk: true },
      })
    const rows = [
      sunk('asks', 900, { status: 'waiting', waiting_kind: 'permission' }),
      sunk('runs', 950, { status: 'running', order_at: 950 }),
      row('old', { status: 'done', inbox: { ...IN, event_at: 10 } }),
      row('w', {
        status: 'waiting',
        waiting_kind: 'permission',
        inbox: { ...IN, event_at: 5 },
      }),
      // 处理完: in 已处理, by time as usual
      row('h1', { inbox: { in: false, handled_at: 20, sunk: true } }),
      row('h2', { inbox: { in: false, handled_at: 10 } }),
    ]
    expect(
      listGroups(group(rows)).map((section) =>
        section.chats.map((chat) => [chat.key, chat.sunk]),
      ),
    ).toEqual([
      [
        ['old', false],
        ['w', false],
        ['runs', true],
        ['asks', true],
      ],
      [
        ['h1', false],
        ['h2', false],
      ],
    ])
    // still a stop, after the others of its kind
    expect(queueStops(rows, ['problem'])).toEqual(['w', 'asks'])
  })

  it('a row of several sessions is at the bottom only when all are', () => {
    const member = (id: string, sunk: boolean) =>
      row(id, { status: 'done', inbox: { ...IN, event_at: 50, sunk } })
    const order = (second: boolean) => {
      const painted = group([
        member('g', true),
        row('old', { status: 'done', inbox: { ...IN, event_at: 1 } }),
      ])
      painted[0].chats[0].sessions.push(member('g2', second) as SessionCard)
      return listGroups(painted)[0].chats.map((chat) => chat.key)
    }
    expect(order(true)).toEqual(['old', 'g'])
    expect(order(false)).toEqual(['g', 'old'])
  })

  it('处理完 and 稍后 keep the 置底 mark', () => {
    const marked = patchInbox(done('a') as SessionCard, 'sink')
    expect(patchInbox(marked, 'archive').inbox?.sunk).toBe(true)
    expect(patchInbox(marked, 'snooze', Date.now() + 1e6).inbox?.sunk).toBe(
      true,
    )
    expect(patchInbox(marked, 'unsink').inbox?.sunk).toBe(false)
  })

  it('keeps a row you reply to on top instead of moving it down', () => {
    const rows = [
      // finished at 300; you replied at 500, so its turn started then
      row('replied', {
        status: 'running',
        order_at: 500,
        ts: 510,
        inbox: { in: false, event_at: 300 },
      }),
      row('fresh', { status: 'done', inbox: { ...IN, event_at: 400 } }),
      // the turn's start, not the last output tick
      row('ticking', { status: 'running', order_at: 50, ts: 999 }),
      row('h1', { inbox: { in: false, handled_at: 10 } }),
      row('h2', { inbox: { in: false, handled_at: 20 } }),
    ]
    expect(
      listGroups(group(rows)).map((section) =>
        section.chats.map((chat) => chat.key),
      ),
    ).toEqual([
      ['replied', 'fresh', 'ticking'],
      ['h2', 'h1'],
    ])
  })
})
