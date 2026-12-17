import { expect, it } from 'vitest'

import { FIT, clampView, zoomAt } from '#/lib/image-zoom'

const image = { w: 400, h: 300 }
const stage = { w: 400, h: 800 }

it('keeps the point under the pointer in place while zooming', () => {
  const at = { x: 100, y: 50 }
  const view = zoomAt(FIT, 4, at, image, stage, 8)
  // the image point that was at `at` when fitted is drawn there again
  expect(at.x * view.scale + view.x).toBe(at.x)
  expect(at.y * view.scale + view.y).toBe(at.y)
})

it('stays between fitted and the maximum', () => {
  expect(zoomAt(FIT, 0.3, { x: 50, y: 0 }, image, stage, 8)).toEqual(FIT)
  expect(zoomAt(FIT, 99, { x: 0, y: 0 }, image, stage, 8).scale).toBe(8)
})

it('pans only as far as the image overflows the screen', () => {
  const view = clampView({ scale: 2, x: 999, y: -999 }, image, stage)
  // 800 wide on 400: 200 each way; 600 tall on 800: stays centred
  expect(view).toEqual({ scale: 2, x: 200, y: 0 })
})
