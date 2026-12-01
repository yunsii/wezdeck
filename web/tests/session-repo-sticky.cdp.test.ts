// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/repo-section-header.tsx web/src/features/session-list.tsx
import { chromium } from '@playwright/test'
import type { Browser, Page } from '@playwright/test'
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
      status: 'idle',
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

async function openList(page: Page) {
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
    return reply({})
  })
  await page.goto(`${base}/zh/console/sessions`)
  await page.locator('[data-session="beta-4"]').waitFor({ timeout: 20_000 })
}

async function scrollList(page: Page, top: number) {
  await page.locator('[data-testid="session-chats"]').evaluate((list, y) => {
    let scroller = list.parentElement
    while (
      scroller &&
      !/auto|scroll/.test(getComputedStyle(scroller).overflowY)
    )
      scroller = scroller.parentElement
    if (!scroller) throw new Error('session list scroller not found')
    scroller.scrollTop = y
  }, top)
}

async function geometry(page: Page) {
  return page.locator('[data-testid="session-chats"]').evaluate((list) => {
    let scroller = list.parentElement
    while (
      scroller &&
      !/auto|scroll/.test(getComputedStyle(scroller).overflowY)
    )
      scroller = scroller.parentElement
    if (!scroller) throw new Error('session list scroller not found')
    const repo = (key: string) =>
      document.querySelector<HTMLElement>(`[data-repo-key="/fixture/${key}"]`)!
    const heading = (key: string) =>
      repo(key).querySelector<HTMLElement>(':scope > h2')!
    const viewportTop = scroller.getBoundingClientRect().top
    const contentTop = (key: string) =>
      repo(key).getBoundingClientRect().top - viewportTop + scroller.scrollTop
    const top = (key: string) => heading(key).getBoundingClientRect().top
    const bottom = (key: string) => heading(key).getBoundingClientRect().bottom
    const mobileHead = document.querySelector<HTMLElement>('.session-list-head')
    const headBottom = mobileHead
      ? mobileHead.getBoundingClientRect().bottom
      : viewportTop
    const borderTops = [
      ...document.querySelectorAll<HTMLElement>('[data-repo-key] > h2'),
    ].map((h) => parseFloat(getComputedStyle(h).borderTopWidth))
    return {
      borderTops,
      scrollTop: scroller.scrollTop,
      scrollLeft: scroller.scrollLeft,
      horizontalOverflow: scroller.scrollWidth - scroller.clientWidth,
      scrollerTop: viewportTop,
      headBottom,
      alphaTop: top('alpha'),
      alphaBottom: bottom('alpha'),
      betaTop: top('beta'),
      betaContentTop: contentTop('beta'),
    }
  })
}

describe('Repository headings keep the scrolled list oriented', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  it('phone: pins below the toolbar, hands off, and keeps repository links clickable', async () => {
    const page = await browser.newPage({
      locale: 'zh-CN',
      viewport: { width: 390, height: 480 },
    })
    try {
      await openList(page)
      const initial = await geometry(page)
      expect(initial.horizontalOverflow).toBeLessThanOrEqual(1)
      expect(initial.scrollLeft).toBe(0)
      // one hairline at the seam: no heading draws a top border, so the
      // head's line is the only one whichever repository is pinned
      expect(initial.borderTops.every((width) => width === 0)).toBe(true)
      // the first heading already rests where it pins: no 1 px ride on the
      // first pixel of a scroll (and no drop back at the top)
      expect(initial.alphaTop).toBe(initial.headBottom - 1)
      await scrollList(page, 1)
      expect((await geometry(page)).alphaTop).toBe(initial.headBottom - 1)
      await scrollList(page, 160)
      // pinned 1 px under the head: its line covers a fractional-height gap
      await expect
        .poll(async () => (await geometry(page)).alphaTop)
        .toBe((await geometry(page)).headBottom - 1)

      const beforeHandoff = await geometry(page)
      await scrollList(
        page,
        beforeHandoff.betaContentTop -
          (beforeHandoff.headBottom - beforeHandoff.scrollerTop) -
          16,
      )
      await expect
        .poll(async () => (await geometry(page)).betaTop)
        .toBe(beforeHandoff.headBottom + 16)
      const handoff = await geometry(page)
      expect(
        Math.abs(handoff.alphaBottom - handoff.betaTop),
      ).toBeLessThanOrEqual(1)

      await scrollList(
        page,
        beforeHandoff.betaContentTop -
          (beforeHandoff.headBottom - beforeHandoff.scrollerTop) +
          80,
      )
      await expect
        .poll(async () => (await geometry(page)).betaTop)
        .toBe(beforeHandoff.headBottom - 1)
      const beta = page.locator('[data-repo-key="/fixture/beta"] > h2')
      await beta.getByTestId('repo-links-button').click()
      await page.getByTestId('repo-links-sheet').waitFor()
    } finally {
      await page.close()
    }
  })

  it('wide: pins at the split scroller top and hands off to the next repository', async () => {
    const page = await browser.newPage({
      locale: 'zh-CN',
      viewport: { width: 1280, height: 400 },
    })
    try {
      await openList(page)
      const initial = await geometry(page)
      expect(initial.horizontalOverflow).toBeLessThanOrEqual(1)
      expect(initial.scrollLeft).toBe(0)
      expect(initial.borderTops.every((width) => width === 0)).toBe(true)
      await scrollList(page, 160)
      await expect
        .poll(async () => (await geometry(page)).alphaTop)
        .toBe((await geometry(page)).headBottom)

      const beforeHandoff = await geometry(page)
      const target =
        beforeHandoff.betaContentTop -
        (beforeHandoff.headBottom - beforeHandoff.scrollerTop) -
        16
      await scrollList(page, target)
      await expect
        .poll(async () => (await geometry(page)).betaTop)
        .toBe(beforeHandoff.headBottom + 16)
      const handoff = await geometry(page)
      expect(
        Math.abs(handoff.alphaBottom - handoff.betaTop),
      ).toBeLessThanOrEqual(1)
    } finally {
      await page.close()
    }
  })
})
