import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

// Browser (cdp) tests guard the hard cases only (docs/remote-access.md
// "Testing locally", 2026-12-01): a full gate that once took ~10 min must
// stay within 3–5 min, and most checks are unit tests or a scenario a change
// selects. Every file says its tier — `core` runs in every full gate,
// `scenario` when a change's `// covers:` lines select it.
//
// The counts below are ratchets at today's numbers: lower one when a case
// moves to a unit test or is dropped; raising one is a decision — do it in
// the same commit with the reason in its body (which hard case no unit test
// can hold, and what it costs in seconds). Runs in the pre-commit web check
// (scripts/dev/check-web.sh).
const LIMITS = {
  /** cdp files in all */
  files: 80,
  /** cdp test cases in all (it / test calls) */
  cases: 192,
  /** files in the core gate */
  coreFiles: 21,
  /** test cases in the core gate */
  coreCases: 67,
  /** files that type or press keys without waiting for hydration */
  unhydrated: 38,
}

const tests = import.meta.dirname
const files = readdirSync(tests).filter((f) => f.endsWith('.cdp.test.ts'))
const read = (f: string) => readFileSync(join(tests, f), 'utf8')
const tier = (f: string) => /^\/\/ tier: (core|scenario)\b/m.exec(read(f))?.[1]
const CASE =
  /^\s*(?:it|test)(?:\.(?:skip|only|each\([^)]*\)|runIf\([^)]*\)|skipIf\([^)]*\)))?\(/gm
const cases = (f: string) => read(f).match(CASE)?.length ?? 0
const core = files.filter((f) => tier(f) === 'core')
const sum = (list: Array<string>) => list.reduce((n, f) => n + cases(f), 0)
const raise = (what: string) =>
  `${what}: lower the limit when it shrinks; raising it needs a reason in the commit (cdp-conventions.unit.test.ts)`

describe('cdp test conventions', () => {
  it('every cdp file declares its tier (core | scenario)', () => {
    expect(files.filter((f) => !tier(f))).toEqual([])
  })

  it('no new cdp files without raising the limit', () => {
    expect(files.length, raise('cdp files')).toBeLessThanOrEqual(LIMITS.files)
  })

  it('no new cdp cases without raising the limit', () => {
    expect(sum(files), raise('cdp cases')).toBeLessThanOrEqual(LIMITS.cases)
  })

  it('the core gate keeps its size', () => {
    expect(core.length, raise('core files')).toBeLessThanOrEqual(
      LIMITS.coreFiles,
    )
    expect(sum(core), raise('core cases')).toBeLessThanOrEqual(LIMITS.coreCases)
  })

  // A server-rendered control is visible before React attaches its handlers;
  // a right-click in that gap opens the browser's own menu and the test
  // times out on ours (session-new flaked so under 4 parallel stacks,
  // 2026-12-02). Per click, not per file: the file had hydrated() elsewhere.
  it('right-clicks after a page load wait for hydration', () => {
    const early = files.flatMap((f) => {
      const src = read(f)
      return [...src.matchAll(/button: 'right'/g)].flatMap((match) => {
        const before = src.slice(0, match.index)
        const load = before.lastIndexOf('.goto(')
        if (load < 0 || before.slice(load).includes('hydrated(')) return []
        return [`${f}:${before.split('\n').length}`]
      })
    })
    expect(early).toEqual([])
  })

  it('new interactions wait for hydration (ratchet)', () => {
    const unhydrated = files.filter((f) => {
      const src = read(f)
      return (
        /\.fill\(|keyboard\.(press|type)\(|pressSequentially\(/.test(src) &&
        !src.includes('hydrated(')
      )
    })
    expect(unhydrated.length, raise('unhydrated files')).toBeLessThanOrEqual(
      LIMITS.unhydrated,
    )
  })
})
