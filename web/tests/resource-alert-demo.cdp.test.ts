// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/resource-alert-demo.tsx web/src/features/resource-alert-preview.tsx
// covers: web/src/features/host-resource-alert.tsx web/src/features/console-shell.tsx
// covers: web/src/components/deck/global-banner.tsx web/src/components/deck/dock.tsx
import { chromium } from '@playwright/test'
import { describe, expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

describe('Global resource alert demo', () => {
  for (const width of [390, 1280]) {
    it(`opens the real shell banner as the top row, covering no dock, at ${width}px`, async () => {
      const browser = await chromium.launch()
      const page = await browser.newPage({
        // a short phone so the page scrolls and the held place is tested
        viewport: { width, height: width < 768 ? 420 : 844 },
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
        // read some way down (when the page scrolls) so holding the place
        // has something to hold: the middle element must not move
        const reading = await page.locator('.vt-page').evaluate((el) => {
          el.scrollTop = Math.min(200, el.scrollHeight - el.clientHeight)
          const box = el.getBoundingClientRect()
          const node = document.elementFromPoint(
            box.left + box.width / 2,
            box.top + box.height / 2,
          )
          if (el.scrollTop <= 0 || !node || !el.contains(node)) return null
          node.setAttribute('data-reading-anchor', '')
          return node.getBoundingClientRect().top
        })

        const cpuButton = detail.getByRole('button', { name: 'CPU 警告' })
        await expect
          .poll(async () => {
            await cpuButton.press('Enter')
            return cpuButton.getAttribute('aria-pressed')
          })
          .toBe('true')
        await banner.waitFor({ timeout: 5_000 })
        // measured at rest: the strip slides open (global-banner.tsx)
        await page
          .locator('[data-testid=global-banner]:not([data-sliding])')
          .waitFor()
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
            top: rect.top,
            bottom: rect.bottom,
            flag: document.documentElement.dataset.globalBanner,
          }
        })
        // the shell's top row: in flow, edge to edge, at the very top
        expect(geometry.position).not.toBe('fixed')
        expect(geometry.width).toBe(width)
        expect(geometry.top).toBe(0)
        expect(geometry.flag).toBe('resource')
        // nothing covers a dock (tab bar / composer): the middle of each
        // visible dock hits the dock itself, and none sits under the banner
        const docks = await page.evaluate(
          (bannerBottom) =>
            [...document.querySelectorAll<HTMLElement>('[data-dock]')]
              .filter((el) => el.getClientRects().length > 0)
              .map((el) => {
                const box = el.getBoundingClientRect()
                const hit = document.elementFromPoint(
                  box.left + box.width / 2,
                  box.top + Math.min(box.height / 2, 12),
                )
                return {
                  covered: !hit || !el.contains(hit),
                  underBanner: box.top < bannerBottom - 0.5,
                }
              }),
          geometry.bottom,
        )
        for (const dock of docks)
          expect(dock).toEqual({ covered: false, underBanner: false })
        // the phone page scrolls at 420 px: the hold is really exercised
        if (width < 768) expect(reading).not.toBeNull()
        if (reading !== null)
          await expect
            .poll(() =>
              page
                .locator('[data-reading-anchor]')
                .evaluate((el) => Math.round(el.getBoundingClientRect().top)),
            )
            .toBe(Math.round(reading))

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
