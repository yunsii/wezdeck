import { describe, expect, it } from 'vitest'

import {
  foldQueue,
  queueRows,
  queueStops,
  sectionOf,
} from '#/features/session-views'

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
