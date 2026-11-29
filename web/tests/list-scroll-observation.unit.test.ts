import { afterEach, describe, expect, it, vi } from 'vitest'

import { listScrollPosition } from '#/lib/list-scroll-observation'
import type { listScroller } from '#/lib/client-trace'

afterEach(() => vi.unstubAllGlobals())

describe('listScrollPosition', () => {
  it('samples the phone list scroller rather than reporting a false zero', () => {
    vi.stubGlobal('document', {
      querySelector: (selector: string) =>
        selector === '.vt-page[data-scroll-owner="console"]'
          ? { scrollTop: 782.4 }
          : null,
    })
    expect(listScrollPosition(null)).toEqual({ source: 'page', top: 782 })
  })

  it('distinguishes an absent list from a split viewport at zero', () => {
    vi.stubGlobal('document', { querySelector: () => null })
    expect(listScrollPosition(null)).toEqual({ source: 'none', top: null })
    const split = { vp: { top: 0 } } as NonNullable<
      ReturnType<typeof listScroller>
    >
    expect(listScrollPosition(split)).toEqual({ source: 'split-list', top: 0 })
    expect(listScrollPosition({ ...split, vp: null })).toEqual({
      source: 'none',
      top: null,
    })
  })
})
