import { describe, expect, it } from 'vitest'

import { writeTimeoutMs } from '#/lib/remote-link'

describe('writeTimeoutMs', () => {
  // 2026-12-12: an archive took 15.6 s (checkout reclaim); the 10 s cap
  // showed an error for a session the host had already archived
  it('gives writes that reclaim a checkout the long timeout', () => {
    expect(writeTimeoutMs('session.delete')).toBe(90_000)
    expect(writeTimeoutMs('worktree.recycle')).toBe(90_000)
    expect(writeTimeoutMs('worktree.remove')).toBe(90_000)
  })

  it('keeps the short timeout for ordinary writes', () => {
    expect(writeTimeoutMs('send')).toBe(10_000)
    expect(writeTimeoutMs('session.delete.extra')).toBe(10_000)
  })
})
