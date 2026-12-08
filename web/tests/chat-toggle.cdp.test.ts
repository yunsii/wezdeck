// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/chat-scroll.ts web/src/features/chat-tools.tsx web/src/features/chat-thread.tsx
// covers: web/src/features/chat-jump-trace.ts web/src/features/chat-panel-hold.ts
import { chromium } from '@playwright/test'
import type { Browser, BrowserContext, Page } from '@playwright/test'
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

describe('Trackpad scroll', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  // A Pad's trackpad (Android) scrolls the thread with no wheel, touch or
  // key event: only the scroll itself. Read as "still at the bottom", the
  // next arrival pulled the reader back down — 「往上翻了几下才滚动上去」
  // (2026-12-03). A scroll away from the end that no code wrote is the
  // reader, traced as chat-scroll-intent via scroll.
  it('a scroll up with no input event (a trackpad) unpins; arrivals leave it up', async () => {
    const context = await browser.newContext({
      viewport: { width: 390, height: 480 },
      locale: 'zh-CN',
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/interactions#tools-arriving`)
    const demo = page.getByTestId('tools-demo')
    await demo.waitFor({ timeout: 20_000 })
    await page.waitForTimeout(2_000) // a few calls in, following the bottom
    const result = await demo.evaluate(
      (root) =>
        new Promise<{ gap: number; arrived: number } | { error: string }>(
          (done) => {
            const el = root.querySelector<HTMLElement>('.overflow-y-auto')!
            const gap = () => el.scrollHeight - el.clientHeight - el.scrollTop
            if (gap() > 4) return done({ error: `not at bottom: ${gap()}` })
            const count = () => root.querySelectorAll('[data-msg]').length
            const before = count()
            // the trackpad: small steps up, a frame apart, no event but scroll
            let steps = 0
            const step = () => {
              el.scrollTop -= 60
              if (++steps < 10) requestAnimationFrame(step)
            }
            requestAnimationFrame(step)
            setTimeout(
              () => done({ gap: gap(), arrived: count() - before }),
              2_500,
            )
          },
        ),
    )
    if ('error' in result) throw new Error(result.error)
    expect(result.arrived, 'calls kept arriving').toBeGreaterThan(0)
    expect(result.gap, 'still up where the reader went').toBeGreaterThan(300)
    const intents = await page.evaluate(() => {
      window.dispatchEvent(new Event('pagehide'))
      const saved = JSON.parse(
        localStorage.getItem('wezdeck-trace-previous') ?? '{}',
      ) as { events?: Array<{ kind: string; data?: Record<string, unknown> }> }
      return (saved.events ?? [])
        .filter((event) => event.kind === 'chat-scroll-intent')
        .map((event) => event.data)
    })
    expect(intents).toEqual([{ via: 'scroll' }])
    await context.close()
  })
})

// A running session whose newest run is open (live): the reader opens one
// call's output, then the run's last call returns. The run used to collapse
// as it stopped being live, unmounting the opened call under the reader's
// finger; the row hold then read the gone row at 0 and dragged the thread up
// ~2000 px (phone diag 2026-12-04: panel-toggle drift −494).
async function mockLiveRun(context: BrowserContext) {
  const cors = { 'access-control-allow-origin': '*' }
  const output = Array.from({ length: 30 }, (_, i) => `line ${i}`).join('\n')
  const filler = Array.from({ length: 12 }, (_, i) => ({
    role: 'assistant',
    text: `第 ${i} 条回复，撑出可以滚动的会话高度。`.repeat(4),
  }))
  const state = { done: false }
  const messages = () => [
    { role: 'user', text: '查一下线上产品清单' },
    ...filler,
    // earlier calls of the run: a live run shows only its newest three
    ...['auth status', 'whoami'].map((command) => ({
      role: 'tool',
      tool: 'Bash',
      kind: 'command',
      text: `Bash coco-cli ${command}`,
      result: 'ok',
    })),
    {
      role: 'tool',
      tool: 'Bash',
      kind: 'command',
      text: 'Bash coco-cli products list',
      result: output,
    },
    state.done
      ? {
          role: 'tool',
          tool: 'Bash',
          kind: 'command',
          text: 'Bash coco-cli products get',
          result: 'ok',
        }
      : {
          role: 'tool',
          tool: 'Bash',
          kind: 'command',
          text: 'Bash coco-cli products get',
          pending: true,
        },
  ]
  await context.route('http://127.0.0.1:35791/**', async (route) => {
    const url = new URL(route.request().url())
    const json = (body: unknown) =>
      route.fulfill({
        contentType: 'application/json',
        headers: cors,
        body: JSON.stringify(body),
      })
    if (url.pathname === '/api/v1/health')
      return json({
        api_version: '1',
        instance_id: 'live-run-test',
        ready: true,
        uptime_ms: 60_000,
        capabilities: ['remote.read'],
        observed_at: new Date().toISOString(),
      })
    const row = {
      id: 'live-run',
      agent: 'claude',
      status: 'running',
      title: '运行中展开工具',
      cwd: '/tmp/repo',
      repo_root: '/tmp/repo',
      ts: Date.now(),
    }
    if (url.pathname === '/api/v1/remote/sessions')
      return json({ sessions: [row] })
    if (url.pathname === '/api/v1/remote/session') {
      const all = messages()
      return json({
        ...row,
        total: all.length,
        start: 0,
        span: 'full',
        messages: all,
      })
    }
    return route.abort()
  })
  return state
}

describe('A call opened in a live run', () => {
  let browser: Browser
  beforeAll(async () => {
    browser = await chromium.launch()
  })
  afterAll(async () => {
    await browser.close()
  })

  it('stays open, and in place, when the run finishes', async () => {
    // a tap on one call inside, or on the run's own header line
    for (const tap of ['call', 'run'] as const) {
      const context = await browser.newContext({
        viewport: { width: 390, height: 844 },
        locale: 'zh-CN',
        hasTouch: true,
      })
      const state = await mockLiveRun(context)
      const page = await context.newPage()
      await page.goto(`${base}/zh/console/sessions/live-run`)
      const run = page.locator('[data-role=tool] button[aria-expanded]').first()
      const call = page.locator('[data-role=tool] button[aria-expanded]', {
        hasText: 'products list',
      })
      const target = tap === 'call' ? call : run
      await call.waitFor({ timeout: 20_000 })
      await page.waitForTimeout(800)
      if (tap === 'call') {
        // the live run's earlier calls open from its "N earlier" line
        const hidden = page.getByText('coco-cli auth status')
        expect(await hidden.count(), 'only the newest three').toBe(0)
        const more = page.getByRole('button', { name: /1 个更早的调用/ })
        const at = await more.evaluate((node) =>
          Math.round(node.getBoundingClientRect().top),
        )
        await more.click()
        await expect.poll(() => hidden.count()).toBe(1)
        await page.waitForTimeout(600)
        const less = page.getByRole('button', { name: /收起更早的调用/ })
        expect(await less.getAttribute('aria-expanded')).toBe('true')
        const now = await less.evaluate((node) =>
          Math.round(node.getBoundingClientRect().top),
        )
        expect(Math.abs(now - at), 'the line stays').toBeLessThan(4)
      }
      await target.click()
      await expect.poll(() => target.getAttribute('aria-expanded')).toBe('true')
      await page.waitForTimeout(600)
      const top = () =>
        target.evaluate((node) => Math.round(node.getBoundingClientRect().top))
      const before = await top()
      state.done = true
      // the run is no longer live once the result is in: its lights go
      await expect
        .poll(() => page.locator('[data-role=tool] .led-running').count(), {
          timeout: 10_000,
        })
        .toBe(0)
      await page.waitForTimeout(800)
      expect(await run.getAttribute('aria-expanded'), `${tap}: run open`).toBe(
        'true',
      )
      expect(await target.count(), `${tap}: still there`).toBe(1)
      expect(await target.getAttribute('aria-expanded')).toBe('true')
      expect(
        Math.abs((await top()) - before),
        `${tap}: the row stays`,
      ).toBeLessThan(4)
      await context.close()
    }
  }, 90_000)
})
