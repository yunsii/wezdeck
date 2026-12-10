// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-inbox.ts web/src/features/session-while-shown.ts
// covers: web/src/features/session-views.ts web/src/features/session-view-groups.ts
// covers: native/wezdeck-host/session_inbox.go
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// 收件箱 as mail: a finished session opened for a moment is read — dimmed,
// still in the inbox — and the agent's state is left alone (the old seen-ack
// cleared it from attention.json, and the row left the inbox). The record is
// the host's, so another page and a reload show the same inbox.
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''
const devicesFile = process.env.WEZDECK_TEST_DEVICES ?? ''
const sessionsFile =
  process.env.WEZDECK_TEST_SESSIONS ?? `${attention}.sessions.json`
const repo = join(import.meta.dirname, '..', '..')
const room = process.env.WEZDECK_REMOTE_ROOM ?? ''
const roomQuery = room ? `&room=${room}` : ''

const live = () =>
  Object.keys(
    (JSON.parse(readFileSync(attention, 'utf8')) as { entries: object })
      .entries,
  )

describe.runIf(attention && devicesFile)('Read on the web', () => {
  let browser: Browser
  const socket = join(mkdtempSync(join(tmpdir(), 'wd-tmux-')), 'sock')
  const tmux = (...args: Array<string>) =>
    execFileSync('tmux', ['-S', socket, ...args]).toString()

  beforeAll(async () => {
    // two directories: two rows, not one worktree group
    const dirs = [0, 1].map(() => mkdtempSync(join(tmpdir(), 'wd-seen-')))
    tmux(
      'new-session',
      '-d',
      '-s',
      'seen',
      '-x',
      '100',
      '-y',
      '20',
      '-c',
      dirs[0] ?? '',
      'cat',
    )
    tmux('split-window', '-t', 'seen', '-c', dirs[1] ?? '', 'cat')
    const panes = tmux('list-panes', '-t', 'seen', '-F', '#{pane_id}')
      .trim()
      .split('\n')
    const entry = (id: string, pane: string, status: string) => ({
      session_id: id,
      tmux_socket: socket,
      tmux_session: 'seen',
      tmux_pane: pane,
      status,
      agent_name: id,
      ts: Date.now() - 5_000,
    })
    writeFileSync(
      attention,
      JSON.stringify({
        entries: {
          'done-session': entry('done-session', panes[0] ?? '', 'done'),
          'waiting-session': entry(
            'waiting-session',
            panes[1] ?? '',
            'waiting',
          ),
        },
      }),
    )
    writeFileSync(devicesFile, JSON.stringify({ approved: [], pending: [] }))
    browser = await chromium.launch()
  })

  afterAll(async () => {
    await browser.close()
    tmux('kill-server')
  })

  const approve = async (page: Page) => {
    await page.goto(
      `${base}/zh/console/me/writing?remote=1${roomQuery}#pair=${token}`,
    )
    await page.locator('main[data-remote-mode]').waitFor({ timeout: 20_000 })
    await page.getByRole('button', { name: '申请授权' }).click()
    const command = page.locator('code', { hasText: '--approve' })
    await command.waitFor({ timeout: 20_000 })
    const id = ((await command.textContent()) ?? '').trim().split(' ').at(-1)
    execFileSync(
      join(repo, 'scripts/dev/install-remote-relay.sh'),
      ['--approve', id ?? ''],
      { env: { ...process.env, WEZDECK_REMOTE_DEVICES: devicesFile } },
    )
    await page.getByRole('button', { name: '重新检查' }).click()
    await page.getByText(/^已获批。/).waitFor({ timeout: 15_000 })
  }

  const inbox = (id: string) => {
    const store = JSON.parse(readFileSync(sessionsFile, 'utf8')) as {
      sessions: Partial<Record<string, { inbox?: { read_at?: number } }>>
      by_agent: Partial<Record<string, string>>
    }
    return store.sessions[store.by_agent[id] ?? '']?.inbox ?? {}
  }
  // the inbox rows a fresh page shows: id → dimmed (read)
  const inboxRows = async (page: Page) => {
    const list = page.locator(
      '[data-testid=session-chats] [data-list-section=pending]',
    )
    await list.waitFor({ timeout: 15_000 })
    await page
      .locator('[data-session=waiting-session]')
      .first()
      .waitFor({ timeout: 15_000 })
    return list.evaluate((root) =>
      Object.fromEntries(
        [...root.querySelectorAll<HTMLElement>('[data-session]')].map((row) => [
          row.dataset.session,
          Boolean(row.closest('[data-handled]')),
        ]),
      ),
    )
  }

  it('a finished session read stays in 收件箱, dimmed, on every page and after a reload', async () => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 720 },
      locale: 'zh-CN',
    })
    await context.addInitScript(() =>
      localStorage.setItem('wezdeck.session-view', 'inbox'),
    )
    const page = await context.newPage()
    await approve(page)
    await page.goto(`${base}/zh/console/sessions`)
    expect(await inboxRows(page)).toEqual({
      'done-session': false,
      'waiting-session': false,
    })

    await page.goto(`${base}/zh/console/sessions/done-session`)
    await page.getByLabel('发给 Agent 的消息').waitFor({ timeout: 15_000 })
    await expect
      .poll(() => Boolean(inbox('done-session').read_at), { timeout: 10_000 })
      .toBe(true)
    // the agent's state is not touched
    expect(live()).toEqual(
      expect.arrayContaining(['done-session', 'waiting-session']),
    )

    // another page, then a reload of it: the same inbox
    // (the first paint may be the page's cached list: wait for the read)
    const other = await context.newPage()
    await other.goto(`${base}/zh/console/sessions`)
    await expect
      .poll(() => inboxRows(other), { timeout: 15_000 })
      .toEqual({ 'done-session': true, 'waiting-session': false })
    await other.reload()
    await expect
      .poll(() => inboxRows(other), { timeout: 15_000 })
      .toEqual({ 'done-session': true, 'waiting-session': false })
    await context.close()
  })
})
