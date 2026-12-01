// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/chat-command.tsx
// covers: web/src/features/console-interactions-samples.ts
// covers: web/src/features/console-interactions-chrome.tsx
import { chromium } from '@playwright/test'
import type { Browser } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const longSummary =
  'Monitor "等待 4aeee8bf 异步回归成功或失败" script failed (exit code 1)'

// A long token in one event must not widen the grid shared by every quiet row.
describe('Background task notification layout', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  it('wraps whole summaries and event tokens without horizontal scrolling', async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    try {
      await page.goto(`${base}/zh/console/me/interactions#task-notes`)
      await page.getByTestId('task-event').first().waitFor({ timeout: 20_000 })
      await page.evaluate(() => document.fonts.ready.then(() => undefined))
      const measure = () =>
        page.evaluate((summaryText) => {
          const rows = [
            ...document.querySelectorAll<HTMLElement>(
              '[data-testid=task-event]',
            ),
          ]
          const longRow = rows.find((row) =>
            row.textContent.includes(summaryText),
          )
          const summary = longRow?.querySelector<HTMLElement>(
            ':scope > span > span',
          )
          const event = rows
            .map((row) => row.querySelector<HTMLElement>('pre'))
            .find((pre) => pre?.textContent.includes('trace 0123456789'))
          if (!longRow || !summary || !event)
            throw new Error('long task notification fixture is incomplete')
          const range = document.createRange()
          range.selectNodeContents(summary)
          const lines = [...range.getClientRects()].filter(
            (rect) => rect.width > 0,
          )
          const right = (el: Element) => el.getBoundingClientRect().right
          const scrollers = [
            document.documentElement,
            document.body,
            ...document.querySelectorAll<HTMLElement>(
              '.vt-page, .vt-split-pane',
            ),
          ]
          return {
            horizontalOverflow: Math.max(
              ...scrollers.map((el) => el.scrollWidth - el.clientWidth),
            ),
            summaryLines: new Set(lines.map((rect) => Math.round(rect.top)))
              .size,
            summaryRight: Math.max(...lines.map((rect) => rect.right)),
            rowRight: Math.max(...rows.map(right)),
            eventRight: right(event),
            eventOverflow: event.scrollWidth - event.clientWidth,
          }
        }, longSummary)

      const summary = page
        .getByTestId('task-event')
        .filter({ hasText: longSummary })
        .locator(':scope > span > span')
      expect(await summary.innerText()).toBe(longSummary)
      const mobile = await measure()
      expect(mobile.horizontalOverflow).toBeLessThanOrEqual(1)
      expect(mobile.summaryLines).toBeGreaterThan(1)
      expect(mobile.summaryRight).toBeLessThanOrEqual(390)
      expect(mobile.rowRight).toBeLessThanOrEqual(390)
      expect(mobile.eventRight).toBeLessThanOrEqual(390)
      expect(mobile.eventOverflow).toBeLessThanOrEqual(1)

      await page.setViewportSize({ width: 1280, height: 900 })
      const desktop = await measure()
      expect(desktop.horizontalOverflow).toBeLessThanOrEqual(1)
      expect(desktop.rowRight).toBeLessThanOrEqual(1280)
      expect(desktop.eventRight).toBeLessThanOrEqual(1280)
      expect(desktop.eventOverflow).toBeLessThanOrEqual(1)
    } finally {
      await context.close()
    }
  })
})
