import { expect } from 'vitest'
import type { Page } from '@playwright/test'

import { hydrated } from './hydrated'

type Frame = { n: number; tops: Array<number> }

/**
 * 数字滚动与文字换态 (components/ui/roll.tsx): the ones digit of the inbox
 * badge rolls — two glyphs in one clipped slot mid-way, the new one coming
 * from below when the count grows and from above when it shrinks — and
 * settles on the new value. It moves `top` only, so no animation layer
 * (ActiveOpacity/TransformAnimation) appears; the slow switch stretches it.
 */
export async function checkRollDemo(page: Page, base: string) {
  await page.setViewportSize({ width: 1400, height: 900 })
  await page.goto(`${base}/zh/console/me/interactions#ux-roll`)
  const demo = page.getByTestId('roll-demo')
  // the detail column's OverlayScrollbars lands ~0.5 s after load and
  // remounts what the native fallback held (overlay-scroll.tsx), the
  // count back to 8: click only once its viewport is there
  await page
    .locator(
      '[data-testid=interaction-detail-scroll] [data-overlayscrollbars-viewport]',
    )
    .waitFor()
  await hydrated(page)
  await demo.waitFor()
  const badge = demo.locator('[data-count-badge] [data-rolling]')
  await expect.poll(() => badge.getAttribute('data-rolling')).toBe('8')

  // every frame for 1.6 s after the click: how many glyphs the ones slot
  // holds and each one's offset from the slot's top
  const framesOf = async (button: string) =>
    page.evaluate(async (which) => {
      const frames: Array<Frame> = []
      const slot = () =>
        document
          .querySelector('[data-testid=roll-demo] [data-count-badge]')!
          .querySelectorAll<HTMLElement>('[data-roll-slot]')
      document.querySelector<HTMLElement>(`[data-roll="${which}"]`)!.click()
      const end = performance.now() + 1600
      while (performance.now() < end) {
        await new Promise(requestAnimationFrame)
        const ones = Array.from(slot()).at(-1)!
        const box = ones.getBoundingClientRect()
        frames.push({
          n: ones.children.length,
          tops: Array.from(ones.children).map((c) =>
            Math.round(c.getBoundingClientRect().top - box.top),
          ),
        })
      }
      return frames
    }, button)
  const rolling = (frames: Array<Frame>) => frames.filter((f) => f.n === 2)

  const cdp = await page.context().newCDPSession(page)
  await cdp.send('LayerTree.enable')
  let layers: Array<{ layerId: string }> = []
  cdp.on('LayerTree.layerTreeDidChange', (ev) => {
    if (ev.layers) layers = ev.layers
  })
  const animated = async () => {
    let n = 0
    for (const layer of layers) {
      const res = await cdp
        .send('LayerTree.compositingReasons', { layerId: layer.layerId })
        .catch(() => ({ compositingReasonIds: [] as Array<string> }))
      if (res.compositingReasonIds.some((r) => /Active.*Animation/.test(r))) n++
    }
    return n
  }

  // grows: the new 9 starts below the old 8 (positive offset), and both
  // sit inside the clipped slot's line while they pass
  const up = await framesOf('up')
  const mid = rolling(up)
  expect(mid.length, JSON.stringify(up)).toBeGreaterThan(2)
  expect(mid[0].tops[1], JSON.stringify(mid[0])).toBeGreaterThan(0)
  await expect.poll(() => badge.getAttribute('data-rolling')).toBe('9')
  expect(up.at(-1)!.n).toBe(1)

  // shrinks: the new one comes from above; no animation layer meanwhile
  let during = -1
  const [down] = await Promise.all([
    framesOf('down'),
    page.waitForTimeout(80).then(async () => {
      during = await animated()
    }),
  ])
  expect(rolling(down)[0].tops[1], JSON.stringify(down)).toBeLessThan(0)
  expect(during).toBe(0)

  // the slow switch: the same roll lasts well over twice as many frames
  await page.getByTestId('interaction-slow').click()
  const slow = await framesOf('up')
  expect(rolling(slow).length).toBeGreaterThan(rolling(up).length * 2)
}
