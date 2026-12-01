import { describe, expect, it } from 'vitest'

import { formatOriginLabel, safeExternalUrl } from '#/features/ticket-origin'
import { collabShowSchema } from '#/lib/runtime-contract'

describe('ticket-origin helpers', () => {
  it('accepts only http and https external URLs', () => {
    expect(safeExternalUrl('https://fe1.pollocloud.com/flags/24')).toBe(
      'https://fe1.pollocloud.com/flags/24',
    )
    expect(safeExternalUrl('  http://localhost:5173/triage/9  ')).toBe(
      'http://localhost:5173/triage/9',
    )
    expect(safeExternalUrl('javascript:alert(1)')).toBeNull()
    expect(safeExternalUrl('file:///etc/passwd')).toBeNull()
    expect(safeExternalUrl('not a url')).toBeNull()
    expect(safeExternalUrl(null)).toBeNull()
  })

  it('formats structured and legacy origin labels', () => {
    expect(
      formatOriginLabel({
        system: 'fe1',
        label: 'Flag #24',
        url: 'https://fe1.pollocloud.com/flags/24',
      }),
    ).toBe('fe1 · Flag #24')
    expect(
      formatOriginLabel({
        system: 'fe1-flows',
        flow: 12,
        step: 3,
      }),
    ).toBe('fe1-flows · flow #12 · step 3')
    expect(
      formatOriginLabel({
        url: 'https://fe1.pollocloud.com/flags/24',
      }),
    ).toBe('https://fe1.pollocloud.com/flags/24')
  })

  it('parses origin and archived tombstone in collabShowSchema', () => {
    const okShow = collabShowSchema.parse({
      v: 1,
      ok: true,
      ticket: { id: 'req-1', status: 'submitted' },
      origin: {
        system: 'fe1',
        label: 'Flag #24',
        url: 'https://fe1.pollocloud.com/flags/24',
      },
    })
    expect(okShow.origin?.url).toBe('https://fe1.pollocloud.com/flags/24')

    const archivedShow = collabShowSchema.parse({
      v: 1,
      ok: false,
      error: {
        code: 'not_found',
        message: 'ticket req-1 was archived',
        archived: {
          id: 'req-1',
          title: 'Remove stale flag',
          closed_at: '2026-12-01T00:00:00Z',
          solution_doc: 'docs/flag-24.md',
          origin: {
            system: 'fe1',
            label: 'Flag #24',
            url: 'https://fe1.pollocloud.com/flags/24',
          },
        },
      },
    })
    expect(archivedShow.error?.archived?.solution_doc).toBe('docs/flag-24.md')
    expect(archivedShow.error?.archived?.origin?.label).toBe('Flag #24')
  })
})
