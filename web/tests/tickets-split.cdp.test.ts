// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/tickets-view.tsx web/src/features/ticket-keys.tsx
// covers: web/src/features/ticket-autosync.ts web/src/features/ticket-header.tsx
// covers: web/src/features/ticket-info.tsx web/src/features/ticket-runs.tsx
// covers: web/src/features/ticket-thread-view.tsx
// covers: web/src/features/ticket-reply.tsx
// covers: web/src/components/deck/section-strip.tsx web/src/components/ui/sheet.tsx
import { chromium } from '@playwright/test'
import type { Browser } from '@playwright/test'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

// 工单 on a desk-sized window (tickets-view.tsx): a split like 会话 — the
// list beside the open ticket, j / k move through it and the URL follows.
// Reads only: the stack serves a copy of the ticket store.
const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'
const stack = process.env.WEZDECK_TEST_STACK_DIR ?? ''

describe.runIf(stack)('Tickets split on a wide screen', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  it('list and ticket side by side; j moves on and marks the row', async () => {
    const context = await browser.newContext({
      viewport: { width: 1280, height: 860 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/collab?remote=1#pair=${token}`)
    await page.getByTestId('ticket-pane').waitFor({ timeout: 20_000 })
    const rows = page.locator('a[data-ticket]')
    await expect
      .poll(() => rows.count(), { timeout: 15_000 })
      .toBeGreaterThan(0)
    if ((await rows.count()) < 2) return // a store with one ticket: nothing to move to
    // rows are real links: each has an address
    expect(await rows.first().getAttribute('href')).toMatch(
      /\/console\/collab\/req-/,
    )
    const marked = () =>
      page
        .locator('a[data-ticket][aria-current=page]')
        .getAttribute('data-ticket')
    const first = await marked()
    await page.mouse.click(900, 500)
    await page.keyboard.press('j')
    await expect.poll(() => page.url().split('/').at(-1)).not.toBe('collab')
    const now = page.url().split('/').at(-1)
    expect(now).not.toBe(first)
    // TanStack's Link marks the new address at once, the row highlight
    // follows a render later: wait for the one mark to settle
    await expect
      .poll(() => page.locator('a[data-ticket][aria-current=page]').count())
      .toBe(1)
    expect(await marked()).toBe(now)
    // the pane shows the ticket the URL names
    await expect
      .poll(() =>
        page
          .getByTestId('ticket-pane')
          .getByTestId('ticket-title')
          .getAttribute('data-ticket-id'),
      )
      .toBe(now)
    // 2026-12-04: a ticket opened by its address (a link, a reload, 工单动态)
    // left its row wherever the list happened to start — 会话's landing
    // (session-list-reveal.tsx) now scrolls it into the list's view. A short
    // window so even the test stack's two tickets overflow.
    await page.setViewportSize({ width: 1280, height: 320 })
    const last = await rows.last().getAttribute('data-ticket')
    // the list must scroll at all for this to mean anything
    const overflows = await rows.last().evaluate((el) => {
      let node = el.parentElement
      while (node && !/auto|scroll/.test(getComputedStyle(node).overflowY))
        node = node.parentElement
      return Boolean(node && node.scrollHeight > node.clientHeight + 10)
    })
    if (last && overflows) {
      await page.goto(
        `${base}/zh/console/collab/${last}?remote=1#pair=${token}`,
      )
      const row = page.locator(`a[data-ticket="${last}"][aria-current=page]`)
      await row.waitFor({ timeout: 20_000 })
      const inView = () =>
        row.evaluate((el) => {
          const rect = el.getBoundingClientRect()
          let node = el.parentElement
          while (node && !/auto|scroll/.test(getComputedStyle(node).overflowY))
            node = node.parentElement
          const box = (node ?? document.documentElement).getBoundingClientRect()
          return rect.top >= box.top - 1 && rect.bottom <= box.bottom + 1
        })
      await expect.poll(inView, { timeout: 5_000 }).toBe(true)
    }
    await context.close()
  })

  // 2026-11-24: the filter row (four counted segments + 搜索 + 新建) set the
  // page grid's width on a 360 px phone and every row ran off the right edge
  it('fits a narrow phone: nothing runs past the screen edge', async () => {
    for (const width of [320, 360]) {
      const context = await browser.newContext({
        viewport: { width, height: 760 },
        locale: 'zh-CN',
        isMobile: true,
        hasTouch: true,
      })
      const page = await context.newPage()
      await page.goto(`${base}/zh/console/collab?remote=1#pair=${token}`)
      await page.locator('a[data-ticket]').first().waitFor({ timeout: 20_000 })
      for (const filter of ['open', 'all']) {
        await page.locator(`[role=radio][data-value=${filter}]`).click()
        const past = await page.evaluate(() =>
          [...document.querySelectorAll('main *')]
            .filter((el) => el.getBoundingClientRect().right > innerWidth + 1)
            // the sticky bar itself bleeds into the page gutters on purpose;
            // what it holds must fit
            .filter((el) => !el.matches('.sticky'))
            .map((el) => `${el.tagName}.${String(el.className).slice(0, 60)}`)
            .slice(0, 3),
        )
        expect(past, `${width}px, ${filter}`).toEqual([])
      }
      if (width === 360) {
        // 2026-12-04: a sheet pins its section in the SectionStrip under its
        // header; the heading in the flow, as high (z-10) and later in the
        // page, covered it — the strip must be on top where it hangs
        await page.setViewportSize({ width, height: 300 })
        await page.locator('a[data-ticket]').first().click()
        await page.getByTestId('ticket-info-button').click()
        const sheet = page.getByTestId('ticket-info')
        await sheet.waitFor({ timeout: 10_000 })
        // scroll the first heading 20 px under the header (again on each
        // poll: the sheet may still be sliding in)
        const hits = () =>
          sheet.evaluate((root) => {
            const scroller = [...root.querySelectorAll<HTMLElement>('*')].find(
              (el) => /auto|scroll/.test(getComputedStyle(el).overflowY),
            )!
            const heading = scroller.querySelector('[data-section-title]')!
            const top = scroller.getBoundingClientRect().top
            scroller.scrollTop += heading.getBoundingClientRect().top - top + 20
            return [2, 10, 24].map(
              (dy) =>
                !!document
                  .elementFromPoint(30, top + dy)
                  ?.closest('[data-testid=section-strip]'),
            )
          })
        await expect.poll(hits, { timeout: 5_000 }).toEqual([true, true, true])
      }
      await context.close()
    }
  })
})
