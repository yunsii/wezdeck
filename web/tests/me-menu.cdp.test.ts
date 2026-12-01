// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/console-me.tsx
import { execFileSync } from 'node:child_process'
import { join } from 'node:path'
import { chromium, devices } from '@playwright/test'
import { expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const devicesFile = process.env.WEZDECK_TEST_DEVICES ?? ''

it.runIf(devicesFile)(
  'approved phone has no empty settings group',
  async () => {
    const browser = await chromium.launch()
    try {
      const context = await browser.newContext({ ...devices['iPhone 13'] })
      const page = await context.newPage()
      await page.goto(`${base}/zh/console/me/writing?remote=1#pair=${token}`)
      await page.locator('[data-me-page=writing]').waitFor()
      await page.getByRole('button', { name: '申请授权' }).click()
      const command = page.locator('code', { hasText: '--approve' })
      await command.waitFor()
      const id = ((await command.textContent()) ?? '').trim().split(' ').at(-1)
      execFileSync(
        join(
          import.meta.dirname,
          '..',
          '..',
          'scripts/dev/install-remote-relay.sh',
        ),
        ['--approve', id ?? ''],
        { env: { ...process.env, WEZDECK_REMOTE_DEVICES: devicesFile } },
      )
      await page.getByRole('button', { name: '重新检查' }).click()
      await page.getByText(/^已获批。/).waitFor()
      await page.goto(`${base}/zh/console/me`)
      await page.locator('[data-me=architecture]').waitFor()
      expect(
        await page
          .locator('ul.me-list')
          .evaluateAll((groups) =>
            groups.every((group) => group.querySelector('li') !== null),
          ),
      ).toBe(true)
      expect(await page.locator('[data-me=diagnostics]').count()).toBe(0)
    } finally {
      await browser.close()
    }
  },
  60_000,
)
