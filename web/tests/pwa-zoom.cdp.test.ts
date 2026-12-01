// tier: scenario — a single-page case; runs when a change's covers select it (docs/remote-access.md "Testing locally")
// covers: web/src/features/pwa-boot.tsx web/src/lib/pwa.ts web/src/styles/base.css
import { chromium, devices } from '@playwright/test'
import type { Page } from '@playwright/test'
import { expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'
const token = process.env.WEZDECK_REMOTE_TOKEN || 'dev-client-token'

async function pinch(page: Page) {
  const cdp = await page.context().newCDPSession(page)
  const gesture = (
    type: 'touchStart' | 'touchMove' | 'touchEnd',
    ...points: Array<{ x: number; y: number }>
  ) =>
    cdp.send('Input.dispatchTouchEvent', {
      type,
      touchPoints: points.map((point, id) => ({ ...point, id })),
    })
  await gesture('touchStart', { x: 170, y: 300 }, { x: 230, y: 300 })
  for (const distance of [45, 70, 100, 140])
    await gesture(
      'touchMove',
      { x: 200 - distance, y: 300 },
      { x: 200 + distance, y: 300 },
    )
  await gesture('touchEnd')
  return cdp
}

it('allows pinch zoom in the installed app while preserving touch scrolling', async () => {
  const browser = await chromium.launch()
  try {
    for (const standalone of [false, true]) {
      const page = await browser.newPage(devices['Pixel 7'])
      await page.addInitScript((installed) => {
        Object.defineProperty(navigator, 'standalone', { value: installed })
      }, standalone)
      await page.goto(base)
      const root = page.locator('html')
      await expect
        .poll(() => root.evaluate((el) => getComputedStyle(el).touchAction))
        // Chromium canonicalizes pan-x pan-y pinch-zoom to manipulation.
        .toBe(standalone ? 'manipulation' : 'auto')
      await expect
        .poll(() => root.getAttribute('data-pwa-standalone'))
        .toBe(standalone ? '' : null)
      await page.evaluate(() => {
        const panel = document.createElement('div')
        panel.style.cssText =
          'position:fixed;inset:0;z-index:9999;overflow:auto;background:white'
        panel.id = 'gesture-probe'
        const content = document.createElement('div')
        content.style.height = '250vh'
        panel.append(content)
        document.body.append(panel)
      })
      const cdp = await page.context().newCDPSession(page)
      const gesture = (
        type: 'touchStart' | 'touchMove' | 'touchEnd',
        ...points: Array<{ x: number; y: number }>
      ) =>
        cdp.send('Input.dispatchTouchEvent', {
          type,
          touchPoints: points.map((point, id) => ({ ...point, id })),
        })
      await gesture('touchStart', { x: 200, y: 500 })
      for (const y of [455, 400, 330, 260])
        await gesture('touchMove', { x: 200, y })
      await gesture('touchEnd')
      await expect
        .poll(() =>
          page.locator('#gesture-probe').evaluate((el) => el.scrollTop),
        )
        .toBeGreaterThan(20)

      const scale = () => page.evaluate(() => window.visualViewport!.scale)
      const startScale = await scale()
      await pinch(page)
      await expect.poll(scale).toBeGreaterThan(startScale)
      await page.close()
    }
  } finally {
    await browser.close()
  }
})

it('keeps console navigation laid out at 200% zoom', async () => {
  const browser = await chromium.launch()
  try {
    const page = await browser.newPage(devices['Pixel 7'])
    await page.addInitScript(() => {
      Object.defineProperty(navigator, 'standalone', { value: true })
    })
    await page.goto(`${base}/zh/console/me/appearance?remote=1#pair=${token}`)
    await page.locator('.tabbar-vt').waitFor()
    const before = await page.locator('.tabbar-vt').evaluate((el) => {
      const rect = el.getBoundingClientRect()
      return { width: rect.width, bottom: rect.bottom }
    })
    const cdp = await page.context().newCDPSession(page)
    await cdp.send('Emulation.setPageScaleFactor', { pageScaleFactor: 2 })
    await expect
      .poll(() => page.evaluate(() => window.visualViewport!.scale))
      .toBe(2)
    const after = await page.evaluate(() => {
      const rect = document.querySelector('.tabbar-vt')!.getBoundingClientRect()
      return {
        width: rect.width,
        bottom: rect.bottom,
        viewportWidth: window.innerWidth,
        viewportHeight: window.innerHeight,
        scrollWidth: document.documentElement.scrollWidth,
      }
    })
    expect(after.width).toBeCloseTo(before.width)
    expect(after.bottom).toBeCloseTo(before.bottom)
    expect(after.width).toBe(after.viewportWidth)
    expect(after.bottom).toBe(after.viewportHeight)
    expect(after.scrollWidth).toBeLessThanOrEqual(after.viewportWidth)
    await page.close()
  } finally {
    await browser.close()
  }
})
