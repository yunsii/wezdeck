import { describe, expect, it } from 'vitest'

import {
  LINK_DROPPED,
  NotApprovedError,
  OPEN_ACTIONS,
  isTransientReconnectError,
  retriable,
} from '#/lib/remote-auth'
import {
  linkEventsSnapshot,
  nextRtcRetryDelay,
  recordLinkEvent,
  recordRpcTiming,
  resetLinkEvents,
  rpcLatencySnapshot,
} from '#/lib/remote-link-trace'
import { dropInflightReads } from '#/lib/remote-link-rpc'
import type { Pending } from '#/lib/remote-link-rpc'

describe('remote reconnect retry classification', () => {
  it('classifies pre-execution offline/disconnected errors as transient', () => {
    expect(isTransientReconnectError(new Error('host offline'))).toBe(true)
    expect(isTransientReconnectError(new Error('home host is offline'))).toBe(
      true,
    )
    expect(
      isTransientReconnectError(new Error('remote link is not connected')),
    ).toBe(true)
  })

  it('does not classify auth refusals, timeouts, or domain errors as transient', () => {
    expect(isTransientReconnectError(new NotApprovedError())).toBe(false)
    expect(
      isTransientReconnectError(
        new Error('remote host did not answer in time'),
      ),
    ).toBe(false)
    expect(isTransientReconnectError(new Error('session not found'))).toBe(
      false,
    )
    expect(isTransientReconnectError('host offline')).toBe(false)
  })

  it('keeps signed session.autotitle.update in OPEN_ACTIONS and non-retriable for hello', () => {
    expect(OPEN_ACTIONS.has('session.autotitle.update')).toBe(true)
    expect(retriable(new NotApprovedError(), 'session.autotitle.update')).toBe(
      false,
    )
  })

  it('requires hello and retries diag.submit on NotApprovedError', () => {
    expect(OPEN_ACTIONS.has('diag.submit')).toBe(false)
    expect(retriable(new NotApprovedError(), 'diag.submit')).toBe(true)
  })
})

describe('remote link trace & WebRTC backoff helpers', () => {
  it('backs off WebRTC retries when samePublic is no, keeps base delay otherwise', () => {
    expect(nextRtcRetryDelay('no', 1)).toBe(60_000)
    expect(nextRtcRetryDelay('no', 2)).toBe(180_000)
    expect(nextRtcRetryDelay('no', 3)).toBe(600_000)
    expect(nextRtcRetryDelay('no', 9)).toBe(600_000)
    expect(nextRtcRetryDelay('yes', 5)).toBe(60_000)
    expect(nextRtcRetryDelay(undefined, 5)).toBe(60_000)
  })

  it('caps dedicated linkEvents buffer at 80 entries', () => {
    resetLinkEvents()
    for (let i = 0; i < 95; i++) {
      recordLinkEvent('ws_close', { code: 1006, seq: i })
    }
    const snap = linkEventsSnapshot()
    expect(snap).toHaveLength(80)
    expect(snap[0]?.data?.seq).toBe(15)
    expect(snap.at(-1)?.data?.seq).toBe(94)
  })

  it('records slow RPCs with host_ms vs rtt_ms split and computes rolling summary', () => {
    resetLinkEvents()
    recordRpcTiming({
      action: 'session',
      via: 'websocket',
      clientMs: 240,
      hostMs: 90,
      ok: true,
    })
    recordRpcTiming({
      action: 'sessions',
      via: 'websocket',
      clientMs: 1_850,
      hostMs: 1_620,
      ok: true,
    })
    recordRpcTiming({
      action: 'sent.list',
      via: 'webrtc',
      clientMs: 110,
      hostMs: 80,
      ok: true,
    })

    const events = linkEventsSnapshot()
    expect(events).toHaveLength(1)
    expect(events[0]?.event).toBe('rpc_slow')
    expect(events[0]?.data).toEqual({
      action: 'sessions',
      via: 'websocket',
      ok: true,
      clientMs: 1850,
      hostMs: 1620,
      rttMs: 230,
    })

    const latency = rpcLatencySnapshot()
    expect(latency).toMatchObject({
      count: 3,
      slowCount: 1,
      clientP50Ms: 240,
      clientMaxMs: 1850,
      hostP50Ms: 90,
      rttP50Ms: 150,
    })
  })
})

describe('dropInflightReads (socket died with RPCs in flight)', () => {
  const entry = (action: string, ws?: WebSocket) => {
    const out = { error: undefined as Error | undefined }
    const p: Pending = {
      action,
      startedAt: 0,
      resolve: () => {},
      reject: (e) => {
        out.error = e
      },
      timer: setTimeout(() => {}, 60_000),
      ws,
    }
    return { p, out }
  }

  it('fails reads on the dead socket with a transient error, keeps writes and other sockets', () => {
    resetLinkEvents()
    const dead = {} as WebSocket
    const live = {} as WebSocket
    const read = entry('sessions', dead)
    const write = entry('send', dead)
    const otherSocket = entry('session', live)
    const overRtc = entry('health')
    const pending = new Map<string, Pending>([
      ['r1', read.p],
      ['r2', write.p],
      ['r3', otherSocket.p],
      ['r4', overRtc.p],
    ])
    const dropped: Array<string> = []

    const actions = dropInflightReads(pending, dead, 'pong timeout', (id) =>
      dropped.push(id),
    )

    expect(actions).toEqual(['sessions'])
    expect(dropped).toEqual(['r1'])
    expect([...pending.keys()]).toEqual(['r2', 'r3', 'r4'])
    expect(read.out.error?.message).toBe(LINK_DROPPED)
    expect(isTransientReconnectError(read.out.error)).toBe(true)
    expect(write.out.error).toBeUndefined()
    expect(otherSocket.out.error).toBeUndefined()
    expect(linkEventsSnapshot().at(-1)).toMatchObject({
      event: 'rpc_resend',
      data: { reason: 'pong timeout', actions: ['sessions'] },
    })
    for (const e of pending.values()) clearTimeout(e.timer)
  })

  it('does nothing without a socket and records no event when nothing drops', () => {
    resetLinkEvents()
    const pending = new Map<string, Pending>([
      ['r1', entry('send', {} as WebSocket).p],
    ])
    expect(dropInflightReads(pending, undefined, 'x')).toEqual([])
    expect(dropInflightReads(pending, {} as WebSocket, 'x')).toEqual([])
    expect(pending.size).toBe(1)
    expect(linkEventsSnapshot()).toHaveLength(0)
    for (const e of pending.values()) clearTimeout(e.timer)
  })
})
