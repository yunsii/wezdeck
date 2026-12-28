// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-inbox-menu.tsx web/src/features/session-inbox.ts
// covers: web/src/features/session-list.tsx web/src/features/session-row-menu.tsx
// covers: web/src/features/session-view-groups.ts web/src/features/sunk-mark.tsx
// covers: native/wezdeck-host/session_inbox.go
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, devices } from '@playwright/test'
import type { Browser } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { showHandled } from './list-fold'

// A session row's menu (long press here; right click / Shift+F10 elsewhere)
// carries the 收件箱 actions (session-inbox-menu.tsx): 置底, 标星, 稍后 and 处理完
// land in the host's session store (session_inbox.go) and leave the agent's
// attention entry alone.
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''
const devicesFile = process.env.WEZDECK_TEST_DEVICES ?? ''
const sessionsFile =
  process.env.WEZDECK_TEST_SESSIONS ?? `${attention}.sessions.json`
const repo = join(import.meta.dirname, '..', '..')

describe.runIf(attention && devicesFile)(
  '收件箱 actions in the row menu',
  () => {
    let browser: Browser
    const socket = join(mkdtempSync(join(tmpdir(), 'wd-clear-')), 'sock')
    const tmux = (...args: Array<string>) =>
      execFileSync('tmux', ['-S', socket, ...args])
        .toString()
        .trim()

    const started = Date.now()
    const entry = (id: string, ts: number) => ({
      session_id: id,
      tmux_socket: socket,
      tmux_session: id,
      tmux_pane: tmux('display-message', '-p', '-t', id, '#{pane_id}'),
      status: 'done',
      agent_name: 'claude',
      tmux_window_name: id,
      ts,
    })
    const writeEntries = (ts: number) =>
      writeFileSync(
        attention,
        JSON.stringify({
          entries: {
            'clear-me': entry('clear-me', ts),
            older: entry('older', started - 3_600_000),
          },
        }),
      )

    beforeAll(async () => {
      // each in its own directory: one directory would make them one group
      for (const id of ['clear-me', 'older']) {
        const dir = mkdtempSync(join(tmpdir(), `wd-${id}-`))
        const size = ['-x', '100', '-y', '20']
        tmux('new-session', '-d', '-s', id, '-c', dir, ...size, 'cat')
      }
      writeEntries(Date.now())
      writeFileSync(devicesFile, JSON.stringify({ approved: [], pending: [] }))
      browser = await chromium.launch()
    })

    afterAll(async () => {
      await browser.close()
      tmux('kill-server')
    })

    it('置底 through a new event, 标星, 稍后 3 小时, then 处理完', async () => {
      const context = await browser.newContext({
        ...devices['iPhone 13'],
        locale: 'zh-CN',
      })
      const page = await context.newPage()
      await showHandled(page)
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

      const inbox = () => {
        const store = JSON.parse(readFileSync(sessionsFile, 'utf8')) as {
          sessions: Partial<Record<string, { inbox?: Record<string, unknown> }>>
          by_agent: Partial<Record<string, string>>
        }
        return store.sessions[store.by_agent['clear-me'] ?? '']?.inbox ?? {}
      }
      await page.goto(`${base}/zh/console/sessions`)
      const row = page.locator('[data-session=clear-me]').first()
      await row.waitFor({ timeout: 15_000 })
      const cdp = await context.newCDPSession(page)
      // a held touch: the row arms the list's menu, which opens after 500 ms
      const menu = async (testId: string) => {
        const box = await row.boundingBox()
        if (!box) throw new Error('row has no box')
        const point = { x: box.x + box.width / 2, y: box.y + box.height / 2 }
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchStart',
          touchPoints: [point],
        })
        const item = page.getByTestId(testId)
        await item.waitFor({ timeout: 5_000 })
        await cdp.send('Input.dispatchTouchEvent', {
          type: 'touchEnd',
          touchPoints: [],
        })
        return item
      }

      const order = () =>
        page
          .locator('[data-list-section=active] li:not([data-leaving])')
          .locator('[data-session]')
          .evaluateAll((links) =>
            links.map((link) => link.getAttribute('data-session')),
          )
      const wait = { timeout: 15_000 }
      await expect.poll(order, wait).toEqual(['clear-me', 'older'])
      await (await menu('inbox-sink')).click()
      await expect.poll(() => inbox().sunk, wait).toBe(true)
      await expect.poll(order, wait).toEqual(['older', 'clear-me'])
      await page.getByTestId('row-sunk').waitFor(wait)
      // a newer finished turn does not lift it
      const next = Date.now()
      writeEntries(next)
      await expect.poll(() => inbox().event_at, wait).toBe(next)
      await page.reload()
      await row.waitFor(wait)
      await expect.poll(order, wait).toEqual(['older', 'clear-me'])
      await page.waitForTimeout(1_000)
      await (await menu('inbox-sink')).click()
      await expect.poll(() => Boolean(inbox().sunk), wait).toBe(false)
      await expect.poll(order, wait).toEqual(['clear-me', 'older'])

      await page.waitForTimeout(2_000)
      await (await menu('inbox-star')).click()
      await expect.poll(() => inbox().starred, { timeout: 10_000 }).toBe(true)
      // the row shows the star on its bottom line
      await page.getByTestId('session-star-mark').waitFor({ timeout: 10_000 })

      await page.waitForTimeout(2_000)
      await (await menu('inbox-snooze')).click()
      await page.getByTestId('inbox-snooze-3h').click()
      await expect
        .poll(() => Number(inbox().snooze_until ?? 0), { timeout: 10_000 })
        .toBeGreaterThan(Date.now() + 2.5 * 3_600_000)

      // the row says until when
      await page.getByTestId('session-inbox-tag').waitFor({ timeout: 10_000 })
      // 处理完 clears the snooze and the star; attention.json is untouched
      await page.waitForTimeout(2_000)
      await (await menu('inbox-archive')).click()
      await expect
        .poll(
          () => {
            const box = inbox()
            return {
              archived: Number(box.archived_at ?? 0) > 0,
              snoozed: Boolean(box.snooze_until),
              starred: Boolean(box.starred),
            }
          },
          { timeout: 10_000 },
        )
        .toEqual({ archived: true, snoozed: false, starred: false })
      const doc = JSON.parse(readFileSync(attention, 'utf8')) as {
        entries?: Record<string, unknown>
      }
      expect(Object.keys(doc.entries ?? {})).toContain('clear-me')
      await context.close()
    }, 90_000)
  },
)
