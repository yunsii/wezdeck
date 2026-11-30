// covers: web/src/features/chat-markdown.tsx web/src/features/chat-attachments.tsx
import { chromium } from '@playwright/test'
import type { Locator } from '@playwright/test'
import { expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const active = (block: Locator) =>
  block.evaluate((element) =>
    element.classList.contains('copyable-block-active'),
  )

it('toggles the same list item on touch and copies only that item', async () => {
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
    const first = demo
      .locator('.copyable-block')
      .filter({ hasText: '第 1 项详细说明' })
      .last()
    const second = demo
      .locator('.copyable-block')
      .filter({ hasText: '第 2 项详细说明' })
      .last()
    const firstCopy = first.getByRole('button', { name: '复制', exact: true })
    const text = first.locator(':scope > div')
    const expected = await text.innerText()
    expect(await active(first)).toBe(false)
    await text.tap({ position: { x: 8, y: 8 } })
    await expect.poll(() => active(first)).toBe(true)
    await text.tap({ position: { x: 8, y: 8 } })
    await expect.poll(() => active(first)).toBe(false)
    await text.tap({ position: { x: 8, y: 8 } })
    await second.locator(':scope > div').tap({ position: { x: 8, y: 8 } })
    await expect.poll(() => active(first)).toBe(false)
    await expect.poll(() => active(second)).toBe(true)
    await text.tap({ position: { x: 8, y: 8 } })
    await firstCopy.tap()
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(expected)
  } finally {
    await browser.close()
  }
})
