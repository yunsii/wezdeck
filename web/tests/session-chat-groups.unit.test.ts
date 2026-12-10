import { describe, expect, it } from 'vitest'

import { buildChatGroups } from '#/features/session-chats'
import type { SessionCard } from '#/features/console-sessions'

// one agent per worktree: a session group is the checkouts sharing a branch
// description, joined back into one list row
const card = (over: Partial<SessionCard>): SessionCard => ({
  id: 'x',
  agent: 'claude',
  name: 'claude',
  window: '',
  cwd: '/r/a',
  branch: '',
  status: 'idle',
  last_prompt: '',
  ts: 0,
  transcript: true,
  desk_idle_s: 0,
  repo: 'wezdeck',
  repo_label: 'wezdeck',
  repo_root: '/r/a',
  ...over,
})

describe('buildChatGroups session groups', () => {
  it('joins a session group spread over checkouts into one row', () => {
    const member = (id: string, tree: string, description?: string) =>
      card({
        id,
        cwd: `/r/.worktrees/a/${tree}`,
        worktree: `/r/.worktrees/a/${tree}`,
        worktree_description: description,
        tmux_pane: `%${id}`,
      })
    const [repo] = buildChatGroups(
      [
        member('1', 'session-aaaaaaaaaaaaaaaa', 'Web 调试验收'),
        member('2', 'session-bbbbbbbbbbbbbbbb', 'Web 调试验收'),
        member('3', 'session-cccccccccccccccc', 'Web 调试验收'),
        member('4', 'ux-patrol', 'its own purpose'),
        member('5', 'session-dddddddddddddddd'),
      ],
      {
        '/r/a': [
          '/r/.worktrees/a/ux-patrol',
          '/r/.worktrees/a/session-bbbbbbbbbbbbbbbb',
        ],
      },
    )
    const group = repo.chats.find((chat) => chat.sessions.length === 3)!
    expect(group.key).toBe('group:/r/a:Web 调试验收')
    expect(group.purpose).toBe('Web 调试验收')
    expect(group.worktrees).toHaveLength(3)
    // a purpose held by one checkout keeps that worktree's own row
    const own = repo.chats.find((chat) => chat.purpose === 'its own purpose')!
    expect(own.key).toBe('/r/.worktrees/a/ux-patrol')
    expect(own.worktrees).toEqual(['/r/.worktrees/a/ux-patrol'])
    // the group ranks where its first-saved member did
    expect(repo.chats.map((chat) => chat.key)).toEqual([
      '/r/.worktrees/a/ux-patrol',
      'group:/r/a:Web 调试验收',
      '/r/.worktrees/a/session-dddddddddddddddd',
    ])
  })
})
