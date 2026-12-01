// /new, /clear: the page shows the next chat, empty and writable, at 0 ms
// and keeps it until the host's detail names a different chat — even while
// the old chat answers read-only (docs/web-motion.md, Optimistic writes).
import { afterEach, describe, expect, it, vi } from 'vitest'

import type { SessionCard } from '#/features/session-card'
import type { Detail } from '#/features/session-detail-types'
import { startsNewChat } from '#/features/session-send-helpers'
import {
  acceptSessionOptimistic,
  applySessionDetailOverlay,
  applySessionOptimistic,
  isSessionDetailOverlaySettled,
  reconcileSessionDetail,
  reconcileSessionsList,
  resetSessionOptimisticForTest,
  rollbackSessionOptimistic,
} from '#/lib/optimistic-state'
import type { SessionOptimistic } from '#/lib/optimistic-state'

const traced = vi.hoisted(
  () => [] as Array<{ event?: unknown; action?: unknown }>,
)
vi.mock('#/lib/client-trace', () => ({
  trace: (category: string, row: { event?: unknown; action?: unknown }) => {
    if (category === 'optimistic') traced.push(row)
  },
}))

const oldChat = {
  id: 'chat-a',
  chat_id: 'chat-a',
  status: 'waiting',
  ts: 100,
  messages: [{ role: 'user', text: 'old question' }],
  start: 40,
  total: 41,
  compacted_at: 3,
  waiting_kind: 'permission_prompt',
  permission: { tool: 'Bash' },
} as unknown as Detail

const overlay: SessionOptimistic = {
  id: 's1',
  opId: 'new-1',
  kind: 'new-chat',
  phase: 'in-flight',
  createdAt: 200,
  ttlMs: 15_000,
  baseline: { status: 'waiting', ts: 100, chatId: 'chat-a' },
}
const accepted = { ...overlay, phase: 'settling' as const, acceptedAt: 300 }

const events = () => traced.map((row) => row.event)

afterEach(() => {
  resetSessionOptimisticForTest()
  traced.length = 0
})

describe('new-chat projection', () => {
  it('treats /new and /clear as the next chat, not other commands', () => {
    expect(startsNewChat('/new')).toBe(true)
    expect(startsNewChat('/clear')).toBe(true)
    expect(startsNewChat('/compact')).toBe(false)
    expect(startsNewChat('')).toBe(false)
  })

  it('shows an empty, writable chat at 0 ms', () => {
    const shown = applySessionDetailOverlay(oldChat, overlay, 200)!
    expect(shown.messages).toEqual([])
    expect(shown).toMatchObject({
      status: 'idle',
      read_only: false,
      start: 0,
      total: 0,
    })
    expect(shown.compacted_at).toBeUndefined()
    expect(shown.waiting_kind).toBeUndefined()
    expect(shown.permission).toBeUndefined()
  })

  it('stays on the new chat while the old one answers read-only', () => {
    const readOnlyOld = { ...oldChat, read_only: true }
    expect(isSessionDetailOverlaySettled(accepted, readOnlyOld, 400)).toBe(
      'active',
    )
    expect(applySessionDetailOverlay(readOnlyOld, accepted, 400)).toMatchObject(
      { read_only: false, messages: [] },
    )
  })

  it('settles when the detail names the next chat', () => {
    const next = { ...oldChat, chat_id: 'chat-b', messages: [], start: 0 }
    expect(isSessionDetailOverlaySettled(accepted, next, 400)).toBe('settled')
    expect(applySessionDetailOverlay(next, accepted, 400)).toBe(next)
  })

  it('without chat ids, an empty transcript after the write is the new chat', () => {
    const legacy = { ...accepted, baseline: { status: 'waiting' } }
    const noIds = { ...oldChat, chat_id: undefined }
    expect(isSessionDetailOverlaySettled(legacy, noIds, 400)).toBe('active')
    expect(
      isSessionDetailOverlaySettled(legacy, { ...noIds, messages: [] }, 400),
    ).toBe('settled')
  })

  it('times out back to the host state when no new chat arrives', () => {
    expect(isSessionDetailOverlaySettled(accepted, oldChat, 300 + 15_001)).toBe(
      'timeout',
    )
  })
})

describe('new-chat overlay store', () => {
  const start = (opId: string) =>
    applySessionOptimistic({
      id: 's1',
      opId,
      kind: 'new-chat',
      createdAt: 200,
      baseline: overlay.baseline,
    })

  it('rolls back on a failed write, and a late accept does not revive it', () => {
    start('new-1')
    rollbackSessionOptimistic('s1', 'new-1', 'boom')
    acceptSessionOptimistic('s1', 'new-1')
    reconcileSessionDetail('s1', { ...oldChat, chat_id: 'chat-b' }, 500)
    expect(events()).toEqual(['apply', 'rollback'])
  })

  it('outlives a list poll and the read-only old chat, ends on the new chat', () => {
    start('new-2')
    acceptSessionOptimistic('s1', 'new-2', 300)
    reconcileSessionsList(
      [{ id: 's1', status: 'idle', ts: 100 } as SessionCard],
      400,
      { getDetail: () => oldChat },
    )
    reconcileSessionDetail('s1', { ...oldChat, read_only: true }, 450)
    expect(events()).toEqual(['apply'])
    reconcileSessionDetail(
      's1',
      { ...oldChat, chat_id: 'chat-b', messages: [] },
      500,
    )
    expect(events()).toEqual(['apply', 'settle'])
    expect(traced.at(-1)?.action).toBe('new-chat')
  })
})
