// The image viewer's gestures on a phone, on a plain white picture (the case
// where the old translucent white controls disappeared). Starts and ends with
// one picked image in the composer.
import { readFileSync, readdirSync } from 'node:fs'
import { join } from 'node:path'
import type { Locator, Page } from '@playwright/test'
import { expect } from 'vitest'

type Dot = { x: number; y: number }

async function pasteWhite(box: Locator) {
  await box.evaluate(async (el) => {
    const canvas = document.createElement('canvas')
    canvas.width = 1600
    canvas.height = 3200
    const context = canvas.getContext('2d')!
    context.fillStyle = '#fff'
    context.fillRect(0, 0, canvas.width, canvas.height)
    const blob = await new Promise<Blob>((resolve) =>
      canvas.toBlob((b) => resolve(b!), 'image/png'),
    )
    const data = new DataTransfer()
    data.items.add(new File([blob], 'white.png', { type: 'image/png' }))
    el.dispatchEvent(
      new ClipboardEvent('paste', {
        clipboardData: data,
        bubbles: true,
        cancelable: true,
      }),
    )
  })
}

export async function assertImageViewerGestures(
  page: Page,
  box: Locator,
  thumbs: Locator,
) {
  await pasteWhite(box)
  const previews = thumbs.getByRole('button', { name: /^预览/ })
  await expect.poll(() => previews.count()).toBe(2)
  await previews.nth(1).click()
  const viewer = page.getByTestId('image-viewer')
  const image = viewer.locator('img')
  await viewer.getByText('2 / 2').waitFor()
  const width = async () => Math.round((await image.boundingBox())!.width)
  await expect.poll(width).toBeGreaterThan(200)
  const fitted = await width()
  if (process.env.WEZDECK_VIEWER_SHOT)
    await page.screenshot({ path: process.env.WEZDECK_VIEWER_SHOT })

  const cdp = await page.context().newCDPSession(page)
  const touch = async (...frames: Array<Array<Dot>>) => {
    for (const [i, points] of frames.entries())
      await cdp.send('Input.dispatchTouchEvent', {
        type: i ? 'touchMove' : 'touchStart',
        touchPoints: points.map((point, id) => ({ ...point, id })),
      })
    await cdp.send('Input.dispatchTouchEvent', {
      type: 'touchEnd',
      touchPoints: [],
    })
  }
  const at = (x: number, y = 300): Dot => ({ x, y })

  // pinch out zooms the picture, and the lifted fingers do not close it
  await touch([at(170), at(220)], [at(140), at(250)], [at(95), at(295)])
  await expect.poll(width).toBeGreaterThan(fitted * 2)
  // zoomed in, a drag pans instead of stepping to the other image
  const before = (await image.boundingBox())!
  await touch([at(150)], [at(190, 330)], [at(250, 380)])
  await expect
    .poll(async () => (await image.boundingBox())!.x - before.x)
    .toBeGreaterThan(40)
  await viewer.getByText('2 / 2').waitFor()
  // the button fits again; fitted, a sideways swipe steps
  await viewer.getByRole('button', { name: '适应屏幕' }).click()
  await expect.poll(width).toBe(fitted)
  await touch([at(120)], [at(180)], [at(260)])
  await viewer.getByText('1 / 2').waitFor()
  await page.keyboard.press('ArrowRight')
  await viewer.getByText('2 / 2').waitFor()
  // keys zoom, pan and fit
  await page.keyboard.press('1')
  await expect.poll(width).toBe(1600)
  const left = (await image.boundingBox())!.x
  await page.keyboard.press('ArrowRight')
  await expect.poll(async () => (await image.boundingBox())!.x).toBe(left - 80)
  await page.keyboard.press('0')
  await expect.poll(width).toBe(fitted)
  // a tap still closes
  await page.touchscreen.tap(200, 300)
  await expect.poll(() => viewer.count()).toBe(0)
  await thumbs.getByRole('button', { name: '移除图片' }).nth(1).click()
  await expect.poll(() => previews.count()).toBe(1)
}

/** A screenshot within the size limit is on the host byte for byte. */
export function assertStoredAsPicked(dir: string, picked: Buffer) {
  const name = readdirSync(dir).find((file) => /^img-.*\.png$/.test(file))
  expect(name && picked.equals(readFileSync(join(dir, name)))).toBe(true)
}
