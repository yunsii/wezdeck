// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/chat-scroll.ts web/src/features/chat-tools.tsx web/src/features/chat-thread.tsx
// covers: web/src/features/chat-stream.ts web/src/styles/chat.css
import { chromium } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// Opening and closing a call at the bottom of a live thread (交互调试 ›
// 展开收起工具调用): the tapped row keeps its place, closing keeps up to half
// a screen of the room it gave up and stays at the bottom (no 回到最新);
// more than that glides away with the row still on screen.
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

const measure = (page: Page) =>
  page.getByTestId('toggle-demo').evaluate((root) => {
    const el = root.querySelector<HTMLElement>('.overflow-y-auto')!
    const end = root.querySelector<HTMLElement>(
      '[data-testid=toggle-demo-end]',
    )!
    const row = [...root.querySelectorAll<HTMLElement>('button[aria-expanded]')]
      .filter((b) => b.textContent.includes('web-affected-tests'))
      .at(-1)!
    const box = el.getBoundingClientRect()
    const r = row.getBoundingClientRect()
    return {
      row: r.top - box.top,
      visible: r.top >= box.top && r.bottom <= box.bottom,
      borrowed: parseFloat(end.style.height) || 0,
      half: el.clientHeight / 2,
      left: Math.round(
        el.scrollHeight -
          (parseFloat(end.style.height) || 0) -
          el.clientHeight -
          el.scrollTop,
      ),
    }
  })

describe('Opening and closing a call', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  it('keeps completed calls closed while an unfinished call stays open', async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#tool-toggle`)
    const completed = page
      .getByTestId('toggle-demo')
      .locator('[data-role=tool] button[aria-expanded]')
      .first()
    await expect
      .poll(() => completed.getAttribute('aria-expanded'))
      .toBe('false')
    await page.goto(`${base}/zh/console/me/interactions#to-background`)
    const unfinished = page
      .getByTestId('interaction-stage')
      .locator('[data-role=tool] button[aria-expanded]')
      .first()
    await expect
      .poll(() => unfinished.getAttribute('aria-expanded'))
      .toBe('true')
    await context.close()
  })

  it('the row stays, closing keeps the bottom without 回到最新', async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#tool-toggle`)
    const demo = page.getByTestId('toggle-demo')
    await demo.waitFor({ timeout: 20_000 })
    await page.waitForTimeout(800)
    const group = demo.locator('[data-role=tool] button[aria-expanded]').first()
    if ((await group.getAttribute('aria-expanded')) === 'false') {
      await group.click()
      await page.waitForTimeout(400)
    }
    const row = demo
      .locator('button[aria-expanded]', { hasText: 'web-affected-tests' })
      .last()
    const before = await measure(page)
    await row.click()
    await page.waitForTimeout(700)
    const opened = await measure(page)
    expect(Math.abs(opened.row - before.row), 'open: row stays').toBeLessThan(2)
    await row.click()
    await page.waitForTimeout(900)
    const closed = await measure(page)
    console.log('toggle', JSON.stringify({ before, opened, closed }))
    expect(closed.visible, 'closed: row on screen').toBe(true)
    expect(
      closed.borrowed,
      'closed: at most half a screen of room',
    ).toBeLessThanOrEqual(closed.half + 1)
    // pinned: the session page shows no 回到最新
    expect(await demo.getAttribute('data-pinned'), 'still at the bottom').toBe(
      'true',
    )
    await context.close()
  })
})

// The block reveal (交互调试 › 回复逐块扫出): a new reply lays out block by
// block — each block wiping in — and is whole within ~1.5 s however long,
// where the reading-pace reveal took tens of seconds for a long reply.

it('lays a reply out block by block, whole within the cap', async () => {
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#stream-blocks`)
    const demo = page.getByTestId('blocks-demo')
    await demo.waitFor({ timeout: 20_000 })
    // every frame from the reply's first block: how many blocks show, and
    // whether they wipe (mask animation) while the reply streams
    const frames = await demo.evaluate(
      (root) =>
        new Promise<
          Array<{ t: number; blocks: number; wiping: boolean; live: boolean }>
        >((done) => {
          const out: Array<{
            t: number
            blocks: number
            wiping: boolean
            live: boolean
          }> = []
          let start = 0
          const tick = (now: number) => {
            const reply = root.querySelector('[data-msg="5"] .markdown-prose')
            if (reply) {
              start ||= now
              const blocks = reply.querySelectorAll(
                ':scope > div > *, :scope > div > * > div > :is(ul, ol) > li',
              )
              out.push({
                t: now - start,
                blocks: blocks.length,
                wiping:
                  blocks.length > 0 &&
                  /^block-(wipe|item-in)$/.test(
                    getComputedStyle(blocks[blocks.length - 1]).animationName,
                  ),
                live: reply.hasAttribute('data-reveal'),
              })
            }
            if (!start || now - start < 4_000) requestAnimationFrame(tick)
            else done(out)
          }
          requestAnimationFrame(tick)
        }),
    )
    const first = frames[0]
    const whole = frames.at(-1)!.blocks
    const wholeAt = frames.find((f) => f.blocks === whole)!.t
    const counts = new Set(frames.map((f) => f.blocks))
    console.log(
      `blocks: first=${first.blocks} whole=${whole} at ${wholeAt.toFixed(0)}ms steps=${counts.size}`,
    )
    // it starts with one block, not the whole reply, and steps through many
    expect(first.blocks).toBeLessThanOrEqual(2)
    expect(counts.size).toBeGreaterThan(10)
    // whole within the cap (1.5 s) plus slack for a loaded machine
    expect(wholeAt).toBeLessThan(2_500)
    // the blocks wipe in while it streams; the wipe is gone once settled
    expect(frames.some((f) => f.live && f.wiping)).toBe(true)
    expect(frames.at(-1)!.live).toBe(false)
    await context.close()
  } finally {
    await browser.close()
  }
})
