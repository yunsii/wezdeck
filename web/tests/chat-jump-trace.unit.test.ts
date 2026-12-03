// What counts as a jump to the bottom (chat-jump-trace.ts), and when a poll
// that dropped already-loaded history is traced (session-detail-read.ts).
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { Detail } from '#/features/session-detail-types'
import { jumpSource, jumpState, stepJump } from '#/features/chat-jump-trace'
import { traceHistoryReset } from '#/features/session-detail-read'

const traced = vi.hoisted(
  () => [] as Array<{ kind: string; data?: Record<string, unknown> }>,
)
vi.mock('#/lib/client-trace', () => ({
  trace: (kind: string, data?: Record<string, unknown>) => {
    traced.push({ kind, data })
  },
}))

afterEach(() => {
  traced.length = 0
})

/** feed gaps at the given times; return the jumps seen */
function run(start: number, steps: Array<[gap: number, at: number]>) {
  let state = jumpState(start, 0)
  const jumps: Array<{ fromGap: number; travelMs: number }> = []
  for (const [gap, at] of steps) {
    const step = stepJump(state, gap, at)
    state = step.state
    if (step.jump) jumps.push(step.jump)
  }
  return jumps
}

describe('jump to the bottom', () => {
  it('one event from far above to the bottom (a clamp) is a jump', () => {
    expect(run(1200, [[0, 5_000]])).toEqual([{ fromGap: 1200, travelMs: 0 }])
  })

  it('a smooth scroll from far above within a second is a jump', () => {
    expect(
      run(900, [
        [600, 100],
        [250, 200],
        [80, 300],
        [10, 400],
      ]),
    ).toEqual([{ fromGap: 600, travelMs: 300 }])
  })

  it('a slow scroll down by hand over seconds is not', () => {
    expect(
      run(900, [
        [400, 1_000],
        [200, 2_500],
        [100, 3_000],
        [10, 3_400],
      ]),
    ).toEqual([])
  })

  it('a nudge near the bottom, or staying at it, is not', () => {
    expect(
      run(120, [
        [20, 100],
        [10, 200],
        [0, 300],
      ]),
    ).toEqual([])
  })

  it('counts each arrival once', () => {
    expect(
      run(800, [
        [0, 100],
        [5, 200],
        [900, 300],
        [0, 400],
      ]),
    ).toHaveLength(2)
  })
})

describe('chat-history-reset', () => {
  const have = {
    id: 'c',
    status: 'running',
    start: 100,
    messages: Array(160).fill({ role: 'assistant', text: 'x' }),
    messages_rev: 0,
  } as unknown as Detail

  it('traces a poll that dropped loaded history', () => {
    const reply = {
      ...have,
      span: 'full',
      start: 200,
      total: 260,
      messages: Array(60).fill({ role: 'assistant', text: 'y' }),
    } as unknown as Detail
    traceHistoryReset('s1', have, reply, reply)
    expect(traced).toEqual([
      {
        kind: 'chat-history-reset',
        data: {
          id: 's1',
          span: 'full',
          before: [100, 160],
          after: [200, 60],
          total: 260,
          rev: [0, 0],
        },
      },
    ])
  })

  it('stays quiet for an append, a first load, or a new chat', () => {
    const appended = {
      ...have,
      messages: [...(have.messages ?? []), { role: 'user', text: 'z' }],
    } as unknown as Detail
    traceHistoryReset('s1', have, appended, appended)
    traceHistoryReset('s1', undefined, have, have)
    traceHistoryReset('s1', { ...have, messages: [] }, have, have)
    expect(traced).toEqual([])
  })
})

describe('jump source', () => {
  it('a mark names our own write', () => {
    expect(jumpSource('settle', 0)).toBe('settle')
    expect(jumpSource('jump', 400)).toBe('jump')
  })
  it('an unmarked glide is the reader; an unmarked instant pull is not', () => {
    expect(jumpSource(undefined, 54)).toBe('reader')
    expect(jumpSource(undefined, 0)).toBe('external')
  })
})
