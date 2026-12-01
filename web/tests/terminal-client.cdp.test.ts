// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/me-terminal.tsx web/src/lib/terminal-client.ts
import { chromium } from '@playwright/test'
import { expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

it('shows local terminal plugins, persists a switch, and keeps the old choice on failure', async () => {
  const browser = await chromium.launch()
  try {
    const context = await browser.newContext({
      viewport: { width: 390, height: 844 },
    })
    let selected = 'windows-terminal'
    let reject = false
    let writes = 0
    await context.route('http://127.0.0.1:35791/**', async (route) => {
      const url = new URL(route.request().url())
      const headers = { 'access-control-allow-origin': base }
      if (url.pathname === '/api/v1/health') {
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers,
          body: JSON.stringify({
            api_version: 'v1',
            instance_id: 'terminal-test',
            ready: true,
            capabilities: ['terminal.select'],
            observed_at: new Date().toISOString(),
          }),
        })
      }
      if (url.pathname === '/api/v1/terminal-client') {
        if (route.request().method() === 'POST') {
          writes += 1
          if (reject)
            return route.fulfill({
              status: 409,
              contentType: 'application/json',
              headers,
              body: '{"error":"plugin unavailable"}',
            })
          selected = (route.request().postDataJSON() as { id: string }).id
        }
        return route.fulfill({
          status: 200,
          contentType: 'application/json',
          headers,
          body: JSON.stringify({
            selected,
            options: [
              { id: 'wezterm', name: 'WezTerm', available: true },
              {
                id: 'windows-terminal',
                name: 'Windows Terminal',
                available: true,
              },
            ],
          }),
        })
      }
      return route.abort()
    })
    const page = await context.newPage()
    await page.goto(`${base}/zh/console/me/appearance`)
    const control = page.getByRole('radiogroup', { name: '终端应用' })
    await control.waitFor()
    await expect
      .poll(() =>
        control
          .getByRole('radio', { name: 'Windows Terminal' })
          .getAttribute('aria-checked'),
      )
      .toBe('true')
    await page.setViewportSize({ width: 320, height: 740 })
    expect(
      await page.evaluate(
        () => document.documentElement.scrollWidth <= innerWidth,
      ),
    ).toBe(true)
    expect(
      await control
        .getByRole('radio', { name: 'Windows Terminal' })
        .evaluate((button) => button.scrollWidth <= button.clientWidth),
    ).toBe(true)
    await control.getByRole('radio', { name: 'WezTerm' }).click()
    await expect
      .poll(() =>
        control
          .getByRole('radio', { name: 'WezTerm' })
          .getAttribute('aria-checked'),
      )
      .toBe('true')
    expect(writes).toBe(1)
    await page.reload()
    await control.waitFor()
    await expect
      .poll(() =>
        control
          .getByRole('radio', { name: 'WezTerm' })
          .getAttribute('aria-checked'),
      )
      .toBe('true')
    reject = true
    await control.getByRole('radio', { name: 'Windows Terminal' }).click()
    await page.getByText('plugin unavailable').waitFor()
    await expect
      .poll(() =>
        control
          .getByRole('radio', { name: 'WezTerm' })
          .getAttribute('aria-checked'),
      )
      .toBe('true')
    expect(writes).toBe(2)
    await page.goto(`${base}/zh/console/me/appearance?remote=1`)
    expect(
      await page.getByRole('radiogroup', { name: '终端应用' }).count(),
    ).toBe(0)
    await context.close()
  } finally {
    await browser.close()
  }
}, 40_000)
