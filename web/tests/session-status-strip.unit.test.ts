import { describe, expect, it } from 'vitest'

import type { SessionCard } from '#/features/console-sessions'
import { countJumpKinds } from '#/features/session-switcher'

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
  repo: 'a',
  repo_label: 'a',
  repo_root: '/r/a',
  worktree: '/r/a',
  ...over,
})

// The strip's counts are the Alt+j / Alt+l / Alt+k jump targets: every
// session lands in at most one bucket, so the chips never double count.
describe('countJumpKinds', () => {
  it('counts waiting, running (background too) and unseen done once each', () => {
    const counts = countJumpKinds([
      card({ id: 'w1', status: 'waiting' }),
      card({ id: 'w2', status: 'running', waiting_kind: 'permission_prompt' }),
      card({ id: 'r1', status: 'running' }),
      card({ id: 'r2', status: 'running', running_kind: 'background' }),
      card({ id: 'd1', status: 'done' }),
      card({ id: 'i1', status: 'idle' }),
    ])
    expect(counts).toEqual({ waiting: 2, running: 2, done: 1 })
  })

  it('is all zero for an empty list', () => {
    expect(countJumpKinds([])).toEqual({ waiting: 0, running: 0, done: 0 })
  })
})
