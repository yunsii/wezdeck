import { describe, expect, it } from 'vitest'

import {
  acceptsDormantInput,
  canActOn,
  canSendTo,
} from '#/features/session-dormant'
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
  it('offers 新对话 / 切换会话 on a resumable session, not an archived one', () => {
    const dormant = detail({
      read_only: true,
      dormant: true,
      can_recover: true,
    })
    expect(canActOn(dormant, 'approved', false)).toBe(true)
    expect(canActOn(dormant, 'approved', true)).toBe(false)
    expect(canActOn(dormant, 'pending', false)).toBe(false)
    expect(canActOn(detail({ read_only: true }), 'approved', false)).toBe(false)
  })
})
