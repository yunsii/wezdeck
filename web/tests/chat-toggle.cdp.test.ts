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

// The sweep reveal (交互调试 › 回复浅色先出再变深): a new reply arrives
// whole and its characters show pale, then darken, in reading order — a
// pale front running down the reply within ~1.5 s however long it is, where
// the reading-pace reveal took tens of seconds for a long reply.
it('a reply inks in pale to dark, its front moving down in reading order', async () => {
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#stream-blocks`)
    const demo = page.getByTestId('sweep-demo')
    await demo.waitFor({ timeout: 20_000 })
    // every frame from the reply's arrival: where the pale front is (the
    // first character still pale, of all characters), and the code block's delay
    type Frame = { t: number; front: number; total: number; live: boolean }
    const { frames, codeDelay } = await demo.evaluate(
      (root) =>
        new Promise<{ frames: Array<Frame>; codeDelay: string }>((done) => {
          const out: Array<Frame> = []
          let delay = ''
          let start = 0
          // rgba(r, g, b, a) or oklab(l a b / alpha), as color-mix computes
          const alpha = (el: Element) => {
            const c = getComputedStyle(el).color
            const m = /rgba\([^)]*,\s*([\d.]+)\)|\/\s*([\d.]+)\s*\)/.exec(c)
            return m ? Number(m[1] || m[2]) : 1
          }
          const tick = (now: number) => {
            const reply = root.querySelector('[data-msg="5"] .markdown-prose')
            if (reply) {
              start ||= now
              const chars = [...reply.querySelectorAll('[data-sd-animate]')]
              const front = chars.findIndex((c) => alpha(c) < 0.9)
              out.push({
                t: now - start,
                front: front < 0 ? chars.length : front,
                total: chars.length,
                live: reply.hasAttribute('data-reveal'),
              })
              const code = reply.querySelector<HTMLElement>(
                ':scope > div > :has(pre)',
              )
              delay ||= code?.style.getPropertyValue('--sweep-delay') ?? ''
            }
            if (!start || now - start < 3_500) requestAnimationFrame(tick)
            else done({ frames: out, codeDelay: delay })
          }
          requestAnimationFrame(tick)
        }),
    )
    const sweeping = frames.filter((f) => f.live && f.total > 0)
    const fronts = sweeping.map((f) => f.front / f.total)
    const mid = sweeping.find((f) => f.front > 0 && f.front < f.total)
    const done = sweeping.find((f) => f.front >= f.total)
    console.log(
      `sweep: chars=${sweeping[0]?.total} mid at ${mid?.t.toFixed(0)}ms done at ${done?.t.toFixed(0)}ms code delay ${codeDelay}`,
    )
    // the whole reply at once, characters pale behind a front that moves on
    expect(sweeping[0]?.total ?? 0).toBeGreaterThan(200)
    expect(mid).toBeDefined()
    // reading order: the front never moves back
    for (let i = 1; i < fronts.length; i++)
      expect(fronts[i]).toBeGreaterThanOrEqual((fronts[i - 1] ?? 0) - 0.01)
    // all inked within the sweep (1.5 s) plus the fade, with slack for load
    expect(done?.t ?? Infinity).toBeLessThan(2_800)
    // the code block waits for the front: its delay is its share of the text
    expect(Number.parseInt(codeDelay, 10)).toBeGreaterThan(300)
    expect(frames.at(-1)!.live).toBe(false)
    await context.close()
  } finally {
    await browser.close()
  }
})
