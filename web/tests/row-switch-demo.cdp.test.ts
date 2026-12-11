// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/console-interactions-row-switch.tsx web/src/features/session-row-motion.tsx web/src/lib/slide-indicator.tsx
// covers: web/src/features/session-list-item.tsx web/src/styles/deck.css
import { chromium } from '@playwright/test'
import type { Browser, Locator, Page } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hydrated } from './hydrated'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

const SHOT = process.env.WEZDECK_ROW_SWITCH_SHOT

/** every frame for `ms` after `act`: the rows painted in the open tint (by
 *  session id, joined with +), and each live or leaving row's veil (its
 *  ::before background alpha) */
async function framesOf(page: Page, act: () => Promise<void>, ms = 500) {
  await page.evaluate((span) => {
    type Frame = { open: string; veil: Record<string, number> }
    const out: Array<Frame> = []
    ;(window as unknown as { __frames: Array<Frame> }).__frames = out
    const list = document.querySelector('[data-testid=row-switch-list]')!
    const probe = document.createElement('i')
    probe.style.backgroundColor =
      'color-mix(in srgb, var(--list-row-accent) var(--row-tint-open), transparent)'
    list.append(probe)
    const openTint = getComputedStyle(probe).backgroundColor
    probe.remove()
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
      const open: Array<string> = []
      for (const li of list.querySelectorAll<HTMLElement>(
        'li[data-worktree]',
      )) {
        const row = li.querySelector<HTMLElement>('[data-session]')
        const id = row?.dataset.session ?? ''
        const leaving = li.hasAttribute('data-leaving')
        veil[leaving ? `${id}:leaving` : id] = alpha(
          getComputedStyle(li, '::before').backgroundColor,
        )
        if (
          !leaving &&
          row &&
          getComputedStyle(row).backgroundColor === openTint
        )
          open.push(id.replace(/^demo-row-|-0$/g, ''))
      }
      out.push({ open: open.join('+'), veil })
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
          __frames: Array<{ open: string; veil: Record<string, number> }>
        }
      ).__frames,
  )
}

type Frames = Awaited<ReturnType<typeof framesOf>>
type RowTop = (id: string) => Promise<number>

/** the open tint goes from one row to the other in one step: every frame
 *  shows exactly the old row or the new one, never both, none or a third */
function switched(frames: Frames, from: string, to: string) {
  const seen = frames.map((f) => f.open)
  expect(
    seen.every((f) => f === from || f === to),
    seen.join(' '),
  ).toBe(true)
  const at = seen.indexOf(to)
  expect(at, seen.join(' ')).toBeGreaterThanOrEqual(0)
  expect(
    seen.slice(at).every((f) => f === to),
    seen.join(' '),
  ).toBe(true)
}

/** a finger's press: no press colour on the held row (2026-12-11, phone:
 *  press + mark stacked into a darker flash); the lift opens it */
async function checkTouchPress(page: Page, demo: Locator) {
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
    await expect.poll(() => row.getAttribute('aria-current')).toBe('page')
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

async function checkJump(page: Page, rowTop: RowTop) {
  // t: new activity on the bottom live row (switch-d) sorts it to the
  // top — it fades out and closes where it was, opens and fades in at the
  // top, and the rows between move down with the heights, over several
  // frames, not in one jump (no transform: session-row-moves.ts)
  const aBefore = await rowTop('switch-a')
  await page.evaluate(() => {
    const out: Array<number> = []
    const below: Array<number> = []
    ;(window as unknown as { __aTops: Array<number> }).__aTops = out
    ;(window as unknown as { __eTops: Array<number> }).__eTops = below
    const list = document.querySelector('[data-testid=row-switch-list]')!
    const until = performance.now() + 700
    const step = () => {
      const row = list.querySelector(
        'li:not([data-leaving]) [data-session="demo-row-switch-a-0"]',
      )!
      const top = list.getBoundingClientRect().top
      out.push(row.getBoundingClientRect().top - top)
      // a row below switch-d's old place
      const e = list.querySelector('[data-session="demo-row-switch-e-0"]')!
      below.push(e.getBoundingClientRect().top - top)
      if (performance.now() < until) requestAnimationFrame(step)
    }
    requestAnimationFrame(step)
  })
  const bumped = await framesOf(page, () => page.keyboard.press('t'), 700)
  const aTops = await page.evaluate(
    () => (window as unknown as { __aTops: Array<number> }).__aTops,
  )
  const aAfter = await rowTop('switch-a')
  // the old copy closes in the frames the new one opens (one height motion,
  // session-row-motion.ts): a row below the old place never moves — it
  // used to drop ~67 px and spring back (2026-12-11)
  const eTops = await page.evaluate(
    () => (window as unknown as { __eTops: Array<number> }).__eTops,
  )
  expect(
    Math.max(...eTops) - Math.min(...eTops),
    `switch-e tops ${eTops.join(',')}`,
  ).toBeLessThanOrEqual(1)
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

  it('switches the open row at once by key, click and touch, fades a row out and in across sections, and slows ×4', async () => {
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
      const rowTop: RowTop = (id) =>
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
      expect(
        await demo.locator('[data-slide-indicator]').count(),
        'no sliding block',
      ).toBe(0)

      // ↓, then a click: one step each (2026-12-11: the block that slid
      // over read as unnatural, wide as on a phone)
      switched(
        await framesOf(page, () => page.keyboard.press('j'), 300),
        'switch-a',
        'switch-b',
      )
      const target = demo.locator(
        'li:not([data-leaving]) [data-session="demo-row-switch-c-0"]',
      )
      switched(
        await framesOf(page, () => target.click(), 300),
        'switch-b',
        'switch-c',
      )
      await checkTouchPress(page, demo)
      await page.mouse.move(0, 0)
      await focusArea()
      await page.keyboard.press('k')
      await page.waitForTimeout(400)

      // e: the open row goes to 已处理 — veiled out where it was, opening
      // and unveiled where it lands; the leaving copy cannot be tapped
      const moved = await framesOf(page, () => page.keyboard.press('e'), 700)
      const id = 'demo-row-switch-b-0'
      const leavingOf = (frames: Frames) =>
        frames
          .filter((f) => `${id}:leaving` in f.veil)
          .map((f) => f.veil[`${id}:leaving`])
      const leaving = leavingOf(moved)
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
      // still the open row where it landed
      expect(moved[moved.length - 1].open).toBe('switch-b')
      if (SHOT) await demo.screenshot({ path: `${SHOT}-2.png` })

      await checkJump(page, rowTop)

      // s: slow motion — e again moves switch-b back: its veil takes
      // about four times the frames it took on the way in
      const fading = (frames: Frames) =>
        leavingOf(frames).filter((v) => v > 0.05 && v < 0.95).length
      await page.keyboard.press('s')
      await expect.poll(() => demo.getAttribute('data-slow')).toBe('')
      const slow = await framesOf(page, () => page.keyboard.press('e'), 2400)
      expect(
        fading(slow),
        `slow ${fading(slow)} vs ${fading(moved)}`,
      ).toBeGreaterThan(fading(moved) * 2)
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
