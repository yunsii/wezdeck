import { describe, expect, it } from 'vitest'

import {
  DISK_BUDGET,
  PAGE,
  mergeReply,
  pollArgs,
  trimForDisk,
} from '../src/lib/session-cache'

const msgs = (from: number, to: number) =>
  Array.from({ length: to - from }, (_, i) => ({ i: from + i }))
const page = (start: number, to: number, span: string, extra = {}) => ({
  start,
  messages: msgs(start, to),
  span,
  status: 'idle',
  ...extra,
})

describe('session cache', () => {
  it('asks for a first page, then only the tail', () => {
    expect(pollArgs('s')).toEqual({ id: 's', limit: 60 })
    expect(pollArgs('s', page(40, 100, 'full'))).toEqual({
      id: 's',
      since: 100,
      messages_rev: 0,
    })
  })
  it('since: keeps what came before, takes the rest and the new status', () => {
    const have = page(40, 100, 'full')
    // the host reached back to a pending call at 90
    const got = mergeReply(have, page(90, 103, 'since', { status: 'running' }))
    expect(got.start).toBe(40)
    expect(got.messages.map((m) => m.i)).toEqual(msgs(40, 103).map((m) => m.i))
    expect(got.status).toBe('running')
  })
  it('since with a gap or before our start: start over from the reply', () => {
    const have = page(40, 100, 'full')
    expect(mergeReply(have, page(120, 130, 'since')).start).toBe(120)
    expect(mergeReply(have, page(10, 30, 'since')).start).toBe(10)
  })
  it('before: goes in front, keeps the latest status we had', () => {
    const have = page(60, 100, 'since', { status: 'running' })
    const got = mergeReply(have, page(0, 60, 'before', { status: 'stale' }))
    expect(got.start).toBe(0)
    expect(got.messages).toHaveLength(100)
    expect(got.status).toBe('running')
    // an overlapping earlier page adds only what we lacked
    expect(mergeReply(have, page(30, 80, 'before')).messages).toHaveLength(70)
    // not contiguous: ignored
    expect(mergeReply(have, page(0, 20, 'before')).start).toBe(60)
  })
  it('full (and replies from an older host) replace', () => {
    const have = page(40, 100, 'since')
    expect(mergeReply(have, page(50, 110, 'full')).start).toBe(50)
    const { span: _drop, ...old } = page(50, 110, 'full')
    expect(mergeReply(have, old).start).toBe(50)
  })
  it('replaces a cached transcript after its message revision changes', () => {
    const old = page(0, 10, 'full')
    const refreshed = { ...page(0, 9, 'full'), messages_rev: 1 }
    const have = mergeReply(old, refreshed)
    expect(have).toEqual(refreshed)
    expect(pollArgs('s', have)).toEqual({
      id: 's',
      since: 9,
      messages_rev: 1,
    })
    expect(mergeReply(have, page(0, 2, 'before'))).toBe(have)
  })
  // ~1.6 KB each, like a real tool-heavy turn (tool input + output)
  const msg = (i: number, role = 'tool') => ({
    role,
    text: `m${i}`,
    result: 'x'.repeat(1600),
  })
  const turn = (n: number, userAt = -1) => ({
    start: 0,
    span: 'since',
    messages: Array.from({ length: n }, (_, i) =>
      msg(i, i === userAt ? 'user' : 'tool'),
    ),
  })
  const bytes = (m: Array<unknown>) =>
    m.reduce<number>((sum, x) => sum + JSON.stringify(x).length, 0)

  it('disk copy keeps the newest messages within the byte budget, start kept right', () => {
    const big = turn(400, 399)
    const disk = trimForDisk(big)
    expect(bytes(disk.messages)).toBeLessThanOrEqual(DISK_BUDGET)
    expect(disk.messages.length).toBeGreaterThanOrEqual(PAGE)
    expect(disk.start).toBe(400 - disk.messages.length)
    expect(disk.messages.at(-1)).toEqual(big.messages[399])
    // a short conversation goes whole
    expect(trimForDisk(turn(10)).messages).toHaveLength(10)
  })

  it('disk copy keeps at least a page even when messages are large', () => {
    const fat = {
      start: 0,
      messages: Array.from({ length: 200 }, (_, i) => ({
        role: i === 199 ? 'user' : 'tool',
        result: 'x'.repeat(5000),
      })),
    }
    expect(trimForDisk(fat).messages).toHaveLength(PAGE)
  })

  it('disk copy stretches back to a nearby user prompt, not a far one', () => {
    const kept = trimForDisk(turn(400)).messages.length
    // the prompt lies just before the budget: kept, with the turn after it
    const near = trimForDisk(turn(400, 400 - kept - 5))
    expect(near.messages[0].role).toBe('user')
    expect(near.start).toBe(400 - kept - 5)
    // the prompt lies more than a budget further back: not stretched to
    const far = trimForDisk(turn(600, 10))
    expect(far.messages).toHaveLength(kept)
    expect(far.messages.some((m) => m.role === 'user')).toBe(false)
  })
})
