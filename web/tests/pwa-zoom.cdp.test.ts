// covers: web/src/features/pwa-boot.tsx web/src/lib/pwa.ts web/src/styles/base.css
import { chromium, devices } from '@playwright/test'
import { expect, it } from 'vitest'

const base = process.env.WEZDECK_REMOTE_URL || 'http://127.0.0.1:3018'

it('keeps the installed app at 1× while preserving touch scrolling', async () => {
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
        .toBe(standalone ? 'pan-x pan-y' : 'auto')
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
      const scale = () => page.evaluate(() => window.visualViewport!.scale)
      const startScale = await scale()
      await gesture('touchStart', { x: 170, y: 300 }, { x: 230, y: 300 })
      for (const distance of [45, 70, 100, 140])
        await gesture(
          'touchMove',
          { x: 200 - distance, y: 300 },
          { x: 200 + distance, y: 300 },
        )
      await gesture('touchEnd')
      if (!standalone) {
        await expect.poll(scale).toBeGreaterThan(startScale)
      } else {
        expect(await scale()).toBeCloseTo(startScale)
        await page.touchscreen.tap(200, 300)
        await page.touchscreen.tap(200, 300)
        expect(await scale()).toBeCloseTo(startScale)
        await gesture('touchStart', { x: 200, y: 500 })
        for (const y of [455, 400, 330, 260])
          await gesture('touchMove', { x: 200, y })
        await gesture('touchEnd')
        await expect
          .poll(() =>
            page.locator('#gesture-probe').evaluate((el) => el.scrollTop),
          )
          .toBeGreaterThan(20)
      }
      await page.close()
    }
  } finally {
    await browser.close()
  }
})
