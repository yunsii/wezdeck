import { describe, expect, it } from 'vitest'

import { foregroundShellHeight } from '#/features/console-viewport-return'

describe('foreground shell height', () => {
  it('holds only the short mobile layout viewport dip seen on PWA return', () => {
    expect(
      foregroundShellHeight({
        inner: 658,
        visual: 714,
        width: 347,
        elapsed: 80,
      }),
    ).toBe(714)
    expect(
      foregroundShellHeight({
        inner: 714,
        visual: 714,
        width: 347,
        elapsed: 80,
      }),
    ).toBeNull()
    expect(
      foregroundShellHeight({
        inner: 431,
        visual: 431,
        width: 347,
        elapsed: 80,
      }),
    ).toBeNull()
    expect(
      foregroundShellHeight({
        inner: 658,
        visual: 714,
        width: 1280,
        elapsed: 80,
      }),
    ).toBeNull()
    expect(
      foregroundShellHeight({
        inner: 658,
        visual: 714,
        width: 347,
        elapsed: 900,
      }),
    ).toBeNull()
  })
})
