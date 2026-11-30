// covers: web/src/features/resource-alert-demo.tsx web/src/features/resource-alert-preview.tsx
// covers: web/src/features/host-resource-alert.tsx web/src/features/console-shell.tsx
import { chromium } from '@playwright/test'
import { describe, expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

describe('Global resource alert demo', () => {
  for (const width of [390, 1280]) {
    it(`opens the real shell banner without moving the page at ${width}px`, async () => {
      const browser = await chromium.launch()
      const page = await browser.newPage({
        viewport: { width, height: 844 },
        locale: 'zh-CN',
      })
      try {
        await page.goto(`${base}/zh/console/me/interactions#resource-alert`)
        if (width >= 1280)
          await page.getByTestId('interaction-detail-scroll').waitFor()
        const detail = page.getByTestId('interaction-detail')
        await detail
          .getByRole('button', { name: 'CPU 警告' })
          .waitFor({ timeout: 10_000 })
        const banner = page.getByTestId('global-resource-alert')
        await expect.poll(() => banner.count()).toBe(0)
        const pageHeight = await page
          .locator('.vt-page')
          .evaluate((el) => el.clientHeight)

        const cpuButton = detail.getByRole('button', { name: 'CPU 警告' })
        await expect
          .poll(async () => {
            await cpuButton.press('Enter')
            return cpuButton.getAttribute('aria-pressed')
          })
          .toBe('true')
        await banner.waitFor({ timeout: 5_000 })
        expect(await banner.getAttribute('data-level')).toBe('warn')
        expect(await banner.getAttribute('data-preview')).toBe('true')
        expect(await detail.getByTestId('global-resource-alert').count()).toBe(
          0,
        )
        const geometry = await banner.evaluate((el) => {
          const rect = el.getBoundingClientRect()
          return {
            position: getComputedStyle(el).position,
            width: rect.width,
            bottom: rect.bottom,
          }
        })
        expect(geometry.position).toBe('fixed')
        expect(geometry.width).toBe(width)
        expect(geometry.bottom).toBeLessThanOrEqual(
          844 - (width < 768 ? 70 : 30),
        )
        expect(
          await page.locator('.vt-page').evaluate((el) => el.clientHeight),
        ).toBe(pageHeight)

        await detail.getByRole('button', { name: '内存严重' }).click()
        await expect.poll(() => banner.getAttribute('data-level')).toBe('crit')
        await detail.getByRole('button', { name: '主机离线' }).click()
        await expect
          .poll(() => banner.getAttribute('data-level'))
          .toBe('offline')
        await detail.getByRole('button', { name: '多告警' }).click()
        expect(await banner.innerText()).toContain('+1')
        await detail.getByRole('button', { name: '正常' }).click()
        await expect.poll(() => banner.count()).toBe(0)

        await detail.getByRole('button', { name: 'CPU 警告' }).click()
        if (width < 768)
          await page
            .getByRole('button', { name: '返回', exact: true })
            .click({ timeout: 5_000 })
        else
          await page
            .locator('button[data-interaction=claude-ask]')
            .click({ timeout: 5_000 })
        await expect
          .poll(() => page.locator('[data-preview=true]').count())
          .toBe(0)
      } finally {
        await browser.close()
      }
    }, 30_000)
  }

  it('uses the same shell banner for the status feedback demo', async () => {
    const browser = await chromium.launch()
    const page = await browser.newPage({
      viewport: { width: 1280, height: 844 },
      locale: 'zh-CN',
    })
    try {
      await page.goto(`${base}/zh/console/me/interactions#status-feedback`)
      const detail = page.getByTestId('interaction-detail')
      const critical = detail.getByRole('button', { name: '严重告警' })
      await critical.waitFor({ timeout: 10_000 })
      const banner = page.getByTestId('global-resource-alert')
      await expect.poll(() => banner.count()).toBe(1)
      expect(await banner.getAttribute('data-preview')).toBe('true')
      expect(await detail.getByTestId('global-resource-alert').count()).toBe(0)
      await expect
        .poll(async () => {
          await critical.click()
          return critical.getAttribute('aria-pressed')
        })
        .toBe('true')
      await expect.poll(() => banner.getAttribute('data-level')).toBe('crit')
      expect(await banner.count()).toBe(1)
    } finally {
      await browser.close()
    }
  }, 30_000)
})
