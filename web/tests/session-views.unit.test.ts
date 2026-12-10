import { describe, expect, it } from 'vitest'

import {
  isReadItem,
  queueRows,
  queueStops,
  sectionOf,
  setInboxTags,
} from '#/features/session-views'
import { listGroups } from '#/features/session-view-groups'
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

  it('keeps a finished, read row in 待处理, dimmed, until handled', () => {
    expect(shown([read('a'), done('b')])).toEqual([
      [
        'pending',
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

  it('splits one list into 待处理 / 进行中 / 已处理, in that order', () => {
    const rows = [row('h', {}), running('a'), done('b')]
    expect(shown(rows).map(([key]) => key)).toEqual([
      'pending',
      'running',
      'handled',
    ])
  })

  it('needs-you rows lead, starred and tagged rows trail', () => {
    setInboxTags(['待跟进'])
    const rows = [
      row('s', { inbox: { in: true, starred: true } }),
      row('t', { tags: ['待跟进'] }),
      done('d'),
      waiting('w'),
    ]
    expect(shown(rows)).toEqual([
      [
        'pending',
        [
          ['w', 'problem', false],
          ['d', 'done', false],
          ['s', 'follow', false],
          ['t', 'follow', false],
        ],
      ],
    ])
    setInboxTags([])
  })

  it('sorts each section newest first by its own stable time', () => {
    const rows = [
      row('old', {
        status: 'done',
        inbox: { in: true, unread: true, event_at: 100 },
      }),
      row('new', {
        status: 'done',
        inbox: { in: true, unread: true, event_at: 300 },
      }),
      row('r1', { status: 'running', order_at: 50, ts: 999 }),
      row('r2', { status: 'running', order_at: 80, ts: 1 }),
      row('h1', { inbox: { in: false, handled_at: 10 } }),
      row('h2', { inbox: { in: false, handled_at: 20 } }),
    ]
    expect(
      listGroups(group(rows)).map((section) =>
        section.chats.map((chat) => chat.key),
      ),
    ).toEqual([
      ['new', 'old'],
      // the turn's start, not the last output tick
      ['r2', 'r1'],
      ['h2', 'h1'],
    ])
  })
})
