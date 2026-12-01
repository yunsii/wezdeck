// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-send.ts web/src/features/chat-pending.tsx web/src/features/chat-thread.tsx
import { execFileSync } from 'node:child_process'
import { mkdirSync, mkdtempSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { chromium } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// A message the host queued (not in the transcript until the agent takes
// it) stays on screen across a switch: the faded bubble used to live in the
// session page's state, which remounts on every switch, so after switching
// away and back the message was nowhere in the web console (2026-11-24).
// remote-test-stack.sh only (throwaway attention / devices files, tmux
// panes made here).
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''
const devicesFile = process.env.WEZDECK_TEST_DEVICES ?? ''
const repo = join(import.meta.dirname, '..', '..')

describe.runIf(attention && devicesFile)(
  'Queued messages across a switch',
  () => {
    let browser: Browser
    const socket = join(mkdtempSync(join(tmpdir(), 'wd-q-')), 'sock')
    const tmux = (...args: Array<string>) =>
      execFileSync('tmux', ['-S', socket, ...args])
        .toString()
        .trim()

    beforeAll(async () => {
      // `cat` under the name claude: opening a session marks it read, which
      // archives the entry, and an archived session stays listed (and
      // writable) only while its pane runs an agent
      const agent = join(dirname(socket), 'claude')
      symlinkSync(execFileSync('which', ['cat']).toString().trim(), agent)
      const entries: Record<string, unknown> = {}
      for (const id of ['q-a', 'q-b']) {
        const cwd = join(dirname(socket), id)
        mkdirSync(cwd)
        tmux(
          'new-session',
          '-d',
          '-s',
          id,
          '-c',
          cwd,
          '-x',
          '100',
          '-y',
          '20',
          agent,
        )
        entries[id] = {
          session_id: id,
          tmux_socket: socket,
          tmux_session: id,
          tmux_pane: tmux('display-message', '-p', '-t', id, '#{pane_id}'),
          status: 'done',
          agent_name: 'claude',
          tmux_window_name: id,
          last_user_prompt: `prompt ${id}`,
          ts: Date.now() - 600_000,
        }
      }
      writeFileSync(attention, JSON.stringify({ entries }))
      writeFileSync(devicesFile, JSON.stringify({ approved: [], pending: [] }))
      browser = await chromium.launch()
    })

    afterAll(async () => {
      await browser.close()
      tmux('kill-server')
    })

    const approve = async (page: Page) => {
      await page.goto(`${base}/zh/console/me/writing?remote=1#pair=${token}`)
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

    it('the faded bubble is still there after switching away and back', async () => {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 720 },
        locale: 'zh-CN',
      })
      const page = await context.newPage()
      await approve(page)
      await page.goto(`${base}/zh/console/sessions/q-a`)
      await page.locator('[data-session=q-b]').waitFor({ timeout: 20_000 })
      const box = page.getByLabel('发给 Agent 的消息')
      await box.click()
      await box.fill('排队中的消息 q-a')
      await page.keyboard.press('Enter')
      const bubble = page.locator('[data-pending]', {
        hasText: '排队中的消息 q-a',
      })
      await bubble.waitFor({ timeout: 15_000 })
      // away and back: the page remounts for each session
      await page.locator('[data-session=q-b]').click()
      await page.waitForURL('**/console/sessions/q-b')
      expect(await page.locator('[data-pending]').count()).toBe(0)
      await page.locator('[data-session=q-a]').click()
      await page.waitForURL('**/console/sessions/q-a')
      await bubble.waitFor({ timeout: 5_000 })
      await context.close()
    }, 90_000)

    // The pane runs `cat` and the entry is idle: no transcript line ever
    // settles the bubble. It used to vanish a minute later, so a message the
    // TUI input can hold a pasted message before the transcript shows it.
    it('an unconfirmed message requires a second action before another paste', async () => {
      const context = await browser.newContext({
        viewport: { width: 1280, height: 720 },
        locale: 'zh-CN',
      })
      const page = await context.newPage()
      // Stay within the relay's signed-write time window after both jumps.
      await page.clock.install({ time: Date.now() - 65_000 })
      await approve(page)
      await page.goto(`${base}/zh/console/sessions/q-b`)
      const box = page.getByLabel('发给 Agent 的消息')
      await box.click()
      await box.fill('不会进 transcript 的消息')
      await page.keyboard.press('Enter')
      const bubble = page.locator('[data-pending]', {
        hasText: '不会进 transcript 的消息',
      })
      await expect
        .poll(() => bubble.getAttribute('data-pending'), { timeout: 15_000 })
        .toBe('queued')
      const notice = page.getByText(
        '会话记录尚未确认，消息可能仍在 Agent 输入框中',
      )
      // under a minute: still only queued
      await page.clock.fastForward(45_000)
      await page.waitForTimeout(1_500)
      expect(await bubble.getAttribute('data-pending')).toBe('queued')
      expect(await notice.count()).toBe(0)
      // past it, agent idle: marked, not dropped
      await page.clock.fastForward(20_000)
      await notice.waitFor({ timeout: 10_000 })
      expect(await bubble.getAttribute('data-pending')).toBe('lost')

      // A missing transcript line does not prove the agent input is empty.
      const pane = () =>
        tmux('capture-pane', '-p', '-t', 'q-b')
          .split('\n')
          .filter((line) => line.includes('不会进 transcript 的消息')).length
      const before = pane()
      expect(before).toBe(2)
      await page.getByRole('button', { name: '重发' }).click()
      expect(pane()).toBe(before)
      await page.getByRole('button', { name: '取消' }).click()
      expect(pane()).toBe(before)
      await page.getByRole('button', { name: '重发' }).click()
      await page.getByRole('button', { name: '仍要重发' }).click()
      await expect.poll(pane, { timeout: 10_000 }).toBe(before + 2)
      await expect
        .poll(() => bubble.getAttribute('data-pending'), { timeout: 10_000 })
        .toBe('queued')
      expect(await notice.count()).toBe(0)
      expect(pane()).toBe(before + 2)

      // 移除: lost again, then gone
      await page.clock.fastForward(65_000)
      await notice.waitFor({ timeout: 10_000 })
      await page.getByRole('button', { name: '移除' }).click()
      await expect.poll(() => bubble.count(), { timeout: 5_000 }).toBe(0)
      await context.close()
    }, 120_000)
  },
)
