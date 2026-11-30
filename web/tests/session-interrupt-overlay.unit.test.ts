import { describe, expect, it } from 'vitest'

import type { SessionCard } from '#/features/session-card'
import type { Detail } from '#/features/session-detail-types'
import {
  applySessionDetailOverlay,
  applySessionsListOverlay,
} from '#/lib/optimistic-state-project'
import type { SessionOptimistic } from '#/lib/optimistic-state-project'

describe('confirmed interrupt projection', () => {
  const detail = {
    id: 's1',
    status: 'running',
    agent: 'agy',
    ts: 100,
  } as Detail
  const card = { id: 's1', status: 'running', ts: 100 } as SessionCard
  const overlay: SessionOptimistic = {
    id: 's1',
    opId: 'interrupt-1',
    kind: 'interrupt',
    phase: 'in-flight',
    createdAt: 200,
    ttlMs: 10_000,
    baseline: { status: 'running', ts: 100 },
  }

  it('keeps the running status until the host confirms cancellation', () => {
    expect(applySessionDetailOverlay(detail, overlay, 200)).toMatchObject({
      status: 'running',
      interrupt_pending: true,
    })
    expect(
      applySessionsListOverlay(
        { sessions: [card] },
        new Map([['s1', overlay]]),
        200,
      ).sessions[0]?.status,
    ).toBe('running')
  })

  it('shows interrupted only after a confirmed host reply', () => {
    const confirmed = {
      ...overlay,
      phase: 'settling' as const,
      acceptedAt: 250,
    }
    expect(applySessionDetailOverlay(detail, confirmed, 250)).toMatchObject({
      status: 'idle',
      interrupted: true,
    })
    expect(
      applySessionsListOverlay(
        { sessions: [card] },
        new Map([['s1', confirmed]]),
        250,
      ).sessions[0]?.status,
    ).toBe('idle')
  })
})
