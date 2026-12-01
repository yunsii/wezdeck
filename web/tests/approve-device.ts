import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import type { Page } from '@playwright/test'

import { hydrated } from './hydrated'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const devicesFile = process.env.WEZDECK_TEST_DEVICES ?? ''
const room = process.env.WEZDECK_REMOTE_ROOM ?? ''
const repo = join(import.meta.dirname, '..', '..')

/**
 * Pair this browser with the test relay and approve it for writes: 我的 ›
 * 写入 › 申请授权, then `install-remote-relay.sh --approve <id>` (which waits
 * for the request to land), then 重新检查. The shared copy of what ~20 cdp
 * files still inline; move a file onto it when touching its approval.
 */
export async function approveDevice(page: Page) {
  const roomQuery = room ? `&room=${room}` : ''
  await page.goto(
    `${base}/zh/console/me/writing?remote=1${roomQuery}#pair=${token}`,
  )
  await hydrated(page)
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
