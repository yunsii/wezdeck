import { describe, expect, it } from 'vitest'

import {
  LOST_AFTER_MS,
  collectSettledIndices,
  settle,
  settleMatches,
} from '#/features/chat-thread'
import { holdDeparted } from '#/features/chat-settle'
import type { Message, Pending } from '#/features/chat-thread'
import { pendingKey } from '#/features/chat-pending'
import { mergeOutboxPending } from '#/features/session-send'
import type { SentRecord } from '#/features/sent-history'

const ask = (text: string): Message => ({ role: 'user', text })
const say = (text: string): Message => ({ role: 'assistant', text })
const NOW = 1_000_000
const sent = (text: string, after: number, extra: Partial<Pending> = {}) =>
  ({
    text,
    at: NOW - 1_000 + after,
    after,
    state: 'queued',
    ...extra,
  }) as Pending

describe('settle (optimistic sends leave once the transcript shows them)', () => {
  it('keeps a queued message until the transcript has it', () => {
    const pending = [sent('look at the log', 2)]
    const before = [say('a'), say('b')]
    expect(settle(pending, before, 0, true, NOW)).toHaveLength(1)
    expect(
      settle(pending, [...before, ask('look at the log')], 0, true, NOW),
    ).toEqual([])
  })

  it('settles in whatever order the agent picks them up', () => {
    const pending = [sent('first', 1), sent('second', 1)]
    const picked = [say('a'), ask('second')]
    expect(settle(pending, picked, 0, true, NOW).map((p) => p.text)).toEqual([
      'first',
    ])
  })

  it('an earlier identical message does not settle a new one', () => {
    const pending = [sent('继续', 3)]
    const history = [ask('继续'), say('ok'), say('done')]
    expect(settle(pending, history, 0, true, NOW)).toHaveLength(1)
  })

  it('two identical messages need two transcript lines', () => {
    const pending = [sent('继续', 1), sent('继续', 1, { at: NOW - 500 })]
    const one = [say('a'), ask('继续')]
    expect(settle(pending, one, 0, true, NOW)).toHaveLength(1)
    expect(settle(pending, [...one, ask('继续')], 0, true, NOW)).toEqual([])
  })

  it('uses absolute indices when earlier pages are not loaded', () => {
    const pending = [sent('hi', 101)]
    // messages[0] is transcript index 100; index 101 is the new line
    expect(settle(pending, [say('x'), ask('hi')], 100, true, NOW)).toEqual([])
    expect(settle(pending, [ask('hi'), say('x')], 100, true, NOW)).toHaveLength(
      1,
    )
  })

  it('matches the host attachment note after the typed text', () => {
    const pending = [sent('see this', 0)]
    expect(
      settle(pending, [ask('see this\n\n[手机附件] /tmp/a.jpg')], 0, true, NOW),
    ).toEqual([])
  })

  it('never turns lost while the agent works; a minute after, once idle', () => {
    const old = [sent('queued long ago', 0, { at: NOW - 10 * 60_000 })]
    expect(settle(old, [], 0, true, NOW)[0].state).toBe('queued')
    // not dropped silently any more: it stays, marked 未送达
    const idle = settle(old, [], 0, false, NOW)
    expect(idle).toHaveLength(1)
    expect(idle[0].state).toBe('lost')
    const fresh = [sent('just now', 0, { at: NOW - 5_000 })]
    expect(settle(fresh, [], 0, false, NOW)[0].state).toBe('queued')
  })

  it('turns lost exactly at LOST_AFTER_MS', () => {
    const edge = (age: number) =>
      settle([sent('x', 0, { at: NOW - age })], [], 0, false, NOW)[0].state
    expect(edge(LOST_AFTER_MS - 1)).toBe('queued')
    expect(edge(LOST_AFTER_MS)).toBe('lost')
  })

  it('a lost message the transcript shows later still settles', () => {
    const old = [sent('late pickup', 1, { at: NOW - 5 * 60_000 })]
    expect(settle(old, [say('a')], 0, false, NOW)[0].state).toBe('lost')
    expect(settle(old, [say('a'), ask('late pickup')], 0, false, NOW)).toEqual(
      [],
    )
  })

  it('does not mutate the stored bubble when marking it lost', () => {
    const stored = sent('keep me queued', 0, { at: NOW - 5 * 60_000 })
    settle([stored], [], 0, false, NOW)
    expect(stored.state).toBe('queued')
  })

  it('a message still sending never expires', () => {
    const slow = [
      sent('slow host', 0, { at: NOW - 5 * 60_000, state: 'sending' }),
    ]
    expect(settle(slow, [], 0, false, NOW)).toHaveLength(1)
  })

  it('reports which transcript line took each bubble (it solidifies in place)', () => {
    const pending = [sent('first', 11), sent('second', 11)]
    const shown = [say('a'), ask('second')]
    const { left, took } = settleMatches(pending, shown, 10, true, NOW)
    expect(left.map((p) => p.text)).toEqual(['first'])
    expect([...took]).toEqual([11])
  })

  it('matches terminal-merged drafts and never settles failed records', () => {
    const merged = [sent('fix the scroll jump', 0)]
    expect(
      settle(merged, [ask('顺便 fix the scroll jump 谢谢')], 0, false, NOW),
    ).toEqual([])

    const failed = [sent('never pasted', 0, { state: 'failed', error: 'gone' })]
    expect(settle(failed, [ask('never pasted')], 0, false, NOW)).toHaveLength(1)
  })

  it('uses the browser clock for a fresh resend and the host state on a different browser', () => {
    const host: Array<SentRecord> = [
      {
        id: 'sent-resend',
        client_op: 'resend',
        kind: 'message',
        text: 'hello',
        created_at: NOW - 65_000,
        status: 'pending',
        transcript_end_at_send: 3,
      },
    ]
    const local = [sent('hello', 3, { clientOp: 'resend', at: NOW })]
    const merged = mergeOutboxPending(local, host)
    expect(settle(merged, [], 0, false, NOW)[0].state).toBe('queued')
    expect(settle(merged, [], 0, false, NOW + 60_000)[0].state).toBe('lost')
    expect(
      settle(mergeOutboxPending([], host), [], 0, false, NOW)[0].state,
    ).toBe('queued')
  })

  it('merges host outbox with local optimistic bubbles and deduplicates client_op', () => {
    const host: Array<SentRecord> = [
      {
        id: 'sent-1',
        client_op: 'op-1',
        kind: 'message',
        text: 'hello',
        attachments: ['img-a.jpg'],
        created_at: NOW - 2_000,
        status: 'unconfirmed',
        transcript_end_at_send: 3,
      },
    ]
    const local: Array<Pending> = [
      sent('hello', 3, { clientOp: 'op-1', state: 'queued', at: NOW - 2_100 }),
      sent('still sending', 3, {
        clientOp: 'op-2',
        state: 'sending',
        at: NOW - 500,
      }),
    ]
    const merged = mergeOutboxPending(local, host)
    expect(merged).toHaveLength(2)
    expect(merged[0]).toMatchObject({
      sentId: 'sent-1',
      state: 'lost',
      attachments: ['img-a.jpg'],
    })
    expect(merged[1]).toMatchObject({
      clientOp: 'op-2',
      state: 'sending',
    })
  })

  it('drops queued bubbles when the host reports an empty outbox after restart', () => {
    const queued = sent('old draft', 3, { state: 'queued', at: NOW - 5_000 })
    const sending = sent('current write', 3, { state: 'sending', at: NOW })
    expect(mergeOutboxPending([queued, sending], [])).toEqual([sending])
    expect(mergeOutboxPending([queued], undefined)).toEqual([queued])
  })

  it('preserves a just-accepted bubble through empty reads started before acceptance', () => {
    const queued = sent('new message', 3, { acceptedAt: NOW })
    const stale = sent('old message', 0, { acceptedAt: NOW - 2_000 })
    const local = [stale, queued]
    expect(mergeOutboxPending(local, [], NOW - 1)).toEqual([queued])
    expect(mergeOutboxPending(local, [], NOW)).toEqual([queued])
    expect(mergeOutboxPending(local, [], NOW + 1)).toEqual([])
  })

  it('hides messages the host settled long ago while a new send is outstanding', () => {
    // a session's chat before /clear: sent here, accepted, settled on the
    // host — none of them is a line of the new chat's transcript
    const earlier = Array.from({ length: 9 }, (_, i) =>
      sent(`earlier ${i}`, i, {
        clientOp: `old-${i}`,
        acceptedAt: NOW - 60_000 + i,
      }),
    )
    const fresh = sent('x-ink 的修复很简单咯？', 25, {
      clientOp: 'op-new',
      acceptedAt: NOW,
    })
    const host: Array<SentRecord> = [
      {
        id: 'sent-new',
        client_op: 'op-new',
        kind: 'message',
        text: fresh.text,
        created_at: NOW - 200,
        status: 'pending',
        transcript_end_at_send: 25,
      },
    ]
    const merged = mergeOutboxPending([...earlier, fresh], host, NOW + 10)
    expect(merged.map((item) => item.clientOp)).toEqual(['op-new'])
    // a read begun before the new send was accepted still keeps it local
    const still = sent('just sent', 26, { clientOp: 'op-2', acceptedAt: NOW })
    expect(
      mergeOutboxPending([still], host, NOW - 5).map((item) => item.clientOp),
    ).toEqual(['op-2', 'op-new'])
  })

  it('keeps pendingKey stable when host outbox attaches sentId to a clientOp bubble', () => {
    const local = sent('hello', 3, { clientOp: 'op-1', at: NOW - 1_000 })
    const hostMerged = sent('hello', 3, {
      clientOp: 'op-1',
      sentId: 'sent-20261128-072000-abcdef',
      at: NOW - 900,
    })
    expect(pendingKey(local)).toBe('op-1')
    expect(pendingKey(hostMerged)).toBe('op-1')
    // Cross-device host-only record (no clientOp) still keys cleanly by sentId.
    expect(pendingKey({ sentId: 'sent-remote', at: NOW })).toBe('sent-remote')
  })

  it('marks a newly arrived user message as settling when host outbox already dropped it', () => {
    const prevShown = [
      sent('settled on same poll', 10, { sentId: 'sent-1', at: NOW - 2_000 }),
    ]
    const messages = [say('reply'), ask('settled on same poll')]
    // Host reconciled outbox in the same response, so current pending is empty.
    const current = settleMatches([], messages, 10, true, NOW)
    const settled = collectSettledIndices(
      current.took,
      prevShown,
      [],
      messages,
      10,
      true,
      NOW,
    )
    expect([...settled]).toEqual([11])
  })
})

