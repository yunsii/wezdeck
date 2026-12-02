import { describe, expect, it } from 'vitest'

import {
  RECENT_MS,
  buildSessionTree,
  inRunning,
  isWorkstation,
  nextAfter,
  nextInCycle,
  workstationLabel,
} from '#/features/session-order'
import type { SessionCard } from '#/features/console-sessions'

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
  ...over,
})

describe('session order follows visits, not output', () => {
  const rows = [
    card({
      id: 'a',
      repo: 'alpha',
      repo_root: '/r/a',
      worktree: '/r/a',
      visited: 100,
      ts: 9_000,
    }),
    card({
      id: 'b',
      repo: 'beta',
      repo_root: '/r/b',
      worktree: '/r/b',
      visited: 200,
      ts: 1,
    }),
    card({
      id: 'c',
      repo: 'gamma',
      repo_root: '/r/c',
      worktree: '/r/c',
      ts: 99_999,
    }),
  ]
  const order = (tree: ReturnType<typeof buildSessionTree>) =>
    tree.map((repo) => repo.label)

  it('latest desk visit first; never-visited sink, by name', () => {
    expect(order(buildSessionTree(rows))).toEqual(['beta', 'alpha', 'gamma'])
  })
  it('a new turn (ts) does not move a row', () => {
    const busier = rows.map((row) => ({ ...row, ts: row.ts + 1_000_000 }))
    busier[0] = { ...busier[0], ts: 10 ** 12 }
    expect(order(buildSessionTree(busier))).toEqual(['beta', 'alpha', 'gamma'])
  })
  it('a visit from the phone counts', () => {
    expect(order(buildSessionTree(rows, { '/r/c': 300 }))).toEqual([
      'gamma',
      'beta',
      'alpha',
    ])
  })
  it('within a worktree: orders all panes by index before unbound sessions', () => {
    const tree = buildSessionTree([
      card({ id: 'lower-right', worktree: '/r/a', pane_index: 3 }),
      card({ id: 'transcript', worktree: '/r/a' }),
      card({ id: 'upper-right', worktree: '/r/a', pane_index: 2 }),
      card({ id: 'left', worktree: '/r/a', tmux_pane: '%10' }),
    ])
    expect(tree[0].worktrees[0].rows.map((row) => row.id)).toEqual([
      'left',
      'upper-right',
      'lower-right',
      'transcript',
    ])
  })
})

describe('Alt+j style cycling', () => {
  it('goes to the next one after the current, wrapping', () => {
    expect(nextInCycle(['a', 'b', 'c'], 'b')).toBe('c')
    expect(nextInCycle(['a', 'b', 'c'], 'c')).toBe('a')
    expect(nextInCycle(['a', 'b', 'c'], 'a', -1)).toBe('c')
  })
  it('from a session outside the set: the first (or last going back)', () => {
    expect(nextInCycle(['a', 'b'], 'z')).toBe('a')
    expect(nextInCycle(['a', 'b'], 'z', -1)).toBe('b')
  })
  it('nothing else to go to: silent, like Alt+j with none waiting', () => {
    expect(nextInCycle([], 'a')).toBeUndefined()
    expect(nextInCycle(['a'], 'a')).toBeUndefined()
  })
})

describe('repo names follow the desk aliases', () => {
  it('the repo and its main checkout show the alias; other worktrees keep theirs', () => {
    const tree = buildSessionTree([
      card({
        id: 'm',
        repo: 'wezterm-config',
        repo_label: 'wezdeck',
        repo_root: '/g/wezterm-config',
        worktree: '/g/wezterm-config',
        cwd: '/g/wezterm-config',
      }),
      card({
        id: 'w',
        repo: 'wezterm-config',
        repo_label: 'wezdeck',
        repo_root: '/g/wezterm-config',
        worktree: '/g/wt/dev-ui',
        cwd: '/g/wt/dev-ui',
      }),
    ])
    expect(tree).toHaveLength(1)
    expect(tree[0]?.label).toBe('wezdeck')
    // a pre-2026-11-25 dev-ui directory reads as the bare direction
    expect(tree[0]?.worktrees.map((wt) => wt.label).sort()).toEqual([
      'ui',
      'wezdeck',
    ])
  })

  it('no alias: the basename as before', () => {
    const tree = buildSessionTree([
      card({ id: 'a', repo: 'fe1', repo_root: '/g/fe1', worktree: '/g/fe1' }),
    ])
    expect(tree[0]?.label).toBe('fe1')
  })
})

