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

  it('keeps existing rows in place when activity and unread state refresh', () => {
    const first = card('a', 200)
    first.worktree = '/r/a/first'
    const second = card('a', 100)
    second.worktree = '/r/a/second'
    const old = buildChatGroups([first, second])
    const keys = old.flatMap((repo) =>
      repo.chats.map((chat) => `${repo.key}\u0000${chat.key}`),
    )

    const refreshed = buildChatGroups([
      { ...first, ts: 200, order_at: 200 },
      {
        ...second,
        ts: 300,
        order_at: 300,
        status: 'waiting',
        waiting_kind: 'permission',
      },
    ])
    expect(refreshed[0].chats.map((chat) => chat.focus.id)).toEqual([
      second.id,
      first.id,
    ])
    expect(
      stableGroupsForEpoch(refreshed, keys, 'host', 'host')[0].chats.map(
        (chat) => chat.focus.id,
      ),
    ).toEqual([first.id, second.id])
  })

  it('puts a newly created chat first within its repository without moving older chats', () => {
    const first = { ...card('a', 200), worktree: '/r/a/first' }
    const second = { ...card('a', 100), worktree: '/r/a/second' }
    const old = buildChatGroups([first, second])
    const keys = old.flatMap((repo) =>
      repo.chats.map((chat) => `${repo.key}\u0000${chat.key}`),
    )
    const fresh = buildChatGroups([
      first,
      second,
      { ...card('a', 300), worktree: '/r/a/new' },
      { ...card('a', 400), worktree: '/r/a/newer' },
    ])

    expect(
      stableGroupsForEpoch(fresh, keys, 'host', 'host')[0].chats.map(
        (chat) => chat.key,
      ),
    ).toEqual(['/r/a/newer', '/r/a/new', '/r/a/first', '/r/a/second'])
  })
})
