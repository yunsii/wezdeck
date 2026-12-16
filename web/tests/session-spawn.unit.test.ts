import { describe, expect, it } from 'vitest'

import { buildChatGroups, chatPlace } from '#/features/session-chats'
import type { SessionCard } from '#/features/session-card'
import {
  groupsWithoutRow,
  liveWarnings,
  toggleTask,
} from '#/features/session-spawn'
import type { SpawnGroup, SpawnTask } from '#/features/session-spawn'

const card = (
  id: string,
  repo: string,
  over: Partial<SessionCard> = {},
): SessionCard => ({
  id,
  agent: 'claude',
  name: '',
  window: '',
  cwd: `/${repo}/${id}`,
  branch: '',
  status: 'idle',
  last_prompt: '',
  ts: 0,
  transcript: true,
  desk_idle_s: 0,
  repo,
  repo_root: `/${repo}`,
  worktree: `/${repo}/${id}`,
  worktree_description: '构建与性能',
  ...over,
})
const rowsOf = (rows: Array<SessionCard>, groups: Array<SpawnGroup> = []) =>
  buildChatGroups(rows, {}, groups).flatMap((repo) => repo.chats)
const pendingGroup = (id: string): SpawnGroup => ({
  id,
  name: '构建与性能',
  created_at: 1,
  pending: [
    {
      key: 'c',
      title: '首页提速',
      repo_label: 'fe1',
      agent: 'claude',
      stage: 'starting',
    },
  ],
})

describe('split groups in the list', () => {
  it('is one row across repositories, in plan order, whatever the poll order', () => {
    const rows = [
      card('b', 'fe1', { spawn_group: 'g-1', spawn_order: 2 }),
      card('a', 'pollo', { spawn_group: 'g-1', spawn_order: 1 }),
      card('z', 'wezdeck', { spawn_group: 'g-1' }),
      card('other', 'fe1', { worktree_description: '' }),
    ]
    const chats = rowsOf(rows)
    expect(chats).toHaveLength(2)
    const group = chats.find((chat) => chat.key === 'group:g-1')!
    expect(group.sessions.map((row) => row.id)).toEqual(['z', 'a', 'b'])
    expect(group.spawn?.repos).toEqual(['fe1', 'pollo', 'wezdeck'])
    expect(chatPlace(group, false)).toContain('fe1, pollo, wezdeck')
    const again = rowsOf([...rows].reverse()).find((chat) => chat.spawn)!
    expect(again.repoKey).toBe(group.repoKey)
  })

  it('two groups of one name stay apart; a later same-repo member joins', () => {
    const chats = rowsOf([
      card('a', 'pollo', { spawn_group: 'g-1', spawn_order: 1 }),
      card('added', 'pollo'),
      card('b', 'fe1', { spawn_group: 'g-2', spawn_order: 1 }),
      card('c', 'wezdeck', { spawn_group: 'g-2', spawn_order: 2 }),
    ])
    expect(
      chats.map((chat) => chat.sessions.map((row) => row.id)).sort(),
    ).toEqual([
      ['a', 'added'],
      ['b', 'c'],
    ])
  })

  it('one session left is its own row, unless members are still coming', () => {
    const rows = [card('a', 'pollo', { spawn_group: 'g-1', spawn_order: 1 })]
    expect(rowsOf(rows)[0].key).toBe('/pollo/a')
    const [chat] = rowsOf(rows, [pendingGroup('g-1')])
    expect(chat.key).toBe('group:g-1')
    expect(chat.spawn?.pending).toHaveLength(1)
    expect(groupsWithoutRow([pendingGroup('g-1')], rows)).toHaveLength(0)
    expect(groupsWithoutRow([pendingGroup('g-2')], rows)).toHaveLength(1)
  })
})

describe('split proposal', () => {
  const tasks = [
    { key: 'a' },
    { key: 'b', depends_on: ['a'] },
    { key: 'c', depends_on: ['b'] },
    { key: 'd' },
  ] as Array<SpawnTask>

  it('keeps dependencies whole both ways', () => {
    expect(toggleTask(tasks, ['a', 'b', 'c', 'd'], 'a')).toEqual(['d'])
    expect(toggleTask(tasks, ['d'], 'c')).toEqual(['a', 'b', 'c', 'd'])
    expect(toggleTask(tasks, ['a', 'b'], 'b')).toEqual(['a'])
  })

  it('drops a warning once one of its tasks is off', () => {
    const warnings = [{ kind: 'files' as const, keys: ['a', 'b'], what: 'x' }]
    expect(liveWarnings(warnings, ['a', 'b'])).toHaveLength(1)
    expect(liveWarnings(warnings, ['a'])).toHaveLength(0)
  })
})
