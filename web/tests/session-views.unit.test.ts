import { describe, expect, it } from 'vitest'

import {
  foldQueue,
  queueRows,
  queueStops,
  sectionOf,
  setInboxTags,
} from '#/features/session-views'
import { viewGroups } from '#/features/session-view-groups'
import type { ChatRepoGroup } from '#/features/session-chats'
import type { SessionCard } from '#/features/session-card'

type Row = Parameters<typeof sectionOf>[0]
const row = (id: string, over: Partial<Row>): Row => ({
  id,
  status: 'idle',
  ts: 0,
  ...over,
})
const waiting = (id: string, ts: number) =>
  row(id, { status: 'waiting', waiting_kind: 'permission', ts })
const done = (id: string, at: number) =>
  row(id, { status: 'done', order_at: at })
const failed = (id: string, at: number) =>
  row(id, { status: 'done', turn_failed: true, order_at: at, ts: at })
const running = (id: string, at: number) =>
  row(id, { status: 'running', order_at: at })

describe('sectionOf', () => {
  it('sorts rows into 需要你 / 已完成 / 进行中', () => {
    expect(sectionOf(waiting('a', 1))).toBe('problem')
    expect(sectionOf(failed('b', 1))).toBe('problem')
    expect(sectionOf(done('c', 1))).toBe('done')
    expect(sectionOf(running('d', 1))).toBe('running')
    expect(sectionOf(row('e', {}))).toBeUndefined()
    expect(sectionOf({ ...waiting('f', 1), ticket_id: 't' })).toBeUndefined()
    expect(
      sectionOf({ ...done('g', 1), restart_pending: true }),
    ).toBeUndefined()
  })
})

describe('foldQueue / queueRows', () => {
  it('lists each section in the list order, 需要你 before 已完成', () => {
    // list order (repository, then dragged order) — not when rows arrived
    const rows = [
      done('d1', 5),
      waiting('w2', 20),
      running('r', 3),
      failed('f', 15),
      waiting('w1', 10),
    ]
    let held = foldQueue([], rows)
    const ids = (
      list: Array<Row>,
      sections: Array<'problem' | 'done' | 'running'>,
    ) => queueRows(held, list, sections).map((item) => item.row.id)
    expect(ids(rows, ['problem', 'done'])).toEqual(['w2', 'f', 'w1', 'd1'])
    expect(ids(rows, ['running'])).toEqual(['r'])
    // an arrival takes its list place, not the end
    const later = [waiting('w0', 1), ...rows]
    held = foldQueue(held, later)
    expect(ids(later, ['problem'])).toEqual(['w0', 'w2', 'f', 'w1'])
  })

  it('keeps a handled row in place, dimmed; a section change re-holds it', () => {
    const before = [waiting('a', 1), waiting('b', 2), done('c', 3)]
    let held = foldQueue([], before)
    // a answered and still idle: stays, inactive
    const answered = [row('a', {}), waiting('b', 2), done('c', 3)]
    held = foldQueue(held, answered)
    expect(queueRows(held, answered, ['problem'])).toEqual([
      { row: answered[0], active: false },
      { row: answered[1], active: true },
    ])
    expect(queueStops(held, answered, ['problem', 'done'])).toEqual(['b', 'c'])
    // b's turn finished: it leaves 需要你 for 已完成, in its list place
    const finished = [row('a', {}), done('b', 9), done('c', 3)]
    held = foldQueue(held, finished)
    expect(
      queueRows(held, finished, ['problem', 'done']).map((item) => item.row.id),
    ).toEqual(['a', 'b', 'c'])
  })
})

describe('viewGroups', () => {
  const group = (rows: Array<Row>): Array<ChatRepoGroup> => [
    {
      key: 'repo',
      label: 'repo',
      activity: 0,
      chats: rows.map((r) => ({
        key: r.id,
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
  const shown = (
    held: ReturnType<typeof foldQueue>,
    rows: Array<Row>,
    view: 'inbox' | 'running',
  ) =>
    viewGroups(group(rows), held, view).flatMap((repo) =>
      repo.chats.map((chat) => [chat.key, chat.section, chat.handled]),
    )

  it('keeps a 进行中 row that finished there, dimmed, until re-read', () => {
    const before = [running('a', 1), running('b', 2)]
    let held = foldQueue([], before)
    const after = [done('a', 3), running('b', 2)]
    held = foldQueue(held, after)
    expect(shown(held, after, 'running')).toEqual([
      ['a', 'running', true],
      ['b', 'running', false],
    ])
    // the jumps still see it as 已完成
    expect(queueStops(held, after, ['done'])).toEqual(['a'])
    // re-read (held reset): it is gone from 进行中, in 收件箱
    const reread = foldQueue([], after)
    expect(shown(reread, after, 'running')).toEqual([['b', 'running', false]])
    expect(shown(reread, after, 'inbox')).toEqual([['a', 'done', false]])
  })

  it('keeps a 已完成 row that started a new turn in 收件箱, dimmed', () => {
    let held = foldQueue([], [done('a', 1)])
    const after = [running('a', 2)]
    held = foldQueue(held, after)
    expect(shown(held, after, 'inbox')).toEqual([['a', 'done', true]])
  })

  it('moves a 需要你 row to 已完成 inside 收件箱, live', () => {
    let held = foldQueue([], [waiting('a', 1)])
    const after = [done('a', 2)]
    held = foldQueue(held, after)
    expect(shown(held, after, 'inbox')).toEqual([['a', 'done', false]])
  })

  // 待跟进: a 收件箱 tag or a follow-up note — last in 收件箱, not counted
  it('puts marked idle rows in 待跟进, last, out of the badge stops', () => {
    setInboxTags(['待跟进'])
    const rows = [
      row('t', { tags: ['待跟进'] }),
      row('n', { follow_up: '下周复查' }),
      row('x', { tags: ['别的'] }),
      done('d', 1),
      running('r', 2),
      { ...running('rt', 3), tags: ['待跟进'] },
    ]
    expect(sectionOf(rows[0])).toBe('follow')
    expect(sectionOf(rows[1])).toBe('follow')
    expect(sectionOf(rows[2])).toBeUndefined()
    // a running one is 进行中 first
    expect(sectionOf(rows[5])).toBe('running')
    const held = foldQueue([], rows)
    expect(shown(held, rows, 'inbox')).toEqual([
      ['d', 'done', false],
      ['t', 'follow', false],
      ['n', 'follow', false],
    ])
    // the badge and Alt+J walk 需要你 + 已完成 only
    expect(queueStops(held, rows, ['problem', 'done'])).toEqual(['d'])
    setInboxTags([])
    expect(sectionOf(rows[0])).toBeUndefined()
  })

  it('keeps a 需要你 row handled into 待跟进 in place, dimmed, until re-read', () => {
    setInboxTags(['待跟进'])
    let held = foldQueue([], [{ ...waiting('a', 1), tags: ['待跟进'] }])
    const after = [row('a', { tags: ['待跟进'] })]
    held = foldQueue(held, after)
    expect(shown(held, after, 'inbox')).toEqual([['a', 'problem', true]])
    // re-read: it rests in 待跟进
    expect(shown(foldQueue([], after), after, 'inbox')).toEqual([
      ['a', 'follow', false],
    ])
    setInboxTags([])
  })
})
