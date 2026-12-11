// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/console-interactions-row-switch.tsx web/src/features/session-row-motion.tsx web/src/lib/slide-indicator.tsx
// covers: web/src/features/session-list-item.tsx web/src/styles/deck.css
import { chromium } from '@playwright/test'
import type { Browser, Locator, Page } from '@playwright/test'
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

type RowTop = (id: string) => Promise<number>

/** a mouse click moves the block on the press, with no press tint ahead of it */
async function checkPressSlide(page: Page, demo: Locator, rowTop: RowTop) {
  // a mouse click (hovered, pressed): the target row must not light up
  // with the open-row tint before the block arrives — under the block a
  // selected row shows only its hover / press (2026-12-10: it showed the
  // full tint at once, then the block slid over it)
  const tintOf = (id: string, tint = '--row-tint-open') =>
    demo
      .locator(`li:not([data-leaving]) [data-session="demo-row-${id}-0"]`)
      .evaluate((el, tint) => {
        const probe = document.createElement('i')
        probe.style.backgroundColor = `color-mix(in srgb, var(--list-row-accent) var(${tint}), transparent)`
        el.append(probe)
        const fill = getComputedStyle(probe).backgroundColor
        probe.remove()
        return fill
      }, tint)
  const openTint = await tintOf('switch-c')
  const pressTint = await tintOf('switch-c', '--row-tint-press')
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
  const blockTop = () =>
    page.evaluate(() => {
      const list = document.querySelector('[data-testid=row-switch-list]')!
      const block = list.querySelector(':scope > [data-slide-indicator]')!
      return (
        block.getBoundingClientRect().top - list.getBoundingClientRect().top
      )
    })
  const targetTop = await rowTop('switch-c')
  const startTop = await blockTop()
  // the press itself moves the block (2026-12-11: the row lit up first,
  // then the block came on release)
  await page.mouse.down()
  await page.waitForTimeout(80)
  const pressedTop = await blockTop()
  expect(
    Math.abs(pressedTop - startTop),
    `block during the press: ${startTop} → ${pressedTop} (row ${targetTop})`,
  ).toBeGreaterThan(1)
  await page.mouse.up()
  await page.waitForTimeout(450)
  expect(Math.abs((await blockTop()) - targetTop)).toBeLessThan(1)
  const fills = await page.evaluate(
    () => (window as unknown as { __bg: Array<string> }).__bg,
  )
  expect(fills, `row fills: ${[...new Set(fills)].join(' | ')}`).not.toContain(
    openTint,
  )
  expect(
    fills,
    `no press darkening ahead of the block: ${[...new Set(fills)].join(' | ')}`,
  ).not.toContain(pressTint)

  // pressed, then let go off the row: no click, the block goes back
  const other = (await demo
    .locator('li:not([data-leaving]) [data-session="demo-row-switch-d-0"]')
    .boundingBox())!
  await page.mouse.move(other.x + other.width / 2, other.y + other.height / 2)
  await page.mouse.down()
  await page.waitForTimeout(60)
  await page.mouse.move(other.x + other.width / 2, other.y - 400)
  await page.mouse.up()
  await page.waitForTimeout(450)
  expect(Math.abs((await blockTop()) - targetTop)).toBeLessThan(1)
}

/** t: a row jumping within its section leaves and arrives, the rows between follow */
/** a finger's press: the block waits for the lift (a press may scroll), so
 *  the held row must not take the press colour ahead of it (2026-12-11,
 *  phone: it lit up under the finger, then the block slid over) */
async function checkTouchPress(page: Page, demo: Locator, rowTop: RowTop) {
  const cdp = await page.context().newCDPSession(page)
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: true })
  await cdp.send('DOM.enable')
  await cdp.send('CSS.enable')
  const tap = async (id: string, check?: () => Promise<void>) => {
    // touch emulation flips the hover / pointer media queries and the demo
    // renders again: wait for the live row
    const row = demo.locator(
      `li:not([data-leaving]) [data-session="demo-row-${id}-0"]`,
    )
    await row.waitFor()
    const box = (await row.boundingBox())!
    const touchPoints = [
      { x: box.x + box.width / 2, y: box.y + box.height / 2 },
    ]
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchStart',
      touchPoints,
    })
    await page.waitForTimeout(80)
    await check?.()
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    })
    await page.waitForTimeout(450)
    expect(
      Math.abs((await blockTopOf(page)) - (await rowTop(id))),
    ).toBeLessThan(1)
  }
  await tap('switch-d', async () => {
    // headless Chrome sets no :active for an emulated touch; force it
    const { root } = await cdp.send('DOM.getDocument')
    const { nodeId } = await cdp.send('DOM.querySelector', {
      nodeId: root.nodeId,
      selector:
        '[data-testid=row-switch-list] li:not([data-leaving]) [data-session="demo-row-switch-d-0"]',
    })
    await cdp.send('CSS.forcePseudoState', {
      nodeId,
      forcedPseudoClasses: ['active'],
    })
    const fill = await demo
      .locator('li:not([data-leaving]) [data-session="demo-row-switch-d-0"]')
      .evaluate((el) => getComputedStyle(el).backgroundColor)
    await cdp.send('CSS.forcePseudoState', { nodeId, forcedPseudoClasses: [] })
    expect(fill, 'touch-held row fill').toBe('rgba(0, 0, 0, 0)')
  })
  // back where the keyboard steps expect it
  await tap('switch-c')
  await cdp.send('Emulation.setTouchEmulationEnabled', { enabled: false })
  await cdp.detach()
}

