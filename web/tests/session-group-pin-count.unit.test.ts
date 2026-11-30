import { expect, it } from 'vitest'

import { buildChatGroups, promoteSessionPins } from '#/features/session-chats'
import type { SessionCard } from '#/features/console-sessions'

const row = (id: string, pinned_at?: number): SessionCard => ({
  id,
  agent: 'codex',
  name: 'codex',
  window: '',
  cwd: '/r/.worktrees/ux',
  branch: 'dev/ux',
  status: 'idle',
  last_prompt: '',
  ts: 0,
  transcript: true,
  desk_idle_s: 0,
  repo: 'wezdeck',
  repo_root: '/r',
  worktree: '/r/.worktrees/ux',
  pinned_at,
})

it('keeps the group and counts pins when one session remains inside it', () => {
  const [chat] = buildChatGroups([row('pinned', 100), row('remaining')])[0]
    .chats
  const [pinned, ordinary] = promoteSessionPins([chat])
  expect(pinned.sessions.map((session) => session.id)).toEqual(['pinned'])
  expect(ordinary.sessions.map((session) => session.id)).toEqual(['remaining'])
  expect(ordinary.grouped).toBe(true)
  expect(ordinary.pinnedCount).toBe(1)
})
