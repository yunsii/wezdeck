// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/repo-section-header.tsx web/src/features/session-list.tsx
import { chromium } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
import { hydrated } from './hydrated'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

const rows = ['alpha', 'beta'].flatMap((repo, repoIndex) =>
  Array.from({ length: 5 }, (_, index) => {
    const worktree = `/fixture/${repo}/wt-${index}`
    return {
      id: `${repo}-${index}`,
      title: `${repo} session ${index}`,
      name: 'codex',
      agent: 'codex',
      // the first of each runs: 进行中 holds both repositories too
      status: index === 0 ? 'running' : 'idle',
      window: `${repo}-${index}`,
      branch: `topic-${index}`,
      cwd: worktree,
      repo_root: `/fixture/${repo}`,
      worktree,
      repo,
      ts: 2_000 - repoIndex * 100 - index,
      last_prompt: '',
      transcript: true,
      desk_idle_s: 60,
    }
  }),
)

async function openList(page: Page, detail = false) {
  await page.route('http://127.0.0.1:35791/**', async (route) => {
    const request = route.request()
    const path = new URL(request.url()).pathname
    const headers = {
      'access-control-allow-origin': base,
      'access-control-allow-methods': 'GET, POST, OPTIONS',
      'access-control-allow-headers': 'content-type',
      'access-control-allow-private-network': 'true',
    }
    const reply = (json: unknown) => route.fulfill({ headers, json })
    if (request.method() === 'OPTIONS')
      return route.fulfill({ status: 204, headers })
    if (path === '/api/v1/health')
      return reply({
        api_version: 'v1',
        instance_id: 'repo-sticky-test',
        ready: true,
        capabilities: ['remote.read', 'remote.write'],
        observed_at: new Date().toISOString(),
      })
    if (path === '/api/v1/remote/sessions') return reply({ sessions: rows })
    // a detail for the opened row: an empty reply reads as a deleted
    // session, which drops it as the last opened one
    if (detail && path === '/api/v1/remote/session') {
      const { id = '' } = JSON.parse(
        new URL(request.url()).searchParams.get('args') ?? '{}',
      ) as { id?: string }
      const row = rows.find((r) => r.id === id)
      if (row)
        return reply({
          ...row,
          messages: [{ role: 'user', text: row.title }],
          total: 1,
          start: 0,
        })
    }
    return reply({})
  })
  await page.goto(`${base}/zh/console/sessions`)
  await page.locator('[data-session="beta-4"]').waitFor({ timeout: 20_000 })
}

// the list's scroller: OverlayScrollbars' viewport (it sets overflow hidden
// while it measures, so overflow alone missed it under a loaded run), or a
// plain overflow box; polled until OverlayScrollbars has taken the column
async function scrollList(page: Page, top: number) {
  await expect
    .poll(() =>
      page.locator('[data-testid="session-chats"]').evaluate((list, y) => {
        let scroller = list.parentElement
        while (
          scroller &&
          !scroller.hasAttribute('data-overlayscrollbars-viewport') &&
          !/auto|scroll/.test(getComputedStyle(scroller).overflowY)
        )
          scroller = scroller.parentElement
        if (!scroller) return false
        scroller.scrollTop = y
        return true
      }, top),
    )
    .toBe(true)
}

async function geometry(page: Page) {
  return page.locator('[data-testid="session-chats"]').evaluate((list) => {
    let scroller = list.parentElement
    while (
      scroller &&
      !scroller.hasAttribute('data-overlayscrollbars-viewport') &&
      !/auto|scroll/.test(getComputedStyle(scroller).overflowY)
    )
      scroller = scroller.parentElement
    if (!scroller) throw new Error('session list scroller not found')
    const repo = (key: string) =>
      document.querySelector<HTMLElement>(`[data-repo-key="/fixture/${key}"]`)!
    const viewportTop = scroller.getBoundingClientRect().top
    const contentTop = (key: string) =>
      repo(key).getBoundingClientRect().top - viewportTop + scroller.scrollTop
    const mobileHead = document.querySelector<HTMLElement>('.session-list-head')
    const headBottom = mobileHead
      ? mobileHead.getBoundingClientRect().bottom
      : viewportTop
    const borderTops = [
      ...document.querySelectorAll<HTMLElement>('[data-repo-key] > h2'),
    ].map((h) => parseFloat(getComputedStyle(h).borderTopWidth))
    const strip = document.querySelector<HTMLElement>(
      '[data-testid="section-strip"]',
    )
    const shown = strip?.querySelector<HTMLElement>(
      '[data-testid="section-strip-title"]',
    )
    return {
      borderTops,
      scrollTop: scroller.scrollTop,
      scrollLeft: scroller.scrollLeft,
      horizontalOverflow: scroller.scrollWidth - scroller.clientWidth,
      scrollerTop: viewportTop,
      headBottom,
      stripTop: strip ? strip.getBoundingClientRect().top : null,
      stripText: shown?.textContent.trim() ?? null,
      betaContentTop: contentTop('beta'),
    }
  })
}