async function blockTopOf(page: Page) {
  return page.evaluate(() => {
    const list = document.querySelector('[data-testid=row-switch-list]')!
    const block = list.querySelector(':scope > [data-slide-indicator]')!
    return block.getBoundingClientRect().top - list.getBoundingClientRect().top
  })
}

async function checkJump(page: Page, rowTop: RowTop) {
  // t: new activity on the bottom live row (switch-d) sorts it to the
  // top — it fades out and closes where it was, opens and fades in at the
  // top, and the rows between move down with the heights, over several
  // frames, not in one jump (no transform: session-row-moves.ts)
  const aBefore = await rowTop('switch-a')
  await page.evaluate(() => {
    const out: Array<number> = []
    ;(window as unknown as { __aTops: Array<number> }).__aTops = out
    const list = document.querySelector('[data-testid=row-switch-list]')!
    const until = performance.now() + 700
    const step = () => {
      const row = list.querySelector(
        'li:not([data-leaving]) [data-session="demo-row-switch-a-0"]',
      )!
      out.push(
        row.getBoundingClientRect().top - list.getBoundingClientRect().top,
      )
      if (performance.now() < until) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })
  const bumped = await framesOf(page, () => page.keyboard.press('t'), 700)
  const aTops = await page.evaluate(
    () => (window as unknown as { __aTops: Array<number> }).__aTops,
  )
  const aAfter = await rowTop('switch-a')
  expect(aAfter - aBefore, 'switch-a moved down one row').toBeGreaterThan(60)
  const aBetween = aTops.filter((top) => top > aBefore + 1 && top < aAfter - 1)
  expect(
    aBetween.length,
    `switch-a tops ${aTops.join(',')}`,
  ).toBeGreaterThanOrEqual(2)
  const d = 'demo-row-switch-d-0'
  const dLeaving = bumped
    .filter((f) => `${d}:leaving` in f.veil)
    .map((f) => f.veil[`${d}:leaving`])
  const dArriving = bumped.filter((f) => d in f.veil).map((f) => f.veil[d])
  expect(
    dLeaving.some((v) => v > 0.1 && v < 0.9),
    `leaving ${dLeaving}`,
  ).toBe(true)
  expect(
    dArriving.some((v) => v > 0.1 && v < 0.9),
    `arriving ${dArriving}`,
  ).toBe(true)
  expect(await rowTop('switch-d')).toBeLessThan(aAfter)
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

      await checkPressSlide(page, demo, rowTop)
      await checkTouchPress(page, demo, rowTop)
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

      await checkJump(page, rowTop)

      // s: slow motion — the same one-row slide takes about four times
      // the frames
      await page.keyboard.press('s')
      await expect.poll(() => demo.getAttribute('data-slow')).toBe('')
      // t put switch-d first: g goes there, j to switch-a below it
      const a = await rowTop('switch-d')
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
  it('shows a phone no sliding block, only the last-opened mark, as its list does', async () => {
    const context = await browser.newContext({
      viewport: { width: 400, height: 860 },
      hasTouch: true,
      isMobile: true,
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
      const list = demo.getByTestId('row-switch-list')
      const marked = () =>
        list
          .locator('li:not([data-leaving]) [data-session]')
          .evaluateAll((rows) =>
            rows
              .filter((row) => row.querySelector('.session-selection'))
              .map((row) => (row as HTMLElement).dataset.session),
          )
      await expect.poll(marked).toEqual(['demo-row-switch-a-0'])
      expect(await list.locator('[data-slide-indicator]').count()).toBe(0)
      const url = page.url()
      await list
        .locator('li:not([data-leaving]) [data-session="demo-row-switch-c-0"]')
        .tap()
      await expect.poll(marked).toEqual(['demo-row-switch-c-0'])
      expect(await list.locator('[data-slide-indicator]').count()).toBe(0)
      expect(page.url()).toBe(url)
    } finally {
      await context.close()
    }
  }, 60_000)
})
