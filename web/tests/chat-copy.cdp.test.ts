// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/chat-copy.tsx web/src/features/chat-markdown.tsx web/src/features/chat-attachments.tsx
import { chromium } from '@playwright/test'
import type { Locator } from '@playwright/test'
import { expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const active = (block: Locator) =>
  block.evaluate((element) =>
    element.classList.contains('copyable-block-active'),
  )

// A tap on a list lands on the item under the finger: the first tap lights
// that item, a second one on it puts it out, a tap on another item extends
// the run, and the run's button copies the items with their numbers.
it('builds a run of list items by tapping and copies them', async () => {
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
    const items = demo
      .locator('.message-agent')
      .filter({ hasText: '【最新回复开头】' })
      .first()
      .locator('ol > li')
    const tap = async (item: Locator) => {
      await item.tap({ position: { x: 30, y: 6 } })
      // Separate deliberate taps from the browser's double-tap gesture.
      await page.waitForTimeout(350)
    }
    const first = items.nth(0)
    const second = items.nth(1)
    await first.scrollIntoViewIfNeeded()
    await page.waitForTimeout(100)
    expect(await active(first)).toBe(false)
    await tap(first)
    await expect.poll(() => active(first)).toBe(true)
    await tap(first)
    await expect.poll(() => active(first)).toBe(false)
    await tap(first)
    await tap(second)
    await expect.poll(() => active(second)).toBe(true)
    const copy = second.locator(':scope > .copyable-block-action')
    expect(await copy.getAttribute('aria-label')).toBe('复制 2 项')
    const expected = [
      `1. ${(await first.innerText()).trim()}`,
      `2. ${(await second.innerText()).trim()}`,
    ].join('\n')
    await copy.tap()
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(expected)

    // a bare URL ends at the Chinese bracket and shows a short text, yet the
    // block's copy and a selection both give the whole address
    const line =
      '改动在 PR（https://github.com/stablyai/orca/pull/1821），说明见 https://example.com/docs/guides/chat/getting-started，可以合并吗？'
    const block = demo
      .locator('.copyable-block-text', { hasText: '改动在 PR' })
      .last()
    const link = block.locator('a').first()
    await link.scrollIntoViewIfNeeded()
    expect(await link.getAttribute('href')).toBe(
      'https://github.com/stablyai/orca/pull/1821',
    )
    expect(
      await link.evaluate((el) => getComputedStyle(el, '::before').content),
    ).toContain('orca #1821')
    // shown in full it would fill the 390 px line by itself
    expect((await link.boundingBox())?.width).toBeLessThan(120)
    expect(
      await block.locator('p').evaluate((el) => {
        getSelection()?.selectAllChildren(el)
        const text = getSelection()?.toString()
        getSelection()?.removeAllRanges()
        return text
      }),
    ).toBe(line)
    await block.locator('.copyable-block-action').evaluate((el) => {
      ;(el as HTMLElement).click()
    })
    await expect
      .poll(() => page.evaluate(() => navigator.clipboard.readText()))
      .toBe(line)
  } finally {
    await browser.close()
  }
})

// A one-paragraph reply showed two copy buttons for the same text: the
// paragraph's, hanging below the line, and the bubble's, centred on it
// (2026-12-03). The lone block yields to the bubble. The demo frame scrolls
// itself into place after load, so a real pointer would rest on whatever
// moved under it: force :hover on the bubble and its block instead. Then the
// pointer and keyboard runs (2026-12-03): Shift+click item 3 → item 5 copies
// three numbered lines behind one button; Shift+↓ from a paragraph takes in
// items; Esc clears.
it('gives a one-block reply one button and copies runs of items', async () => {
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({
      viewport: { width: 1200, height: 900 },
      permissions: ['clipboard-read', 'clipboard-write'],
    })
    const page = await context.newPage()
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
    // pointing at the button fills the area it copies (here: the bubble)
    const fill = (selector: string) =>
      page.evaluate((target) => {
        const element = document.querySelector(target)
        return element ? getComputedStyle(element, '::before').opacity : ''
      }, selector)
    expect(await fill('[data-copy-probe="lone"]')).toBe('0')
    const { nodeIds: lone } = await cdp.send('DOM.querySelectorAll', {
      nodeId: root.nodeId,
      selector: '[data-copy-probe="lone"] > .copyable-block-action',
    })
    for (const nodeId of lone) {
      await cdp.send('CSS.forcePseudoState', {
        nodeId,
        forcedPseudoClasses: ['hover'],
      })
    }
    await expect.poll(() => fill('[data-copy-probe="lone"]')).toBe('1')
    // a reply of several blocks keeps one button per block
    await hover('[data-copy-probe="long"]')
    expect(await shown('[data-copy-probe="long"]')).toEqual(['block'])

    // Shift+click item 3, then item 5: one run, one button, numbered lines
    const items = page.locator('[data-copy-probe="long"] ol > li')
    await items
      .nth(2)
      .click({ position: { x: 60, y: 6 }, modifiers: ['Shift'] })
    await items
      .nth(4)
      .click({ position: { x: 60, y: 6 }, modifiers: ['Shift'] })
    const run = page.locator('[data-copy-probe="long"] .copyable-block-ranged')
    await expect.poll(() => run.count()).toBe(3)
    expect(await shown('[data-copy-probe="long"]')).toEqual(['block'])
    const button = items.nth(4).locator(':scope > .copyable-block-action')
    expect(await button.getAttribute('aria-label')).toBe('复制 3 项')
    await button.click()
    const clip = () => page.evaluate(() => navigator.clipboard.readText())
    await expect
      .poll(clip)
      .toMatch(/^3\. 第 3 项.*\n4\. 第 4 项.*\n5\. 第 5 项/)
    // the run clears 1.2 s after the copy, with the ✓
    await expect.poll(() => run.count(), { timeout: 3_000 }).toBe(0)

    // keyboard: Shift+↓ from the opening paragraph's button takes in items
    await page
      .locator(
        '[data-copy-probe="long"] .markdown-prose > div > .copyable-block:first-child > .copyable-block-action',
      )
      .focus()
    await page.keyboard.press('Shift+ArrowDown')
    await page.keyboard.press('Shift+ArrowDown')
    await expect.poll(() => run.count()).toBe(3)
    expect(
      await page.evaluate(() =>
        document.activeElement?.getAttribute('aria-label'),
      ),
    ).toBe('复制 3 项')
    await page.keyboard.press('Escape')
    await expect.poll(() => run.count()).toBe(0)
  } finally {
    await browser.close()
  }
})
