// tier: scenario
// covers: web/src/features/composer-file-picker.tsx web/src/features/session-composer-tools.tsx
// covers: web/src/features/composer-images.ts
import { execFileSync } from 'node:child_process'
import { mkdtempSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { chromium, devices } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { approveDevice } from './approve-device'
import { hydrated } from './hydrated'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const attention = process.env.WEZDECK_TEST_ATTENTION ?? ''
const devicesFile = process.env.WEZDECK_TEST_DEVICES ?? ''

const png = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==',
  'base64',
)
const shot = (name: string) => ({ name, mimeType: 'image/png', buffer: png })

/**
 * Android Chrome hands the files over after the page is back in front: the
 * sheet may be closed by then. And a pick may never be handed over: the next
 * tap must open a chooser again, on a new input, one image at a time.
 */
async function latePickArrives(page: Page) {
  const sheet = page.getByTestId('composer-tools')
  const openImages = async () => {
    if (!(await sheet.isVisible()))
      await page.getByTestId('composer-tools-button').click()
    const chooser = page.waitForEvent('filechooser')
    await sheet.getByText('图片', { exact: true }).click()
    return chooser
  }
  const thumbs = page.locator('[data-testid=composer-images] img')

  const late = await openImages()
  expect(late.isMultiple()).toBe(true)
  await sheet.getByRole('button', { name: '关闭' }).click()
  await sheet.waitFor({ state: 'detached' })
  await late.setFiles([shot('a.png'), shot('b.png')])
  await expect.poll(() => thumbs.count()).toBe(2)
  expect(await page.locator('#session-composer').inputValue()).toContain(
    '[图片1] [图片2]',
  )
  const hint = page.getByTestId('composer-pick-waiting')
  expect(await hint.count()).toBe(0)

  await openImages() // never answered
  await hint.waitFor()
  await page.evaluate(() => window.dispatchEvent(new Event('focus')))
  await expect
    .poll(() => hint.innerText(), { timeout: 6_000 })
    .toContain('单张')
  const again = await openImages()
  expect(again.isMultiple()).toBe(false)
  await again.setFiles(shot('c.png'))
  await expect.poll(() => thumbs.count()).toBe(3)
  await sheet.waitFor({ state: 'detached' })
  expect(await hint.count()).toBe(0)
}

describe.runIf(attention && devicesFile)('Picking images on a phone', () => {
  let browser: Browser
  const socket = join(mkdtempSync(join(tmpdir(), 'wd-tmux-')), 'sock')
  const tmux = (...args: Array<string>) =>
    execFileSync('tmux', ['-S', socket, ...args]).toString()

  beforeAll(async () => {
    tmux('new-session', '-d', '-s', 'pick', 'cat')
    writeFileSync(
      attention,
      JSON.stringify({
        entries: {
          'pick-session': {
            session_id: 'pick-session',
            tmux_socket: socket,
            tmux_session: 'pick',
            tmux_pane: tmux('list-panes', '-F', '#{pane_id}').trim(),
            status: 'idle',
            agent_name: 'pick-agent',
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

  it('keeps a pick that arrives after the sheet closed, and recovers from one that never does', async () => {
    const context = await browser.newContext({
      ...devices['Pixel 7'],
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await approveDevice(page)
    await page.goto(`${base}/zh/console/sessions/pick-session`)
    await hydrated(page)
    await latePickArrives(page)
    await context.close()
  }, 60_000)
})
