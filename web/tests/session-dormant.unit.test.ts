import { describe, expect, it } from 'vitest'

import { acceptsDormantInput, canSendTo } from '#/features/session-dormant'
import type { Detail } from '#/features/session-detail-types'

const detail = (extra: Partial<Detail>) => ({ id: 's', ...extra }) as Detail

describe('resumable sessions take messages', () => {
  it('opens the composer for a dormant, recoverable session', () => {
    expect(
      acceptsDormantInput(
        detail({ read_only: true, dormant: true, can_recover: true }),
      ),
    ).toBe(true)
    expect(
      canSendTo(
        detail({ read_only: true, dormant: true, can_recover: true }),
        'approved',
        '',
      ),
    ).toBe(true)
  })
  it('opens the composer when the agent exited (no 恢复 button any more)', () => {
    expect(
      acceptsDormantInput(detail({ read_only: true, can_recover: true })),
    ).toBe(true)
  })
  it('keeps other read-only sessions closed', () => {
    expect(acceptsDormantInput(detail({ read_only: true }))).toBe(false)
    expect(
      acceptsDormantInput(detail({ read_only: true, dormant: true })),
    ).toBe(false)
  })
  it('live sessions and the usual guards are unchanged', () => {
    expect(acceptsDormantInput(detail({}))).toBe(true)
    expect(acceptsDormantInput(undefined)).toBe(true)
    expect(canSendTo(detail({}), 'pending', '')).toBe(false)
    expect(canSendTo(detail({}), 'approved', 'blocked')).toBe(false)
  })
})
