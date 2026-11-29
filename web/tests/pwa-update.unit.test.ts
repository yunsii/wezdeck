import { afterEach, describe, expect, it, vi } from 'vitest'

import { notifyUpdateAvailable } from '#/lib/pwa'

afterEach(() => vi.unstubAllGlobals())

describe('release update notification', () => {
  it('offers the new build without reloading the open page', async () => {
    const reload = vi.fn()
    vi.stubGlobal(
      'fetch',
      vi.fn().mockResolvedValue({
        json: async () => ({ buildId: 'next-build' }),
      }),
    )
    vi.stubGlobal('navigator', {})
    vi.stubGlobal('location', { reload })

    expect(await notifyUpdateAvailable('release')).toBe('new')
    expect(reload).not.toHaveBeenCalled()
  })
})
