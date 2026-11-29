// covers: web/src/features/host-resource-alert.tsx web/src/features/console-shell.tsx
// covers: web/src/lib/resource-alerts.ts native/wezdeck-wsl/resource_push.go
import { chromium } from '@playwright/test'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { describe, expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const stack = process.env.WEZDECK_TEST_STACK_DIR || ''
const shots = process.env.WEZDECK_RESOURCE_SHOTS || ''

describe.runIf(stack)('Global host resource alert', () => {
  it('stays visible across pages without covering the mobile tab bar', async () => {
    const browser = await chromium.launch()
    const context = await browser.newContext({
      viewport: { width: 1280, height: 800 },
      locale: 'zh-CN',
    })
    const now = Date.now()
    const resource = {
      sampled_at: now,
      system: { level: 'ok', avail_bytes: 30 * 1024 ** 3 },
      wsl: { level: 'ok', avail_bytes: 30 * 1024 ** 3 },
      memory: {
        sampled_at: now,
        level: 'ok',
        used_pct: 42,
        swap_used_pct: 0,
        pressure_axis: 'memory',
        loadavg_1: 1,
        load_level: 'ok',
        cpus: 20,
      },
    }
    await context.route('http://127.0.0.1:35791/**', async (route) => {
      const path = new URL(route.request().url()).pathname
      const body =
        path === '/api/v1/health'
          ? {
              api_version: '1',
              instance_id: 'resource-alert-test',
              ready: true,
              uptime_ms: 60_000,
              capabilities: ['remote.read', 'wsl.status'],
              observed_at: new Date().toISOString(),
            }
          : path === '/api/v1/remote/host.resources'
            ? resource
            : path === '/api/v1/wsl/status'
              ? { available: true, socket: '/tmp/test.sock', pid: 42 }
              : null
      if (!body) return route.abort()
      return route.fulfill({
        status: 200,
        contentType: 'application/json',
        headers: { 'access-control-allow-origin': '*' },
        body: JSON.stringify(body),
      })
    })
    const page = await context.newPage()
    const alert = page.getByTestId('global-resource-alert')
    try {
      if (shots) mkdirSync(shots, { recursive: true })
      await page.goto(`${base}/zh/console/sessions`)
      await page.getByTestId('keys-entry').waitFor({ timeout: 20_000 })
      expect(await alert.count()).toBe(0)

      resource.memory.level = 'crit'
      resource.memory.used_pct = 94
      await page.reload()
      await alert.waitFor({ timeout: 15_000 })
      expect(await alert.getAttribute('data-level')).toBe('crit')
      expect(await alert.innerText()).toContain('WSL 内存')
      if (shots)
        await page.screenshot({ path: join(shots, 'resource-desktop.png') })

      await page.setViewportSize({ width: 390, height: 844 })
      await page.goto(`${base}/zh/console/collab`)
      await alert.waitFor({ timeout: 15_000 })
      if (shots)
        await page.screenshot({ path: join(shots, 'resource-mobile.png') })
      const bar = await alert.boundingBox()
      const tabs = await page.locator('.tabbar-vt').boundingBox()
      expect((bar?.y ?? 0) + (bar?.height ?? 0)).toBeLessThanOrEqual(
        (tabs?.y ?? 0) + 1,
      )
      expect(
        await page.evaluate(
          () => document.documentElement.scrollWidth <= innerWidth,
        ),
      ).toBe(true)
      await alert.getByRole('link').click()
      await page.waitForURL('**/zh/console/me/host')
      await alert.waitFor()

      resource.memory.level = 'ok'
      resource.system.level = 'warn'
      await page.reload()
      await alert.waitFor()
      expect(await alert.getAttribute('data-level')).toBe('warn')

      resource.system.level = 'ok'
      resource.memory.level = 'crit'
      resource.memory.used_pct = 50
      resource.memory.swap_used_pct = 95
      resource.memory.pressure_axis = 'swap'
      await page.reload()
      await alert.waitFor()
      expect(await alert.innerText()).toContain('WSL 交换空间')

      resource.sampled_at = now - 14 * 60_000
      resource.memory.sampled_at = now - 91_000
      await page.reload()
      await alert.waitFor()
      expect(await alert.getAttribute('data-level')).toBe('unknown')
    } finally {
      await context.close()
      await browser.close()
    }
  }, 90_000)
})