describe('inRunning (运行中)', () => {
  const now = 10_000_000
  it('mid-turn and background-only are both running (not finished)', () => {
    expect(inRunning(card({ status: 'running', ts: 0 }), now)).toBe(true)
    expect(
      inRunning(
        card({ status: 'running', running_kind: 'background', ts: 0 }),
        now,
      ),
    ).toBe(true)
  })
  it('keeps a turn that ended under RECENT_MS ago, then lets it go', () => {
    expect(inRunning(card({ status: 'idle', ts: now - 1_000 }), now)).toBe(true)
    expect(
      inRunning(card({ status: 'idle', ts: now - RECENT_MS - 1 }), now),
    ).toBe(false)
  })
  it('waiting on you is never running, however recent', () => {
    expect(inRunning(card({ status: 'waiting', ts: now }), now)).toBe(false)
    expect(
      inRunning(
        card({ status: 'running', waiting_kind: 'question', ts: now }),
        now,
      ),
    ).toBe(false)
  })
})

describe('workstations show their direction and purpose', () => {
  it('drops the old dev- prefix, keeps other names', () => {
    expect(workstationLabel('dev-ux')).toBe('ux')
    expect(workstationLabel('ux')).toBe('ux')
    expect(workstationLabel('dev-')).toBe('dev-')
    expect(workstationLabel('devtools')).toBe('devtools')
    expect(workstationLabel('ticket-req-1')).toBe('ticket-req-1')
  })

  it('carries the branch description of any session in the worktree', () => {
    const tree = buildSessionTree([
      card({
        id: 'a',
        repo: 'r',
        repo_root: '/r',
        worktree: '/wt/ux',
        cwd: '/wt/ux',
      }),
      card({
        id: 'b',
        repo: 'r',
        repo_root: '/r',
        worktree: '/wt/ux',
        cwd: '/wt/ux',
        worktree_description: '网页控制台体验',
      }),
      card({
        id: 'c',
        repo: 'r',
        repo_root: '/r',
        worktree: '/wt/ci',
        cwd: '/wt/ci',
      }),
    ])
    const byLabel = Object.fromEntries(
      tree[0].worktrees.map((wt) => [wt.label, wt.description]),
    )
    expect(byLabel).toEqual({ ux: '网页控制台体验', ci: '' })
  })
})

describe('which groups can carry a purpose', () => {
  const at = (worktree: string) =>
    card({ repo_root: '/g/repo', worktree, cwd: worktree })
  it('a linked worktree is a workstation', () => {
    expect(isWorkstation(at('/g/wt/repo/ux'))).toBe(true)
    expect(isWorkstation(at('/g/wt/repo/dev-ux'))).toBe(true)
  })
  it('the primary checkout, tickets and OpenClaw worktrees are not', () => {
    expect(isWorkstation(at('/g/repo'))).toBe(false)
    expect(isWorkstation(at('/g/wt/repo/ticket-req-1'))).toBe(false)
    expect(isWorkstation(at('/g/wt/repo/claw-task-x'))).toBe(false)
    expect(isWorkstation(card({ cwd: '/tmp/x' }))).toBe(false)
  })
})

describe('nextAfter', () => {
  const order = ['a', 'b', 'c', 'd', 'e']
  const running = (id: string) => id === 'b' || id === 'd'

  it('walks down the fixed order from the focus, even when the focus is another kind', () => {
    expect(nextAfter(order, running, 'c')).toBe('d')
    expect(nextAfter(order, running, 'a')).toBe('b')
    expect(nextAfter(order, running, 'd')).toBe('b')
    expect(nextAfter(order, running, 'e')).toBe('b')
  })

  it('walks up with a negative step', () => {
    expect(nextAfter(order, running, 'c', -1)).toBe('b')
    expect(nextAfter(order, running, 'b', -1)).toBe('d')
  })

  it('starts at the top (or bottom) when the focus is not in the list', () => {
    expect(nextAfter(order, running, '')).toBe('b')
    expect(nextAfter(order, running, 'zz', -1)).toBe('d')
  })

  it('inclusive lets the focus answer (a phone cycle starting on screen)', () => {
    expect(nextAfter(order, running, 'b', 1, true)).toBe('b')
    expect(nextAfter(order, running, 'c', 1, true)).toBe('d')
  })

  it('a lone match returns to itself only when inclusive, nothing on an empty match', () => {
    const only = (id: string) => id === 'c'
    expect(nextAfter(order, only, 'c')).toBeUndefined()
    expect(nextAfter(order, only, 'c', 1, true)).toBe('c')
    expect(nextAfter(order, () => false, 'a')).toBeUndefined()
    expect(nextAfter([], running, 'a')).toBeUndefined()
  })
})
