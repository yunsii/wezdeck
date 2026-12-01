// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-composer.tsx
import { execFileSync } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''
const devicesFile = process.env.WEZDECK_TEST_DEVICES ?? ''
const room = process.env.WEZDECK_REMOTE_ROOM ?? ''
const roomQuery = room ? `&room=${room}` : ''
const repo = join(import.meta.dirname, '..', '..')

describe.runIf(attention && devicesFile)('Session send timing hint', () => {
  const socket = join(mkdtempSync(join(tmpdir(), 'wd-tmux-')), 'sock')
  const sessionId = `timing-${randomUUID()}`
  let browser: Awaited<ReturnType<typeof chromium.launch>>

  beforeAll(async () => {
    const tmux = (...args: Array<string>) =>
      execFileSync('tmux', ['-S', socket, ...args]).toString()
    tmux('new-session', '-d', '-s', 'timing', 'cat')
    const pane = tmux(
      'display-message',
      '-p',
      '-t',
      'timing',
      '#{pane_id}',
    ).trim()
    writeFileSync(
      attention,
      JSON.stringify({
        entries: {
          [sessionId]: {
            session_id: sessionId,
            tmux_socket: socket,
            tmux_session: 'timing',
            tmux_pane: pane,
            status: 'done',
            agent_name: 'test-agent',
            ts: Date.now(),
          },
        },
      }),
    )
    writeFileSync(devicesFile, JSON.stringify({ approved: [], pending: [] }))
    browser = await chromium.launch()
  })

  afterAll(async () => {
    await browser.close()
    execFileSync('tmux', ['-S', socket, 'kill-server'])
  })

  it('dismisses the hint without changing the selected timing', async () => {
    const page = await browser.newPage({ locale: 'zh-CN' })
    try {
      await page.goto(
        `${base}/zh/console/me/writing?remote=1${roomQuery}#pair=${token}`,
      )
      await page.getByRole('button', { name: '申请授权' }).click()
      const command = page.locator('code', { hasText: '--approve' })
      await command.waitFor()
      const id = ((await command.textContent()) ?? '').trim().split(' ').at(-1)
      execFileSync(
        join(repo, 'scripts/dev/install-remote-relay.sh'),
        ['--approve', id ?? ''],
        { env: { ...process.env, WEZDECK_REMOTE_DEVICES: devicesFile } },
      )
      await page.getByRole('button', { name: '重新检查' }).click()
      await page.getByText(/^已获批。/).waitFor()
      await page.goto(`${base}/zh/console/sessions/${sessionId}`)
      await page.getByTestId('composer-tools-button').click()
      await page.getByTestId('send-timing-button').click()
      await page.getByLabel('发送时机').getByText('本轮完成后自动发送').click()

      const hint = page.getByRole('button', { name: '本轮完成后发送' })
      await hint.click()
      await expect.poll(() => hint.count()).toBe(0)
      await page.getByTestId('composer-tools-button').click()
      await expect
        .poll(() => page.getByTestId('send-timing-button').textContent())
        .toContain('本轮完成后自动发送')
      await page.keyboard.press('Escape')

      await page.locator('#session-composer').fill('queued timing')
      await page.locator('#session-composer').press('Control+Enter')
      await page.locator('[data-pending="deferred"]').waitFor()
      await page.getByRole('button', { name: '发送时机' }).click()
      await page
        .getByTestId('pending-send-timing')
        .getByText('完成后等我确认')
        .click()
      await page.getByRole('button', { name: '发送时机' }).click()
      await expect
        .poll(() =>
          page
            .getByTestId('pending-send-timing')
            .locator('input:checked')
            .inputValue(),
        )
        .toBe('after_review')
    } finally {
      await page.close()
    }
  })
})
