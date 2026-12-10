// The wide split's fixture for split-list-stability / split-list-selection:
// a throwaway tmux server with panes for seven sessions (st-short, st-tall,
// st-draft, st-watch, st-g1..g3) written to the stack's attention file, and
// one browser.
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { chromium } from '@playwright/test'
import type { Browser } from '@playwright/test'
import { afterAll, beforeAll } from 'vitest'

export const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
export const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
export const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''

export type LayerInfo = { layerId: string; drawsContent: boolean }

export function stabilityStack() {
  const ctx = {} as { browser: Browser }
  const socket = join(mkdtempSync(join(tmpdir(), 'wd-stab-')), 'sock')
  const tmux = (...args: Array<string>) =>
    execFileSync('tmux', ['-S', socket, ...args])
      .toString()
      .trim()

  beforeAll(async () => {
    const now = Date.now()
    const entries: Record<string, unknown> = {}
    const specs = [
      {
        id: 'st-short',
        cwd: 'repo-a/a1',
        cmd: 'sh -c "seq 1 5; exec cat"',
        prompt: '短会话提示',
        title: '短会话',
      },
      {
        id: 'st-tall',
        cwd: 'repo-a/a2',
        cmd: 'sh -c "seq 1 400; exec cat"',
        prompt: '长会话提示',
        title: '长会话',
      },
      {
        id: 'st-draft',
        cwd: 'repo-a/a3',
        cmd: 'sh -c "seq 1 5; exec cat"',
        prompt: '草稿会话提示',
        title: '草稿会话',
      },
      {
        id: 'st-watch',
        cwd: 'repo-a/a4',
        cmd: 'sh -c "seq 1 5; exec cat"',
        prompt: '观察行提示',
        title: '观察行',
      },
      {
        id: 'st-g1',
        cwd: 'repo-b/a0-grp',
        cmd: 'sh -c "seq 1 5; exec cat"',
        prompt: '分组一提示',
        title: '分组一',
      },
      {
        id: 'st-g2',
        cwd: 'repo-b/a0-grp',
        cmd: 'sh -c "seq 1 5; exec cat"',
        prompt: '',
        title: '',
      },
      {
        id: 'st-g3',
        cwd: 'repo-b/a0-grp',
        cmd: 'sh -c "seq 1 5; exec cat"',
        prompt: '分组三提示',
        title: '分组三',
      },
      ...Array.from({ length: 8 }, (_, i) => ({
        id: `st-pad-${i}`,
        cwd: `repo-c/p-${i}`,
        cmd: 'sh -c "seq 1 5; exec cat"',
        prompt: `填充会话 ${i}`,
        title: `填充 ${i}`,
      })),
    ]
    specs.forEach((s, idx) => {
      const cwd = join(dirname(socket), s.cwd)
      mkdirSync(cwd, { recursive: true })
      tmux(
        'new-session',
        '-d',
        '-s',
        s.id,
        '-c',
        cwd,
        '-x',
        '100',
        '-y',
        '120',
        s.cmd,
      )
      entries[s.id] = {
        session_id: s.id,
        tmux_socket: socket,
        tmux_session: s.id,
        tmux_pane: tmux('display-message', '-p', '-t', s.id, '#{pane_id}'),
        status: s.id === 'st-g1' ? 'running' : 'idle',
        agent_name: 'claude',
        tmux_window_name: s.id,
        session_title: s.title || undefined,
        last_user_prompt: s.prompt,
        ts: now - 3600_000 * (idx + 2),
        turn_started: s.id === 'st-g1' ? now - 30_000 : undefined,
      }
    })
    writeFileSync(attention, JSON.stringify({ entries }))
    ctx.browser = await chromium.launch()
  })

  afterAll(async () => {
    await ctx.browser.close()
    tmux('kill-server')
  })
  return ctx
}
