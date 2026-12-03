// covers: web/src/styles/tokens.css web/src/styles/glass.css web/src/components/ui/*.tsx web/src/components/deck/*.tsx
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

import { cn } from '#/lib/utils'

// The shape scale (styles/tokens.css, 2026-12-01): corners are named by
// role — rounded-control / card / panel / sheet, plus full (pills) and none
// (docks). Size steps (rounded-lg / xl / 2xl / 3xl) chosen per call site
// were how the composer dock went square while the tab bar kept 20 px top
// corners. Base components speak only roles; feature code ratchets down to
// them (lower FEATURE_SIZE_STEPS when a page moves, never raise it).
const src = join(import.meta.dirname, '..', 'src')
const SIDE = '(?:-(?:[trblxyse]|tl|tr|bl|br|ss|se|es|ee))?'
const ANY = new RegExp(`(?<![\\w-])rounded${SIDE}(?:-[\\w]+)?(?![\\w-])`, 'g')
const ROLE = new RegExp(
  `^rounded${SIDE}-(?:control|card|panel|sheet|full|none)$`,
)
const SIZE = new RegExp(
  `(?<![\\w-])rounded${SIDE}-(?:sm|md|lg|xl|2xl|3xl)(?![\\w-])`,
  'g',
)
const FEATURE_SIZE_STEPS = 31

// class names only: comment lines may say "rounded" or quote an old class
const code = (file: string) =>
  readFileSync(join(src, file), 'utf8')
    .split('\n')
    .filter((line) => !/^\s*(?:\/\/|\/?\*)/.test(line))
    .join('\n')

const tsx = (dir: string) =>
  (readdirSync(join(src, dir), { recursive: true }) as Array<string>)
    .filter((file) => file.endsWith('.tsx'))
    .map((file) => join(dir, file))

describe('shape scale', () => {
  it('defines the four role radii', () => {
    const tokens = readFileSync(join(src, 'styles/tokens.css'), 'utf8')
    for (const role of ['control', 'card', 'panel', 'sheet'])
      expect(tokens).toMatch(new RegExp(`--radius-${role}:`))
  })

  it('base components use role radii only', () => {
    const hits = [...tsx('components/ui'), ...tsx('components/deck')].flatMap(
      (file) =>
        [...code(file).matchAll(ANY)]
          .map((m) => m[0])
          .filter((name) => !ROLE.test(name))
          .map((name) => `${file}: ${name}`),
    )
    expect(hits).toEqual([])
  })

  it('feature code does not add size-step radii', () => {
    const files = (readdirSync(src, { recursive: true }) as Array<string>)
      .filter((file) => file.endsWith('.tsx'))
      .filter((file) => !file.startsWith('components'))
    const count = files.reduce(
      (n, file) => n + [...code(file).matchAll(SIZE)].length,
      0,
    )
    expect(count).toBeLessThanOrEqual(FEATURE_SIZE_STEPS)
  })

  it('cn lets a later radius override a role radius', () => {
    expect(cn('rounded-card', 'rounded-none')).toBe('rounded-none')
    expect(cn('rounded-control', 'rounded-full')).toBe('rounded-full')
    expect(cn('rounded-xl', 'rounded-panel')).toBe('rounded-panel')
    expect(cn('rounded-sheet', 'rounded-t-none')).toBe(
      'rounded-sheet rounded-t-none',
    )
  })

  it('docks are square: no glass rule rounds the tab bar or composer', () => {
    const glass = readFileSync(join(src, 'styles/glass.css'), 'utf8')
    for (const dock of ['.tabbar-vt', '.glass-composer', '.deck-dock']) {
      const rules = glass.split('}').filter((rule) => rule.includes(dock))
      for (const rule of rules)
        expect(rule).not.toMatch(/border-radius:\s*(?!0\s*;)\S/)
    }
  })
})