/** a smooth scroll has come to rest */
async function settled(page: Page) {
  let last = -1
  await expect
    .poll(
      async () => {
        const top = (await geometry(page)).scrollTop
        const still = top === last
        last = top
        return still
      },
      { interval: 150 },
    )
    .toBe(true)
  // the strip reacts on the next frame
  await page.waitForTimeout(100)
}

/** a one-finger sideways drag across the middle of the screen (the list
 * scrolled: its top, where swipeList starts, is off screen) */
async function swipeAcross(page: Page, x: number, dx: number) {
  const cdp = await page.context().newCDPSession(page)
  const at = (step: number) => [{ x: x + (dx * step) / 8, y: 300 }]
  const send = (type: string, touchPoints: Array<object>) =>
    cdp.send('Input.dispatchTouchEvent', { type, touchPoints } as never)
  await send('touchStart', at(0))
  for (let step = 1; step <= 8; step++) await send('touchMove', at(step))
  await send('touchEnd', [])
  await cdp.detach()
}

async function pinsAndHandsOff(
  page: Page,
  edge: 'head' | 'scroller',
  detail = false,
) {
  await openList(page, detail)
  const initial = await geometry(page)
  expect(initial.horizontalOverflow).toBeLessThanOrEqual(1)
  expect(initial.scrollLeft).toBe(0)
  // one hairline at the seam: no title draws a top border
  expect(initial.borderTops.every((width) => width === 0)).toBe(true)
  await scrollList(page, 160)
  await expect.poll(async () => (await geometry(page)).stripText).toBe('alpha')
  // the strip hangs from the bar: right under the head (phone), at the
  // split column's top (wide; polled: the column's scroller is the page's
  // until OverlayScrollbars takes over)
  const offset = async () => {
    const at = await geometry(page)
    const edgeTop = edge === 'head' ? at.headBottom : at.scrollerTop
    return Math.abs(at.stripTop! - edgeTop)
  }
  await expect.poll(offset).toBeLessThanOrEqual(1)
  const pinned = await geometry(page)
  await scrollList(
    page,
    pinned.betaContentTop - (pinned.headBottom - pinned.scrollerTop) + 80,
  )
  await expect.poll(async () => (await geometry(page)).stripText).toBe('beta')
}

/** On a touch page: a sideways swipe to another view and back keeps the
 * pinned title in place, and back on 全部 the last opened row is in view */
