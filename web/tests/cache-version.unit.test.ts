import { createHash } from 'node:crypto'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { expect, it } from 'vitest'

import { CACHE_VERSION } from '#/lib/cache-version'

// The shapes the session cache persists. Their code, comments and blank
// lines aside, is fingerprinted here: an edit fails this test until someone
// answers lib/cache-version.ts's question — can a cache written before this
// edit still be read? If not, bump CACHE_VERSION. Either way, record the new
// fingerprint below.
const SHAPES = [
  'src/features/session-card.ts',
  'src/features/session-detail-types.ts',
  'src/features/session-delete-state.ts',
  'src/lib/session-cache.ts',
]
const RECORDED = { version: 'v1', fingerprint: '6ba951287f327310' }

const code = (file: string) =>
  readFileSync(join(import.meta.dirname, '..', file), 'utf8')
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '')
    .replace(/\s+/g, ' ')

it('asks for a cache version decision when a persisted shape changes', () => {
  const fingerprint = createHash('sha256')
    .update(SHAPES.map(code).join('\n'))
    .digest('hex')
    .slice(0, 16)
  expect(
    { version: CACHE_VERSION, fingerprint },
    'a persisted session shape changed: bump CACHE_VERSION in lib/cache-version.ts if an old cache cannot be read any more, then record the new fingerprint here',
  ).toEqual(RECORDED)
})
