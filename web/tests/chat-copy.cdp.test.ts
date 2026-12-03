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

// A one-paragraph reply showed two copy buttons for the same text: the
// paragraph's, hanging below the line, and the bubble's, centred on it
// (2026-12-03). The lone block yields to the bubble. The demo frame scrolls
// itself into place after load, so a real pointer would rest on whatever
// moved under it: force :hover on the bubble and its block instead.
it('gives a one-block reply a single copy button, the bubble’s', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({
      viewport: { width: 1200, height: 900 },
    })
    await page.goto(`${base}/zh/console/me/interactions#long-reply-land`)
    const demo = page.getByTestId('landing-done-demo')
    await demo.locator('.message-agent').first().waitFor()
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('DOM.enable')
    await cdp.send('CSS.enable')
    const { root } = await cdp.send('DOM.getDocument', { depth: 0 })
    // hover the bubble and its first block, as a pointer on that block does
    const hover = async (bubble: string) => {
      const { nodeIds } = await cdp.send('DOM.querySelectorAll', {
        nodeId: root.nodeId,
        selector: `${bubble}, ${bubble} .markdown-prose > div > .copyable-block:first-child`,
      })
      for (const nodeId of nodeIds) {
        await cdp.send('CSS.forcePseudoState', {
          nodeId,
          forcedPseudoClasses: ['hover'],
        })
      }
    }
    const shown = (bubble: string) =>
      page.evaluate(
        (selector) =>
          [
            ...(document
              .querySelector(selector)
              ?.querySelectorAll('.copyable-block-action') ?? []),
          ]
            .map((button) =>
              button.parentElement?.classList.contains('message-agent')
                ? button.checkVisibility({ opacityProperty: true })
                  ? 'bubble'
                  : ''
                : button.checkVisibility({ opacityProperty: true })
                  ? 'block'
                  : '',
            )
            .filter(Boolean),
        bubble,
      )
    await page.evaluate(() => {
      const mark = (text: string, id: string) =>
        [
          ...document.querySelectorAll(
            '[data-testid="landing-done-demo"] .message-agent',
          ),
        ]
          .find((bubble) => bubble.textContent.includes(text))
          ?.setAttribute('data-copy-probe', id)
      mark('历史回复 #7', 'lone')
      mark('【最新回复开头】', 'long')
    })
    await hover('[data-copy-probe="lone"]')
    expect(await shown('[data-copy-probe="lone"]')).toEqual(['bubble'])
    // centred on the one line like a user bubble's, not 4 px low (top-1)
    const offset = await page.evaluate(() => {
      const bubble = document.querySelector('[data-copy-probe="lone"]')
      const icon = bubble?.querySelector(
        ':scope > .copyable-block-action > span',
      )
      if (!bubble || !icon) return Number.NaN
      const box = bubble.getBoundingClientRect()
      const mark = icon.getBoundingClientRect()
      return (mark.top + mark.bottom) / 2 - (box.top + box.bottom) / 2
    })
    expect(Math.abs(offset)).toBeLessThanOrEqual(1)
    // a reply of several blocks keeps one button per block
    await hover('[data-copy-probe="long"]')
    expect(await shown('[data-copy-probe="long"]')).toEqual(['block'])
  } finally {
    await browser.close()
  }
})
