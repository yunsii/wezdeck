// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/console-interactions.tsx web/src/components/ui/section-heading.tsx web/src/components/deck/section-strip.tsx
// covers: web/src/features/chat-command.tsx web/src/components/ui/disclosure.tsx
// covers: web/src/features/session-retitle.tsx web/src/features/session-title-history.tsx
import { chromium } from '@playwright/test'
import type { Browser } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'
import { hydrated } from './hydrated'

// 交互调试 on a desk: the case list and the detail each scroll on their own,
// pinned in view; the list's group headings and the detail's title stick.
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

describe('Interaction debugging layout', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  it('wide: columns scroll on their own, headings stick', async () => {
    const context = await browser.newContext({
      viewport: { width: 1600, height: 900 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#status-bar`)
    const list = page.getByTestId('interaction-list-scroll')
    await list.waitFor({ timeout: 20_000 })
    const gap = await page.evaluate(() => {
      const second = document.querySelector('.vt-split-list')!
      const third = document.querySelector(
        '[data-testid=interaction-list-scroll]',
      )!
      return (
        third.getBoundingClientRect().left -
        second.getBoundingClientRect().right
      )
    })
    expect(gap).toBeLessThanOrEqual(1)
    // a subpage keeps the split flush: no gutter between the sidebar and
    // the 我的 list (a phone gutter leaked to desks as md:px-4 and opened a
    // 16 px seam on every 我的 / 主机 subpage, 2026-12-04)
    const seam = await page.evaluate(
      () =>
        document.querySelector('.vt-split-list')!.getBoundingClientRect().left -
        document.querySelector('.vt-sidebar')!.getBoundingClientRect().right,
    )
    expect(Math.round(seam)).toBe(0)
    // the list is taller than the window: it scrolls, the page barely does
    const sizes = await page.evaluate(() => {
      const column = document.querySelector<HTMLElement>(
        '[data-testid=interaction-list-scroll]',
      )!
      const viewport =
        column.querySelector<HTMLElement>(
          '[data-overlayscrollbars-viewport]',
        ) ?? column
      const scroller = document.querySelector('.vt-page') as HTMLElement
      return {
        listScrolls: viewport.scrollHeight > viewport.clientHeight,
        pageRoom: scroller.scrollHeight - scroller.clientHeight,
      }
    })
    expect(sizes.listScrolls).toBe(true)
    // the columns fill the window exactly: the page itself never scrolls
    expect(sizes.pageRoom).toBeLessThanOrEqual(1)
    // whatever the detail holds (short, long, a live demo)
    for (const id of ['claude-ask', 'stream', 'git-status', 'tool-toggle']) {
      await page.goto(`${base}/zh/console/me/interactions#${id}`)
      await page.getByTestId('interaction-detail').waitFor()
      await page.waitForTimeout(400)
      const room = await page.evaluate(() => {
        const scroller = document.querySelector('.vt-page') as HTMLElement
        return scroller.scrollHeight - scroller.clientHeight
      })
      expect(room, `${id}: page room`).toBeLessThanOrEqual(1)
    }
    // scroll the list within its first group: that group's heading stays at
    // the list's top (a fixed 400 px left a shorter first group once the
    // list grew, and its heading rightly went with it)
    const stuck = await list.evaluate((el) => {
      const heading = el.querySelector('h2')!
      const viewport =
        el.querySelector<HTMLElement>('[data-overlayscrollbars-viewport]') ?? el
      viewport.scrollTop = Math.floor(heading.parentElement!.offsetHeight / 2)
      return Math.abs(
        heading.getBoundingClientRect().top -
          viewport.getBoundingClientRect().top,
      )
    })
    expect(stuck).toBeLessThan(2)
    await context.close()

    // a phone (2026-12-04): the page scrolls under the sticky PageBar; the
    // bar's section strip pins the group it is in, right under the bar's
    // hairline and the full width of the screen (a heading stuck on its own
    // hid behind the bar, and drifted from it for a frame on a fling), its
    // title in the heading's place; each group's rows a 12 px-gutter card
    const phone = await browser.newContext({
      viewport: { width: 347, height: 714 },
      locale: 'zh-CN',
      isMobile: true,
      hasTouch: true,
    })
    const small = await phone.newPage()
    await small.goto(`${base}/zh/console/me/interactions`)
    await small.locator('[data-interaction]').first().waitFor({
      timeout: 20_000,
    })
    const scrollTo = (to: 'half' | 'second') =>
      small.evaluate((where) => {
        const scroller = document.querySelector<HTMLElement>('.vt-page')!
        const [first, second] =
          document.querySelectorAll<HTMLElement>('.section-heading')
        const bar = document
          .querySelector('[data-testid=page-bar]')!
          .getBoundingClientRect().bottom
        const target = where === 'half' ? first.nextElementSibling! : second
        scroller.scrollTop +=
          target.getBoundingClientRect().top -
          bar +
          (where === 'half' ? target.getBoundingClientRect().height / 2 : 4)
      }, to)
    const strip = small.getByTestId('section-strip')
    const title = small.getByTestId('section-strip-title')
    const headings = small.locator('.section-heading')
    await scrollTo('half')
    await strip.waitFor()
    expect(await title.textContent()).toBe(
      (await headings.nth(0).textContent())?.trim(),
    )
    const pinned = await small.evaluate(() => {
      const box = (selector: string) =>
        document.querySelector(selector)!.getBoundingClientRect()
      const pin = box('[data-testid=section-strip]')
      return {
        under: pin.top - box('[data-testid=page-bar]').bottom,
        left: pin.left,
        right: innerWidth - pin.right,
        gutter: box('nav ul').left,
      }
    })
    expect(pinned).toEqual({ under: 0, left: 0, right: 0, gutter: 12 })
    await scrollTo('second')
    await expect
      .poll(() => title.textContent())
      .toBe((await headings.nth(1).textContent())?.trim())
    // ThoughtRow with a long preview must truncate within the phone viewport
    // rather than overflowing past the right edge (2026-12-05).
    await small.goto(`${base}/zh/console/me/interactions#agy-thought`)
    await hydrated(small)
    const thought = small.getByTestId('thought-row').first()
    await thought.waitFor({ timeout: 20_000 })
    const collapsed = await small.evaluate(() => {
      const row = document.querySelector('[data-testid=thought-row]')!
      const button = row.querySelector('button')!
      const scroller = document.querySelector<HTMLElement>('.vt-page')!
      return {
        viewport: innerWidth,
        rowRight: Math.ceil(row.getBoundingClientRect().right),
        buttonRight: Math.ceil(button.getBoundingClientRect().right),
        pageOverflow: Math.ceil(scroller.scrollWidth - scroller.clientWidth),
      }
    })
    expect(collapsed.rowRight).toBeLessThanOrEqual(collapsed.viewport)
    expect(collapsed.buttonRight).toBeLessThanOrEqual(collapsed.rowRight)
    expect(collapsed.pageOverflow).toBeLessThanOrEqual(1)
    await thought.locator('button').click()
    const expanded = await small.evaluate(() => {
      const row = document.querySelector('[data-testid=thought-row]')!
      const body = row.querySelector('p')
      return {
        viewport: innerWidth,
        bodyRight: body ? Math.ceil(body.getBoundingClientRect().right) : -1,
      }
    })
    expect(expanded.bodyRight).toBeGreaterThan(0)
    expect(expanded.bodyRight).toBeLessThanOrEqual(expanded.viewport)
    await phone.close()
  })

  // 任务轨迹 › 按最新进展重新命名: the keyboard path is the case worth
  // guarding (focus in the guidance field, Enter regenerates, Tab to a
  // candidate, Esc closes the panel and not the page)
  it('re-title: candidates on open, Enter regenerates, a pick closes', async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#retitle-guided`)
    const detail = page.getByTestId('interaction-detail')
    const open = detail.getByTestId('retitle-open')
    await open.waitFor({ timeout: 20_000 })
    await hydrated(page)
    await open.focus()
    await page.keyboard.press('Enter')
    const panel = detail.getByTestId('retitle-panel')
    const candidates = panel.getByTestId('retitle-candidate')
    await expect.poll(() => candidates.count()).toBe(3)
    const hint = panel.getByTestId('retitle-hint')
    await expect
      .poll(() => hint.evaluate((el) => el === document.activeElement))
      .toBe(true)
    await page.keyboard.type('侧重上传修复')
    await page.keyboard.press('Enter')
    await expect.poll(() => candidates.count()).toBe(3)
    // Tab past 重新生成 to the first candidate; Enter applies it
    await page.keyboard.press('Tab')
    await page.keyboard.press('Tab')
    expect(
      await candidates.first().evaluate((el) => el === document.activeElement),
    ).toBe(true)
    await page.keyboard.press('Enter')
    await expect.poll(() => panel.count()).toBe(0)
    // Esc closes an open panel and leaves the page where it was
    await open.click()
    await panel.waitFor()
    await page.keyboard.press('Escape')
    await expect.poll(() => panel.count()).toBe(0)
    expect(page.url()).toContain('#retitle-guided')
    await context.close()
  })
})
