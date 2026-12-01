// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/console-shell.tsx
// covers: web/src/features/console-viewport-return.ts
import { chromium } from '@playwright/test'
import type { Route } from '@playwright/test'
import { expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

it('keeps a mobile session detail steady through a transient foreground viewport shrink', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({
      locale: 'zh-CN',
      viewport: { width: 390, height: 714 },
    })
    const row = {
      id: 'return-demo',
      title: 'Session return',
      name: 'codex',
      agent: 'codex',
      status: 'idle',
      window: 'return-demo',
      branch: 'main',
      cwd: '/fixture/return',
      repo_root: '/fixture/return',
      worktree: '/fixture/return',
      repo: 'return',
      ts: Date.now(),
      last_prompt: 'A long conversation',
      transcript: true,
      desk_idle_s: 60,
    }
    const messages = Array.from({ length: 60 }, (_, index) => ({
      role: index % 2 ? 'assistant' : 'user',
      text: `Message ${index}: ${'long text '.repeat(18)}`,
    }))
    const runtime = (route: Route) => {
      const path = new URL(route.request().url()).pathname
      const headers = {
        'access-control-allow-origin': base,
        'access-control-allow-methods': 'GET, POST, OPTIONS',
        'access-control-allow-headers': 'content-type',
        'access-control-allow-private-network': 'true',
      }
      const reply = (json: unknown) => route.fulfill({ headers, json })
      if (route.request().method() === 'OPTIONS')
        return route.fulfill({ status: 204, headers })
      if (path === '/api/v1/health')
        return reply({
          api_version: 'v1',
          instance_id: 'return-test',
          ready: true,
          capabilities: ['remote.read', 'remote.write'],
          observed_at: new Date().toISOString(),
        })
      if (path === '/api/v1/remote/sessions') return reply({ sessions: [row] })
      if (path === '/api/v1/remote/session.skills') return reply({ skills: [] })
      if (path === '/api/v1/remote/session')
        return reply({ ...row, start: 0, total: messages.length, messages })
      return reply({})
    }
    await page.route('http://127.0.0.1:35791/**', runtime)
    await page.route('http://127.0.0.1:9/**', runtime)
    await page.goto(`${base}/zh/console/sessions/${row.id}`)
    await page.getByTestId('session-header').waitFor({ timeout: 15_000 })
    await expect
      .poll(() => page.locator('[data-msg]').count(), { timeout: 10_000 })
      .toBeGreaterThanOrEqual(6)
    expect(await page.locator('[data-msg]').count()).toBeLessThan(
      messages.length,
    )
    const measure = () =>
      page.evaluate(() => {
        const shell = document.querySelector<HTMLElement>('main[data-deck]')!
        const scroller = document.querySelector<HTMLElement>('.vt-page')!
        return {
          inner: innerHeight,
          visual: Math.round(visualViewport!.height),
          shell: Math.round(shell.getBoundingClientRect().height),
          client: scroller.clientHeight,
          top: scroller.scrollTop,
        }
      })
    await expect.poll(async () => (await measure()).top).toBeGreaterThan(300)
    await page.waitForTimeout(250)
    const before = await measure()
    await page.evaluate(() => {
      Object.defineProperty(visualViewport!, 'height', {
        configurable: true,
        get: () => 714,
      })
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'hidden',
      })
      document.dispatchEvent(new Event('visibilitychange'))
      Object.defineProperty(document, 'visibilityState', {
        configurable: true,
        get: () => 'visible',
      })
      document.dispatchEvent(new Event('visibilitychange'))
    })
    await page.setViewportSize({ width: 390, height: 658 })
    const during = await page.evaluate(
      () =>
        new Promise<{
          inner: number
          visual: number
          shell: number
          client: number
          top: number
        }>((resolve) =>
          requestAnimationFrame(() => {
            const shell =
              document.querySelector<HTMLElement>('main[data-deck]')!
            const scroller = document.querySelector<HTMLElement>('.vt-page')!
            resolve({
              inner: innerHeight,
              visual: Math.round(visualViewport!.height),
              shell: Math.round(shell.getBoundingClientRect().height),
              client: scroller.clientHeight,
              top: scroller.scrollTop,
            })
          }),
        ),
    )
    expect(during).toEqual({
      inner: 658,
      visual: 714,
      shell: 714,
      client: before.client,
      top: before.top,
    })
    await page.setViewportSize({ width: 390, height: 714 })
    await expect.poll(async () => (await measure()).shell).toBe(714)
    await expect
      .poll(() =>
        page.evaluate(
          () =>
            document.querySelector<HTMLElement>('main[data-deck]')!.style
              .height,
        ),
      )
      .toBe('')
    await page.evaluate(() =>
      Object.defineProperty(visualViewport!, 'height', {
        configurable: true,
        get: () => 431,
      }),
    )
    await page.setViewportSize({ width: 390, height: 431 })
    expect(await measure()).toMatchObject({
      inner: 431,
      visual: 431,
      shell: 431,
    })
  } finally {
    await browser.close()
  }
}, 25_000)
