import { describe, expect, it } from 'vitest'

import { nextSessionAfterDelete } from '#/features/session-delete-state'

describe('next session after deletion', () => {
  const rows = [
    { id: 'other', worktree: '/repo/other' },
    { id: 'source', worktree: '/repo/debug' },
    { id: 'sibling', worktree: '/repo/debug' },
  ]

  it('keeps the user in the same worktree when a sibling remains', () => {
    expect(nextSessionAfterDelete(rows, rows[1])).toBe('sibling')
  })

  it('uses another worktree after the last group member is deleted', () => {
    expect(nextSessionAfterDelete(rows.slice(0, 2), rows[1])).toBe('other')
  })

  it('leaves the list empty after the last session is deleted', () => {
    expect(nextSessionAfterDelete([rows[1]], rows[1])).toBeUndefined()
  })
})