// The host drops a bubble from its outbox in the poll that brings its line,
// but the line is revealed one at a time: the bubble stays until then, or
// the thread shrinks by it for a frame and grows back (phone, 2026-12-01).
describe('holdDeparted (queued bubble until its line is revealed)', () => {
  const bubble = sent('ship it', 10)
  const messages = [say('reply'), ask('ship it')] // indices 10, 11

  it('keeps a departed bubble while its line is not revealed', () => {
    const revealed = messages.slice(0, 1) // index 10 only
    expect(
      holdDeparted([bubble], [], messages, revealed, 10, true, NOW),
    ).toEqual([bubble])
  })

  it('lets it go the frame its line is revealed', () => {
    expect(
      holdDeparted([bubble], [], messages, messages, 10, true, NOW),
    ).toEqual([])
  })

  it('does not hold a bubble with no line (dismissed, cleared)', () => {
    const noLine = [say('reply')]
    expect(holdDeparted([bubble], [], noLine, noLine, 10, true, NOW)).toEqual(
      [],
    )
  })

  it('does not duplicate a bubble still in the queue', () => {
    expect(
      holdDeparted([bubble], [bubble], messages, messages.slice(0, 1), 10),
    ).toEqual([])
    expect(pendingKey(bubble)).toBeTruthy()
  })
})
