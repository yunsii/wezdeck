// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/console-interactions-row-switch.tsx web/src/features/session-row-motion.tsx web/src/lib/slide-indicator.tsx
// covers: web/src/features/session-list-item.tsx web/src/styles/deck.css
import { chromium } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hydrated } from './hydrated'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

const SHOT = process.env.WEZDECK_ROW_SWITCH_SHOT

/** every frame for `ms` after `act`: the block's top, and each live or
 *  leaving row's veil (its ::before background alpha) by session id */
async function framesOf(page: Page, act: () => Promise<void>, ms = 500) {
  await page.evaluate((span) => {
    type Frame = { top: number; veil: Record<string, number> }
    const out: Array<Frame> = []
    ;(window as unknown as { __frames: Array<Frame> }).__frames = out
    const list = document.querySelector('[data-testid=row-switch-list]')!
    const block = list.querySelector<HTMLElement>(
      ':scope > [data-slide-indicator]',
    )!
    // rgba(r, g, b, a) or color(srgb r g b / a); an opaque colour is 1
    const alpha = (bg: string) => {
      const slash = /\/\s*([\d.]+)\s*\)$/.exec(bg)
      if (slash) return Number(slash[1])
      const rgba = /^rgba\([^,]+,[^,]+,[^,]+,\s*([\d.]+)\)$/.exec(bg)
      if (rgba) return Number(rgba[1])
      return /^(rgb|color)\(/.test(bg) ? 1 : 0
    }
    const until = performance.now() + span
    const step = () => {
      const veil: Record<string, number> = {}
      for (const li of list.querySelectorAll<HTMLElement>(
        'li[data-worktree]',
      )) {
        const id =
          li.querySelector<HTMLElement>('[data-session]')?.dataset.session ?? ''
        const key = li.hasAttribute('data-leaving') ? `${id}:leaving` : id
        veil[key] = alpha(getComputedStyle(li, '::before').backgroundColor)
      }
      // relative to the list: the page may still be scrolling to the demo
      out.push({
        top:
          block.getBoundingClientRect().top - list.getBoundingClientRect().top,
        veil,
      })
      if (performance.now() < until) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  }, ms)
  await act()
  await page.waitForTimeout(ms + 100)
  return page.evaluate(
    () =>
      (
        window as unknown as {
          __frames: Array<{ top: number; veil: Record<string, number> }>
        }
      ).__frames,
  )
}

describe('Session row switch demo', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  it('slides the tint by keyboard, fades a row out and in across sections, and slows ×4', async () => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 900 },
      locale: 'zh-CN',
    })
    try {
      const page = await context.newPage()
      await page.goto(`${base}/zh/console/me/interactions#row-switch`, {
        waitUntil: 'domcontentloaded',
        timeout: 12_000,
      })
      const demo = page.getByTestId('row-switch-demo')
      await demo.waitFor({ timeout: 12_000 })
      await hydrated(page)
      // the page remounts the demo once while it settles (~200 ms after
      // load); the locator's focus() then missed the live node at times, a
      // DOM focus() on the current node does not
      const focusArea = () =>
        expect
          .poll(async () => {
            await page.evaluate(() =>
              document
                .querySelector<HTMLElement>('[aria-label="会话行切换演示"]')
                ?.focus(),
            )
            await page.waitForTimeout(300)
            return page.evaluate(
              () =>
                document.activeElement?.getAttribute('aria-label') ===
                '会话行切换演示',
            )
          })
          .toBe(true)
      await focusArea()
      const rowTop = (id: string) =>
        demo
          .locator(`li:not([data-leaving]) [data-session="demo-row-${id}-0"]`)
          .evaluate(
            (el) =>
              el.getBoundingClientRect().top -
              el
                .closest('[data-testid=row-switch-list]')!
                .getBoundingClientRect().top,
          )
      await page.waitForTimeout(300)
      if (SHOT) await demo.screenshot({ path: `${SHOT}-1.png` })

      // ↓: from the first row to the second, several frames between
      const from = await rowTop('switch-a')
      const to = await rowTop('switch-b')
      const slide = await framesOf(page, () => page.keyboard.press('j'))
      const between = (frames: typeof slide) =>
        frames.filter((f) => f.top > from + 1 && f.top < to - 1).length
      const current = await demo
        .locator('[aria-current=page]')
        .evaluateAll((els) =>
          els.map((el) => (el as HTMLElement).dataset.session),
        )
      const focused = await page.evaluate(
        () =>
          `${document.activeElement?.tagName}.${document.activeElement?.getAttribute('aria-label') ?? ''}`,
      )
      expect(
        between(slide),
        `${from} → ${to}: ${slide.map((f) => f.top.toFixed(1)).join(',')}; open ${current}; focus ${focused}`,
      ).toBeGreaterThanOrEqual(2)
      expect(Math.abs(slide[slide.length - 1].top - to)).toBeLessThan(1)

      // a mouse click (hovered, pressed): the target row must not light up
      // with the open-row tint before the block arrives — under the block a
      // selected row shows only its hover / press (2026-12-10: it showed the
      // full tint at once, then the block slid over it)
      const tintOf = (id: string) =>
        demo
          .locator(`li:not([data-leaving]) [data-session="demo-row-${id}-0"]`)
          .evaluate((el) => {
            const probe = document.createElement('i')
            probe.style.backgroundColor =
              'color-mix(in srgb, var(--list-row-accent) var(--row-tint-open), transparent)'
            el.append(probe)
            const tint = getComputedStyle(probe).backgroundColor
            probe.remove()
            return tint
          })
      const openTint = await tintOf('switch-c')
      const target = demo.locator(
        'li:not([data-leaving]) [data-session="demo-row-switch-c-0"]',
      )
      const box = (await target.boundingBox())!
      await page.mouse.move(box.x + box.width / 2, box.y + box.height / 2)
      await page.waitForTimeout(200)
      await page.evaluate(() => {
        const out: Array<string> = []
        ;(window as unknown as { __bg: Array<string> }).__bg = out
        const row = document.querySelector(
          '[data-testid=row-switch-list] [data-session="demo-row-switch-c-0"]',
        )!
        const until = performance.now() + 400
        const step = () => {
          out.push(getComputedStyle(row).backgroundColor)
          if (performance.now() < until) requestAnimationFrame(step)
        }
        requestAnimationFrame(step)
      })
      await page.mouse.down()
      await page.waitForTimeout(80)
      await page.mouse.up()
      await page.waitForTimeout(450)
      const fills = await page.evaluate(
        () => (window as unknown as { __bg: Array<string> }).__bg,
      )
      expect(
        fills,
        `row fills: ${[...new Set(fills)].join(' | ')}`,
      ).not.toContain(openTint)
      await page.mouse.move(0, 0)
      await focusArea()
      await page.keyboard.press('k')
      await page.waitForTimeout(400)

      // e: the open row goes to 已处理 — veiled out where it was, opening
      // and unveiled where it lands; the leaving copy cannot be tapped
      const moved = await framesOf(page, () => page.keyboard.press('e'), 700)
      const id = 'demo-row-switch-b-0'
      const leaving = moved
        .filter((f) => `${id}:leaving` in f.veil)
        .map((f) => f.veil[`${id}:leaving`])
      const arriving = moved.filter((f) => id in f.veil).map((f) => f.veil[id])
      expect(
        leaving.some((v) => v > 0.1 && v < 0.9),
        `leaving ${leaving}`,
      ).toBe(true)
      expect(
        arriving.some((v) => v > 0.1 && v < 0.9),
        `arriving ${arriving}`,
      ).toBe(true)
      expect(arriving[arriving.length - 1]).toBe(0)
      // the block followed the row into its new place
      expect(
        Math.abs(moved[moved.length - 1].top - (await rowTop('switch-b'))),
      ).toBeLessThan(1)
      if (SHOT) await demo.screenshot({ path: `${SHOT}-2.png` })

      // s: slow motion — the same one-row slide takes about four times
      // the frames
      await page.keyboard.press('s')
      await expect.poll(() => demo.getAttribute('data-slow')).toBe('')
      const a = await rowTop('switch-c')
      await page.keyboard.press('g')
      await page.waitForTimeout(1500)
      const b = await rowTop('switch-a')
      const slowFrames = await framesOf(
        page,
        () => page.keyboard.press('j'),
        1200,
      )
      const slowBetween = slowFrames.filter(
        (f) => f.top > Math.min(a, b) + 1 && f.top < Math.max(a, b) - 1,
      ).length
      expect(slowBetween).toBeGreaterThan(between(slide) * 2)
    } finally {
      await context.close()
    }
  }, 60_000)
})
