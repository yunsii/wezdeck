import { describe, expect, it } from 'vitest'

import { buildChatGroups } from '#/features/session-chats'
import {
  retainPendingRouteRow,
  stableGroupsForEpoch,
} from '#/features/session-stable'
import type { SessionCard } from '#/features/console-sessions'

const card = (repo: string, activity: number): SessionCard => ({
  id: `${repo}-${activity}`,
  agent: 'codex',
  name: 'codex',
  window: repo,
  cwd: `/r/${repo}`,
  branch: 'main',
  status: 'idle',
  last_prompt: '',
  ts: activity,
  order_at: activity,
  transcript: true,
  desk_idle_s: 0,
  repo,
  repo_root: `/r/${repo}`,
  worktree: `/r/${repo}`,
})

describe('pending row handoff', () => {
  const old = {
    ...card('debug', 100),
    id: 'old',
    tmux_session: 'work',
    tmux_pane: '%7',
    last_prompt: 'old prompt',
  }
  const real = { ...old, id: 'real' }

  it('keeps the pending row in place until the route follows the real id', () => {
    const rows = retainPendingRouteRow([real], 'pending-new', old)
    expect(rows).toHaveLength(1)
    expect(rows[0]).toMatchObject({
      id: 'pending-new',
      tmux_pane: '%7',
      last_prompt: '',
      transcript: false,
    })
    expect(retainPendingRouteRow([real], 'real', old)).toEqual([real])
  })

  it('leaves unrelated panes untouched and drops the hold outside pending routes', () => {
    expect(retainPendingRouteRow([real], 'another', old)).toEqual([real])
    expect(
      retainPendingRouteRow(
        [{ ...real, tmux_pane: '%8' }],
        'pending-new',
        old,
      ).map((row) => row.id),
    ).toEqual(['real', 'pending-new'])
  })
})

describe('session list host epoch', () => {
  it('holds order within one host process and resets it after WSL restarts', () => {
    const old = buildChatGroups([card('a', 200), card('b', 100)])
    const fresh = buildChatGroups([card('a', 100), card('b', 300)])
    const keys = old.flatMap((repo) =>
      repo.chats.map((chat) => `${repo.key}\u0000${chat.key}`),
    )
    expect(
      stableGroupsForEpoch(fresh, keys, 'old-host', 'old-host').map(
        (repo) => repo.key,
      ),
    ).toEqual(['/r/a', '/r/b'])
    expect(
      stableGroupsForEpoch(fresh, keys, 'old-host', 'new-host').map(
        (repo) => repo.key,
      ),
    ).toEqual(['/r/b', '/r/a'])
  })
})
