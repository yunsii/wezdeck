import { describe, expect, it } from 'vitest'

import { liveWindows, quotaSummary } from '#/features/agent-quota'

const now = 1_800_000_000

describe('quotaSummary', () => {
  it('is empty without a quota', () => {
    expect(quotaSummary(undefined, now)).toBeNull()
    expect(quotaSummary({ source: 'gateway', today_usd: 1 }, now)).toBeNull()
  })

  it('shows the tightest live window, a passed reset counting as zero', () => {
    const quota = {
      source: 'statusline' as const,
      windows: [
        { window: '5h', used_percent: 95, resets_at: now - 10 },
        { window: '7d', used_percent: 40.4, resets_at: now + 10 },
      ],
    }
    expect(liveWindows(quota, now)[0]).toMatchObject({
      used_percent: 0,
      reset: true,
    })
    expect(quotaSummary(quota, now)).toEqual({
      kind: 'window',
      window: '7d',
      left: 60,
      tone: 'muted',
    })
    expect(
      quotaSummary(
        { source: 'statusline', windows: [{ window: '5h', used_percent: 80 }] },
        now,
      ),
    ).toMatchObject({ left: 20, tone: 'warn' })
    expect(
      quotaSummary(
        { source: 'statusline', windows: [{ window: '5h', used_percent: 93 }] },
        now,
      ),
    ).toMatchObject({ tone: 'error' })
  })

  it('puts a quota error first, then windows, money, other errors', () => {
    expect(
      quotaSummary(
        {
          source: 'gateway',
          windows: [{ window: '5h', used_percent: 1 }],
          last_error: 'API Error: 403 No active subscription',
          last_error_quota: true,
        },
        now,
      ),
    ).toEqual({ kind: 'blocked', tone: 'error' })
    expect(
      quotaSummary({ source: 'gateway', remaining_usd: 4.5 }, now),
    ).toEqual({ kind: 'usd', amount: 4.5, tone: 'muted' })
    expect(
      quotaSummary({ source: 'transcript', last_error: 'API Error: 500' }, now),
    ).toEqual({ kind: 'failed', tone: 'warn' })
  })
})
