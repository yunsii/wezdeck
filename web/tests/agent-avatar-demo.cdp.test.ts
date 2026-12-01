// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/console-interactions-avatar.tsx
// covers: web/src/features/console-interactions-chrome.tsx
import { chromium } from '@playwright/test'
import type { Browser } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

describe('Agent avatar interaction demo', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  it.each([390, 1280])(
    'opens by keyboard and compares real avatars at width %i',
    async (width) => {
      const context = await browser.newContext({
        viewport: { width, height: 844 },
        locale: 'zh-CN',
      })
      try {
        const page = await context.newPage()
        if (width === 390) await page.emulateMedia({ colorScheme: 'dark' })
        await page.goto(`${base}/zh/console/me/interactions`, {
          waitUntil: 'domcontentloaded',
          timeout: 12_000,
        })
        const trigger = page.locator('button[data-interaction="agent-avatar"]')
        await trigger.waitFor({ timeout: 12_000 })
        await expect
          .poll(
            async () => {
              await trigger.focus()
              await page.keyboard.press('Enter')
              return page.url().endsWith('#agent-avatar')
            },
            { timeout: 12_000 },
          )
          .toBe(true)

        const demo = page.getByTestId('agent-avatar-demo')
        await demo.waitFor({ timeout: 8_000 })
        expect(await demo.locator('tbody tr').count()).toBe(3)
        for (const size of [48, 40, 24]) {
          const row = demo.locator(`tr[data-avatar-size="${size}"]`)
          const sizes = await row
            .locator('td [data-testid="agent-avatar"]')
            .evaluateAll((avatars) =>
              avatars.map((avatar) => avatar.getBoundingClientRect().width),
            )
          expect(sizes).toEqual([size, size, size, size])
          expect(
            await row
              .locator('[data-avatar-variant="combined"] [data-corner-badge]')
              .count(),
          ).toBe(3)
        }
        expect(
          await demo.evaluate(
            (element) => element.scrollWidth - element.clientWidth,
          ),
        ).toBeLessThanOrEqual(1)
      } finally {
        await context.close()
      }
    },
    45_000,
  )
})
