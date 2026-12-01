import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Browser (cdp) tests guard the hard cases only (docs/remote-access.md
// "Testing locally", 2026-12-01). Every file says which tier it is in:
// `core` runs in every full gate (~2–3 min on 4 stacks, budget 3–5 min),
// `scenario` runs when a change's `// covers:` lines select it. Interactions
// wait for hydration (`hydrated(page)`): a fill or key sent before React
// owns the page is lost — that was most of the gate's flakiness.
const tests = import.meta.dirname
const files = readdirSync(tests).filter((f) => f.endsWith('.cdp.test.ts'))
const read = (f: string) => readFileSync(join(tests, f), 'utf8')
const tier = (f: string) => /^\/\/ tier: (core|scenario)\b/m.exec(read(f))?.[1]

// the core gate stays small; raise only with a reason in the commit
const CORE_MAX = 24
// files that type or press keys without waiting for hydration: lower it
// when one moves onto hydrated(page), never raise it
const UNHYDRATED_MAX = 42

describe('cdp test conventions', () => {
  it('every cdp file declares its tier (core | scenario)', () => {
    expect(files.filter((f) => !tier(f))).toEqual([])
  })

  it(`the core tier stays at most ${CORE_MAX} files`, () => {
    const core = files.filter((f) => tier(f) === 'core')
    expect(core.length).toBeLessThanOrEqual(CORE_MAX)
  })

  it('new interactions wait for hydration (ratchet)', () => {
    const unhydrated = files.filter((f) => {
      const src = read(f)
      return (
        /\.fill\(|keyboard\.(press|type)\(|pressSequentially\(/.test(src) &&
        !src.includes('hydrated(')
      )
    })
    expect(unhydrated.length).toBeLessThanOrEqual(UNHYDRATED_MAX)
  })
})
