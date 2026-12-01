// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/chat-command.tsx web/src/features/chat-thread.tsx
import { chromium } from '@playwright/test'
import { expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

it('renders a long Claude API error immediately within the mobile thread', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage({
      viewport: { width: 320, height: 760 },
      locale: 'zh-CN',
    })
    const session = {
      id: 'claude-error',
      agent: 'claude',
      status: 'idle',
      title: 'API error test',
      cwd: '/tmp/repo',
      repo_root: '/tmp/repo',
      ts: Date.now(),
    }
    const error = `API Error: Verification required. https://example.test/${'x'.repeat(900)}\nAsk an organization administrator to verify the account.`
    await page.route('http://127.0.0.1:35791/**', async (route) => {
      const url = new URL(route.request().url())
      const reply = (json: unknown) =>
        route.fulfill({ headers: { 'access-control-allow-origin': '*' }, json })
      if (url.pathname === '/api/v1/health')
        return reply({
          api_version: '1',
          instance_id: 'claude-error-test',
          ready: true,
          capabilities: ['remote.read'],
          observed_at: new Date().toISOString(),
        })
      if (url.pathname === '/api/v1/remote/sessions')
        return reply({ sessions: [session] })
      if (url.pathname === '/api/v1/remote/session')
        return reply({
          ...session,
          start: 0,
          total: 2,
          span: 'full',
          messages: [
            { role: 'user', text: 'Test request' },
            { role: 'system', kind: 'error', text: error },
          ],
        })
      return route.abort()
    })
    await page.goto(`${base}/zh/console/sessions/${session.id}`)
    const card = page.getByTestId('api-error')
    await card.waitFor({ timeout: 8_000 })
    expect(await card.getByRole('button').count()).toBe(0)
    const body = card.locator('pre')
    expect(await body.innerText()).toBe(error)
    expect(await card.locator('pre').count()).toBe(1)
    expect(
      await body.evaluate((el) => ({
        fitsWidth: el.scrollWidth <= el.clientWidth,
        fitsHeight: el.scrollHeight <= el.clientHeight,
      })),
    ).toEqual({ fitsWidth: true, fitsHeight: true })
    expect((await card.boundingBox())!.width).toBeLessThanOrEqual(320)
  } finally {
    await browser.close()
  }
})
