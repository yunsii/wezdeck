// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/lib/input-provenance.ts web/src/lib/web-input-metrics.ts
// covers: web/src/features/message-composer.tsx web/src/features/me-input-metrics.tsx
// covers: native/wezdeck-host/web_input_metrics.go
import { execFileSync } from 'node:child_process'
import { mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, devices } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''
const devicesFile = process.env.WEZDECK_TEST_DEVICES ?? ''
const metricsFile = process.env.WEZDECK_TEST_INPUT_METRICS ?? ''
const repo = join(import.meta.dirname, '..', '..')
const onePixel =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg=='

describe.runIf(attention && devicesFile && metricsFile)(
  'Phone input provenance',
  () => {
    const socket = join(mkdtempSync(join(tmpdir(), 'wd-input-')), 'sock')
    const tmux = (...args: Array<string>) =>
      execFileSync('tmux', ['-S', socket, ...args])
        .toString()
        .trim()
    let browser: Awaited<ReturnType<typeof chromium.launch>>

    beforeAll(async () => {
      const bin = mkdtempSync(join(tmpdir(), 'wd-input-bin-'))
      symlinkSync(
        execFileSync('which', ['cat']).toString().trim(),
        join(bin, 'claude'),
      )
      tmux(
        'new-session',
        '-d',
        '-s',
        'input-demo',
        '-x',
        '100',
        '-y',
        '20',
        join(bin, 'claude'),
      )
      writeFileSync(
        attention,
        JSON.stringify({
          entries: {
            'input-demo': {
              session_id: 'input-demo',
              tmux_socket: socket,
              tmux_session: 'input-demo',
              tmux_pane: tmux(
                'display-message',
                '-p',
                '-t',
                'input-demo',
                '#{pane_id}',
              ),
              status: 'done',
              agent_name: 'claude',
              last_user_prompt: '手机输入统计',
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
      tmux('kill-server')
    })

    it('reports typed text, pasted text and pasted image once for an approved phone', async () => {
      const context = await browser.newContext({
        ...devices['iPhone 13'],
        locale: 'zh-CN',
        permissions: ['clipboard-read', 'clipboard-write'],
      })
      const page = await context.newPage()
      await page.goto(`${base}/zh/console/me/writing?remote=1#pair=${token}`)
      await page.getByRole('button', { name: '申请授权' }).click()
      const command = page.locator('code', { hasText: '--approve' })
      await command.waitFor({ timeout: 20_000 })
      const deviceId = ((await command.textContent()) ?? '')
        .trim()
        .split(' ')
        .at(-1)
      execFileSync(
        join(repo, 'scripts/dev/install-remote-relay.sh'),
        ['--approve', deviceId ?? ''],
        {
          env: { ...process.env, WEZDECK_REMOTE_DEVICES: devicesFile },
        },
      )
      await page.getByRole('button', { name: '重新检查' }).click()
      await page.getByText(/^已获批。/).waitFor({ timeout: 15_000 })
      await page.goto(`${base}/zh/console/sessions/input-demo?remote=1`)
      const box = page.getByLabel('发给 Agent 的消息')
      await box.waitFor({ timeout: 15_000 })
      await box.click()
      await page.keyboard.type('abc')
      await page.evaluate(async () => navigator.clipboard.writeText('paste'))
      await page.keyboard.press('ControlOrMeta+V')
      await expect.poll(() => box.inputValue()).toBe('abcpaste')
      await box.evaluate((node, png) => {
        const bytes = Uint8Array.from(atob(png), (char) => char.charCodeAt(0))
        const transfer = new DataTransfer()
        transfer.items.add(new File([bytes], 'shot.png', { type: 'image/png' }))
        node.dispatchEvent(
          new ClipboardEvent('paste', {
            bubbles: true,
            cancelable: true,
            clipboardData: transfer,
          }),
        )
      }, onePixel)
      await page.getByTestId('composer-images').waitFor()
      await page.getByRole('button', { name: '发送', exact: true }).click()
      const ownRows = () => {
        try {
          return readFileSync(metricsFile, 'utf8')
            .trim()
            .split('\n')
            .map((line) => JSON.parse(line) as Record<string, unknown>)
            .filter((row) => row.device === deviceId)
        } catch {
          return []
        }
      }
      await expect.poll(() => ownRows().length, { timeout: 25_000 }).toBe(1)
      const row = ownRows()[0]
      expect(row).toMatchObject({
        device: deviceId,
        form_factor: 'mobile',
        scope: 'session',
        direct_chars: 3,
        pasted_chars: 5,
        pasted_images: 1,
        submissions: 1,
      })
      expect(JSON.stringify(row)).not.toContain('abcpaste')
      await page.goto(`${base}/zh/console/me/habits?remote=1`)
      const panel = page.getByTestId('web-input-metrics')
      await panel.waitFor({ timeout: 15_000 })
      await expect.poll(() => panel.innerText()).toContain('网页直接输入')
      expect(await panel.innerText()).toContain('网页粘贴文字')
      expect(await panel.innerText()).toContain('网页粘贴图片')
      for (const width of [390, 320]) {
        await page.setViewportSize({ width, height: 844 })
        expect(
          await page.evaluate(
            () => document.documentElement.scrollWidth <= innerWidth,
          ),
        ).toBe(true)
      }
      if (process.env.WEZDECK_INPUT_METRICS_SCREENSHOT)
        await page.screenshot({
          path: process.env.WEZDECK_INPUT_METRICS_SCREENSHOT,
          fullPage: true,
        })
      await context.close()
    }, 60_000)
  },
)
