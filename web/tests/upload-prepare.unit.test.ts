import { afterEach, expect, it, vi } from 'vitest'

import { prepareImage } from '#/lib/upload'
import { loadImageBlob } from '#/lib/upload-image'
import { hostRead } from '#/lib/runtime-client'

vi.mock('#/lib/runtime-client', () => ({
  hostRead: vi.fn(),
  hostWrite: vi.fn(),
}))

const PNG = [0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]
const JPEG = [0xff, 0xd8, 0xff, 0xe0]
const EXIF = [0xff, 0xd8, 0xff, 0xe1, 0, 20, 0x45, 0x78, 0x69, 0x66, 0, 0]
const MB = 1024 * 1024

/** a canvas that answers a JPEG and records the size it was drawn at */
function stubCanvas(width: number, height: number) {
  const canvas = {
    width: 0,
    height: 0,
    getContext: () => ({ drawImage: vi.fn() }),
    toBlob: (done: (blob: Blob) => void) =>
      done(new Blob(['drawn'], { type: 'image/jpeg' })),
  }
  vi.stubGlobal('document', { createElement: () => canvas })
  vi.stubGlobal(
    'createImageBitmap',
    vi.fn().mockResolvedValue({ width, height, close: vi.fn() }),
  )
  return canvas
}

afterEach(() => vi.unstubAllGlobals())

it('sends a screenshot byte for byte, typed by its content', async () => {
  stubCanvas(1080, 4800)
  for (const [bytes, mime] of [
    [PNG, 'image/png'],
    [JPEG, 'image/jpeg'],
  ] as const) {
    const picked = new Blob([new Uint8Array([...bytes, 1, 2, 3])], {
      type: 'image/webp', // a wrong label: the host would refuse it
    })
    const sent = await prepareImage(picked)
    expect(sent.type).toBe(mime)
    expect(await sent.bytes()).toEqual(await picked.bytes())
  }
  expect(createImageBitmap).not.toHaveBeenCalled()
})

it('redraws a camera photo at its own size', async () => {
  const canvas = stubCanvas(4032, 3024)
  const sent = await prepareImage(new Blob([new Uint8Array(EXIF)]))
  expect(await sent.text()).toBe('drawn')
  expect([canvas.width, canvas.height]).toEqual([4032, 3024])
})

const ascii = (text: string) => [...text].map((c) => c.charCodeAt(0))
const segment = (marker: number, body: Array<number>) => [
  0xff,
  marker,
  (body.length + 2) >> 8,
  (body.length + 2) & 255,
  ...body,
]
/** Exif whose only entry is the orientation */
const exif = (turn: number) =>
  segment(0xe1, [
    ...ascii('Exif\0\0MM'),
    ...[0, 42, 0, 0, 0, 8, 0, 1],
    ...[1, 0x12, 0, 3, 0, 0, 0, 1, 0, turn, 0, 0, 0, 0, 0, 0],
  ])
const icc = segment(0xe2, ascii('ICC_PROFILE\0profile'))
// a stuffed FF 00 and a restart marker inside the data, then a second scan
const picture = [
  ...segment(0xdb, [1, 2, 3]),
  ...segment(0xda, [9]),
  ...[5, 0xff, 0, 6, 0xff, 0xd0, 7],
  ...segment(0xda, [8]),
  ...[4, 0xff, 0xd9],
]

it('takes the metadata out of an upright photo and keeps its picture', async () => {
  stubCanvas(1216, 5046)
  const file = new Uint8Array([
    ...[0xff, 0xd8],
    ...exif(1),
    ...segment(0xe1, ascii('http://ns.adobe.com/xap/1.0/\0GPS')),
    ...icc,
    ...segment(0xfe, ascii('comment')),
    ...picture,
    ...ascii('a motion clip after the picture'),
  ])
  const sent = await prepareImage(new Blob([file]))
  expect(sent.type).toBe('image/jpeg')
  expect([...(await sent.bytes())]).toEqual([0xff, 0xd8, ...icc, ...picture])
  expect(createImageBitmap).not.toHaveBeenCalled()
})

it('redraws a photo stored rotated or cut short', async () => {
  for (const bytes of [
    [0xff, 0xd8, ...exif(6), ...picture],
    [0xff, 0xd8, ...exif(1), ...picture.slice(0, -2)],
  ]) {
    stubCanvas(4032, 3024)
    const sent = await prepareImage(new Blob([new Uint8Array(bytes)]))
    expect(await sent.text()).toBe('drawn')
  }
})

it('shrinks only what is over the limit or cannot go as it is', async () => {
  const at = new Uint8Array(8 * MB)
  at.set(PNG)
  stubCanvas(1080, 4800)
  expect((await prepareImage(new Blob([at]))).size).toBe(8 * MB)
  for (const file of [new Blob([at, 'x']), new Blob(['GIF89a'])]) {
    const canvas = stubCanvas(1080, 4800)
    expect((await prepareImage(file)).type).toBe('image/jpeg')
    expect([canvas.width, canvas.height]).toEqual([360, 1600])
  }
})

it('puts chunks back in order when they answer out of order', async () => {
  const text = 'abcdefghijklmnopqrstuvw'
  vi.mocked(hostRead).mockImplementation(async (_action, args) => {
    const offset = (args as { offset: number }).offset
    await new Promise((resolve) => setTimeout(resolve, (30 - offset) % 7))
    return {
      mime: 'image/png',
      size: text.length,
      offset,
      data: btoa(text.slice(offset, offset + 5)),
    }
  })
  const blob = await loadImageBlob({ kind: 'upload', name: 'img-order.png' })
  expect(await blob.text()).toBe(text)
  expect(hostRead).toHaveBeenCalledTimes(5)
})
