import { describe, expect, it } from 'vitest'

import { buildChatGroups } from '#/features/session-chats'
import type { SessionCard } from '#/features/console-sessions'
import { moveInOrder } from '#/features/session-reorder'

const card = (over: Partial<SessionCard>): SessionCard => ({
  id: 'x',
  agent: 'claude',
  name: 'claude',
  window: '',
  cwd: '/r/a',
  branch: 'main',
  status: 'idle',
  last_prompt: '',
  ts: 0,
  transcript: true,
  desk_idle_s: 0,
  repo: 'wezdeck',
  repo_label: 'wezdeck',
  repo_root: '/r/a',
  worktree: '/r/a',
  ...over,
})

describe('moveInOrder', () => {
  it('moves among all rows', () => {
    const all = ['a', 'b', 'c', 'd']
    expect(moveInOrder(all, all, 'a', 2)).toEqual(['b', 'c', 'a', 'd'])
    expect(moveInOrder(all, all, 'd', 0)).toEqual(['d', 'a', 'b', 'c'])
    expect(moveInOrder(all, all, 'b', 3)).toEqual(['a', 'c', 'd', 'b'])
  })

  it('keeps rows the filter hides in place', () => {
    const full = ['a', 'x', 'b', 'y', 'c']
    const visible = ['a', 'b', 'c']
    // c up one: lands right after a, x and y stay where they were
    expect(moveInOrder(full, visible, 'c', 1)).toEqual([
      'a',
      'c',
      'x',
      'b',
      'y',
    ])
    // a to the top of the shown rows: before b
    expect(moveInOrder(full, visible, 'a', 1)).toEqual([
      'x',
      'b',
      'a',
      'y',
      'c',
    ])
  })

  it('adds visible rows the saved order has not seen yet', () => {
    expect(moveInOrder(['a'], ['a', 'n'], 'n', 0)).toEqual(['n', 'a'])
  })
})

describe('buildChatGroups with the host chat_order', () => {
  it('follows the saved order; rows it has not answered for go last by name', () => {
    const rows = [
      card({ id: 'm', worktree: '/r/a', cwd: '/r/a' }),
      card({
        id: 'b',
        worktree: '/r/a/.worktrees/b',
        cwd: '/r/a/.worktrees/b',
      }),
      card({
        id: 'c',
        worktree: '/r/a/.worktrees/c',
        cwd: '/r/a/.worktrees/c',
      }),
      card({
        id: 'z',
        worktree: '/r/a/.worktrees/z',
        cwd: '/r/a/.worktrees/z',
      }),
    ]
    const order = (saved: Record<string, Array<string>>) =>
      buildChatGroups(rows, saved).flatMap((repo) =>
        repo.chats.map((chat) => chat.key),
      )
    expect(order({ '/r/a': ['/r/a/.worktrees/c', '/r/a'] })).toEqual([
      '/r/a/.worktrees/c',
      '/r/a',
      '/r/a/.worktrees/b',
      '/r/a/.worktrees/z',
    ])
    // keys of rows no longer listed are ignored
    expect(order({ '/r/a': ['/gone', '/r/a/.worktrees/z'] })[0]).toBe(
      '/r/a/.worktrees/z',
    )
  })
})
