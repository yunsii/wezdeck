// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/chat-markdown.tsx web/src/features/chat-attachments.tsx
import { chromium } from '@playwright/test'
import type { Locator } from '@playwright/test'
import { expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const active = (block: Locator) =>
  block.evaluate((element) =>
    element.classList.contains('copyable-block-active'),
  )

it('toggles the list block on touch and copies the visible list', async () => {
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      hasTouch: true,
      isMobile: true,
      permissions: ['clipboard-read', 'clipboard-write'],
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#long-reply-land`)
    const demo = page.getByTestId('landing-done-demo')
    const list = demo
      .locator('.copyable-block:has(> div > ol)')
      .filter({ hasText: '第 1 项详细说明' })
      .first()
    const copy = list.locator(':scope > button')
    const text = list.locator(':scope > div')
    const tap = async () => {
      await text.tap({ position: { x: 8, y: 8 } })
      // Separate deliberate taps from the browser's double-tap gesture.
      await page.waitForTimeout(350)
    }
    const expected = await text.innerText()
    // This list is taller than the phone viewport. Finish Playwright's scroll
    // into view first: the late scroll event would close the tap-activated
    // copy action, exactly as a deliberate user scroll does.
    await text.scrollIntoViewIfNeeded()
    await page.waitForTimeout(100)
    expect(await active(list)).toBe(false)
    await tap()
    await expect.poll(() => active(list)).toBe(true)
    await tap()
    await expect.poll(() => active(list)).toBe(false)
    await tap()
    await copy.tap()
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(expected)
  } finally {
    await browser.close()
  }
})
