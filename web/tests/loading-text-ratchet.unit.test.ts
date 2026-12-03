// covers: web/src/features/*.tsx web/src/components/deck/list-skeleton.tsx
// docs/web-ux.md §8: a page or section's first load shows a skeleton
// (ListSkeleton), never a `Loading…` line. The text stays only inside a
// button or inline action, or as a screen-reader label. This list may only
// shrink: a new `Loading…` needs a reason here, or a skeleton instead.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const dir = join(import.meta.dirname, '..', 'src', 'features')

const ALLOWED: Record<string, string> = {
  'chat-controls.tsx': 'the 加载更早 button while it pages in',
  'console-shared.tsx': 'the health chip label',
  'session-global-search-results.tsx': 'the 加载更多 button',
  'session-skeleton.tsx': 'aria-label of the list skeleton',
  'repo-links.tsx': 'aria-label of an inline spinner',
  'host-file-body.tsx': 'aria-label of a file skeleton',
  'session-header.tsx': 'the title before the first read (one frame)',
  'console-collab.tsx': 'the unavailable-ticket heading before the read',
}

describe('Loading… text ratchet', () => {
  it('appears only where listed', () => {
    const found: Record<string, number> = {}
    for (const name of readdirSync(dir)) {
      if (!name.endsWith('.tsx')) continue
      const hits = readFileSync(join(dir, name), 'utf8').match(/t`Loading…`/g)
      if (hits) found[name] = hits.length
    }
    expect(Object.keys(found).sort()).toEqual(Object.keys(ALLOWED).sort())
    for (const count of Object.values(found)) expect(count).toBe(1)
  })
})