async function swipeAndReturn(browser: Browser) {
  // a sideways swipe to another view and back, on a touch page
  const touch = await browser.newPage({
    locale: 'zh-CN',
    viewport: { width: 390, height: 480 },
    hasTouch: true,
  })
  try {
    await pinsAndHandsOff(touch, 'head', true)
    // the pinned title keeps its place every frame of the swipe — measured
    // against the sliding track, its gutters went a screen off and the
    // right-hand icon sat at the left (2026-12-04)
    await touch.evaluate(() => {
      const w = window as unknown as { faces: Array<string> }
      w.faces = []
      const tick = () => {
        const el = document.querySelector<HTMLElement>(
          '[data-testid=section-strip-title]',
        )
        const strip = el?.closest('[data-testid=section-strip]')
        if (el && strip) {
          const box = strip.getBoundingClientRect()
          const rect = el.getBoundingClientRect()
          w.faces.push(
            `${Math.round(rect.left - box.left)},${Math.round(box.right - rect.right)}`,
          )
        }
        requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    const tabs = touch.getByTestId('session-view-tabs')
    const selected = () =>
      tabs.locator('[aria-selected=true]').getAttribute('data-view')
    const from = await selected()
    await swipeAcross(touch, 80, 220)
    await expect.poll(selected).not.toBe(from)
    await swipeAcross(touch, 310, -220)
    await expect.poll(selected).toBe(from)
    await touch.waitForTimeout(300)
    const faces = await touch.evaluate(
      () => (window as unknown as { faces: Array<string> }).faces,
    )
    expect(new Set(faces)).toEqual(new Set(['0,0']))
    // the last opened row, off screen: back on 全部 from 进行中 it is in
    // view from the first frame (it stayed wherever the list put it)
    await touch.locator('[data-session="beta-4"]').click()
    await touch.waitForURL('**/console/sessions/beta-4')
    // recorded as last opened first (a back in the same frame left
    // before that)
    await expect
      .poll(() =>
        touch.evaluate(() => localStorage.getItem('wezdeck-last-session')),
      )
      .toBe('beta-4')
    await touch.goBack()
    await touch.locator('[data-session="beta-4"]').waitFor()
    await touch.waitForTimeout(400)
    await scrollList(touch, 0)
    await tabs.locator('[data-view=running]').click()
    await expect.poll(selected).toBe('running')
    await touch.evaluate(() => {
      const w = window as unknown as { seen: Array<boolean> }
      w.seen = []
      const tick = () => {
        const row = document.querySelector(
          '[data-testid=session-chats] [data-session="beta-4"]',
        )
        if (row) {
          const head =
            document
              .querySelector('.session-list-head')
              ?.getBoundingClientRect().bottom ?? 0
          const rect = row.getBoundingClientRect()
          w.seen.push(rect.top >= head && rect.bottom <= window.innerHeight)
        }
        if (w.seen.length < 20) requestAnimationFrame(tick)
      }
      requestAnimationFrame(tick)
    })
    await tabs.locator('[data-view=all]').click()
    await touch.waitForTimeout(800)
    const seen = await touch.evaluate(
      () => (window as unknown as { seen: Array<boolean> }).seen,
    )
    expect(seen.length).toBe(20)
    expect(seen.every(Boolean), JSON.stringify(seen)).toBe(true)
  } finally {
    await touch.close()
  }
}

describe('Repository titles keep the scrolled list oriented', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  it('phone: the strip under the toolbar rolls to the next repository and keeps its menu', async () => {
    const page = await browser.newPage({
      locale: 'zh-CN',
      viewport: { width: 390, height: 480 },
    })
    try {
      await pinsAndHandsOff(page, 'head')
      // another view regroups the list under the strip: its first title
      // shows at once, it does not roll in (2026-12-04: it rolled on
      // every switch)
      await scrollList(page, 0)
      await expect
        .poll(async () => (await geometry(page)).stripText)
        .toBe('alpha')
      await page.evaluate(() => {
        const w = window as unknown as { rolls: number }
        w.rolls = 0
        new MutationObserver((records) => {
          for (const record of records)
            for (const node of record.addedNodes)
              if (
                node instanceof HTMLElement &&
                node.matches('.section-strip-in, .section-strip-out')
              )
                w.rolls++
        }).observe(document.body, { childList: true, subtree: true })
      })
      const tabs = page.getByTestId('session-view-tabs')
      for (const view of ['running', 'all', 'running', 'all']) {
        await tabs.locator(`[data-view=${view}]`).click()
        await expect
          .poll(() =>
            tabs.locator('[aria-selected=true]').getAttribute('data-view'),
          )
          .toBe(view)
        await page.waitForTimeout(250)
      }
      expect((await geometry(page)).stripText).toBe('alpha')
      expect(
        await page.evaluate(
          () => (window as unknown as { rolls: number }).rolls,
        ),
      ).toBe(0)
      const at = await geometry(page)
      await scrollList(
        page,
        at.betaContentTop - (at.headBottom - at.scrollerTop) + 80,
      )
      await expect
        .poll(async () => (await geometry(page)).stripText)
        .toBe('beta')
      // the pinned title is the title itself: its menu holds the links
      await hydrated(page)
      const strip = page.getByTestId('section-strip')
      await strip.click({ button: 'right' })
      await page.getByTestId('repo-context-menu').waitFor()
      await page.getByTestId('repo-menu-links').click()
      await page.getByTestId('repo-links-sheet').waitFor()
      // a tap is a jump: the links stay in the menu
      await page.keyboard.press('Escape')
      await page.getByTestId('repo-links-sheet').waitFor({ state: 'hidden' })
      const before = (await geometry(page)).scrollTop
      await strip.getByRole('button').first().click()
      await expect
        .poll(async () => (await geometry(page)).scrollTop)
        .toBeLessThan(before)
      await expect(page.getByTestId('repo-links-sheet').count()).resolves.toBe(
        0,
      )
      // the jump lands the title on the edge: the strip shows that title,
      // not the one before it (2026-12-04: a title resting exactly on the
      // edge did not count as pinned, so the previous one covered it)
      await settled(page)
      expect((await geometry(page)).stripText).toBe('beta')
      // the same from the title in the list, under alpha's strip
      await scrollList(page, 160)
      await expect
        .poll(async () => (await geometry(page)).stripText)
        .toBe('alpha')
      await page
        .locator('[data-repo-key="/fixture/beta"] > h2')
        .getByTestId('repo-title')
        .click()
      await settled(page)
      expect((await geometry(page)).stripText).toBe('beta')
    } finally {
      await page.close()
    }
    await swipeAndReturn(browser)
  }, 30_000)

  // beta-4 is not in 进行中, beta-0 is in both views: its row stays
  // present across the switch yet comes back in a fresh, top-scrolled list
  // (a desk saw no reveal at all, 2026-12-04)
  it.each([
    ['beta-4', 'beta'],
    // placed at the list's bottom edge: alpha still holds the top
    ['beta-0', 'alpha'],
  ])(
    'wide: the strip at the split column top rolls to the next repository (%s open)',
    async (open, top) => {
      const page = await browser.newPage({
        locale: 'zh-CN',
        viewport: { width: 1280, height: 400 },
      })
      try {
        await pinsAndHandsOff(page, 'scroller')
        // a view switch bringing the open session's row back jumps to it:
        // the reveal's smooth scroll is for opening a session, and it ran on
        // every 进行中 → 全部 too (2026-12-04)
        await page.locator(`[data-session="${open}"]`).click()
        await page.waitForURL(`**/console/sessions/${open}`)
        const tabs = page.getByTestId('session-view-tabs')
        await tabs.locator('[data-view=running]').click()
        await expect
          .poll(() =>
            page
              .locator('[data-view=running][data-testid=session-chats]')
              .count(),
          )
          .toBe(1)
        await scrollList(page, 0)
        // each painted frame (read in a task posted from rAF, after layout
        // and paint): once the row is back it is in the list's view, and the
        // strip already names its repository — computed before the first
        // paint, not jumped to a frame later (a desk saw it flash, 2026-12-04)
        await page.evaluate((id) => {
          const w = window as unknown as { frames: Array<string> }
          w.frames = []
          const channel = new MessageChannel()
          channel.port1.onmessage = () => {
            const row = document.querySelector(
              `[data-view=all] [data-session="${id}"]`,
            )
            let node = row?.parentElement ?? null
            while (
              node &&
              !node.hasAttribute('data-overlayscrollbars-viewport') &&
              !/auto|scroll/.test(getComputedStyle(node).overflowY)
            )
              node = node.parentElement
            if (row && node) {
              const box = node.getBoundingClientRect()
              const rect = row.getBoundingClientRect()
              const strip = document
                .querySelector('[data-testid=section-strip-title]')
                ?.textContent.trim()
              w.frames.push(
                `${rect.top >= box.top && rect.bottom <= box.bottom + 1 ? 'in' : 'out'}:${strip ?? '-'}`,
              )
            }
            if (w.frames.length < 30)
              requestAnimationFrame(() => channel.port2.postMessage(0))
          }
          requestAnimationFrame(() => channel.port2.postMessage(0))
        }, open)
        await tabs.locator('[data-view=all]').click()
        await page.waitForTimeout(1200)
        const frames = await page.evaluate(
          () => (window as unknown as { frames: Array<string> }).frames,
        )
        expect(new Set(frames), JSON.stringify(frames)).toEqual(
          new Set([`in:${top}`]),
        )
      } finally {
        await page.close()
      }
    },
    30_000,
  )
})
