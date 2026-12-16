// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/session-new.tsx web/src/features/ticket-new.tsx
// covers: web/src/features/session-list.tsx web/src/features/ticket-search.tsx
// covers: web/src/lib/push-client.ts web/src/features/device-state.ts
import { execFileSync } from 'node:child_process'
import { writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { chromium } from '@playwright/test'
import type { Page } from '@playwright/test'
import { describe, expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const devices = process.env.WEZDECK_TEST_DEVICES ?? ''
const repo = join(import.meta.dirname, '..', '..')
const writing = `${base}/zh/console/me/writing`

async function toolbarPositions(page: Page, approved: boolean) {
  const positions = []
  for (const width of [390, 1280]) {
    await page.setViewportSize({ width, height: 900 })
    for (const { route, button, selector } of [
      {
        route: 'sessions',
        button: 'new-session',
        selector: '[data-testid=chat-search]',
      },
      {
        route: 'collab',
        button: 'new-ticket',
        selector: 'a[aria-label="工单动态"]',
      },
    ]) {
      await page.goto(`${base}/zh/console/${route}`)
      await page.locator('main[data-remote-mode]').waitFor()
      const create = page.getByTestId(button)
      await create.waitFor({
        state: approved || route === 'sessions' ? 'visible' : 'hidden',
      })
      if (!approved && route === 'sessions')
        expect(await create.isDisabled()).toBe(true)
      if (!approved && route === 'collab') {
        await page.keyboard.press('n')
        expect(await page.getByTestId('new-ticket-sheet').count()).toBe(0)
      }
      const neighbor = page.locator(selector).filter({ visible: true }).first()
      await neighbor.waitFor()
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      positions.push({ route, width, rect: await neighbor.boundingBox() })
      if (route === 'sessions') {
        await neighbor.click()
        await page.getByTestId('global-session-search-input').waitFor()
        await page.keyboard.press('Escape')
        continue
      }
      const search = page.locator('input[data-search]:visible').first()
      if (await search.isVisible()) {
        await search.focus()
        const field = await search.evaluate((input) => ({
          focused: document.activeElement === input,
          fields: input.closest('label')?.querySelectorAll('[data-text-field]')
            .length,
          wrapperEdge: input.closest('label')?.hasAttribute('data-text-field'),
          radius: parseFloat(getComputedStyle(input).borderTopLeftRadius),
        }))
        expect(field).toMatchObject({
          focused: true,
          fields: 1,
          wrapperEdge: false,
        })
        expect(field.radius).toBeGreaterThan(0)
      }
    }
  }
  return positions
}

describe.runIf(devices)('Create toolbar layout', () => {
  it('keeps adjacent controls in place when creation becomes available', async () => {
    writeFileSync(devices, JSON.stringify({ approved: [], pending: [] }))
    const browser = await chromium.launch()
    try {
      const page = await browser.newPage({ locale: 'zh-CN' })
      await page.goto(`${writing}?remote=1#pair=${token}`)
      await page.locator('main[data-remote-mode]').waitFor()
      const before = await toolbarPositions(page, false)

      // looking asks for nothing: the wide 我的 menu reads the push status,
      // which once made a device key, and the next load registered it
      const request = page.getByRole('button', { name: '申请授权' })
      const pushRead = page.waitForResponse(/\/relay\/push\//)
      await page.goto(writing)
      await pushRead
      await page.reload()
      await request.waitFor({ timeout: 10_000 })
      await request.click()
      const command = page.locator('code', { hasText: '--approve' })
      await command.waitFor()
      const id = ((await command.textContent()) ?? '').trim().split(' ').at(-1)
      execFileSync(
        join(repo, 'scripts/dev/install-remote-relay.sh'),
        ['--approve', id ?? ''],
        {
          env: { ...process.env, WEZDECK_REMOTE_DEVICES: devices },
        },
      )
      await page.getByRole('button', { name: '重新检查' }).click()
      await page.getByText(/^已获批。/).waitFor()

      const after = await toolbarPositions(page, true)
      expect(after).toEqual(before)
    } finally {
      await browser.close()
    }
  }, 75_000)
})
