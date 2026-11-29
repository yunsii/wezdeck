import { expect, it, vi } from 'vitest'

import {
  loadImageBlob,
  loadImageOriginal,
  localImagePreview,
  rememberUploadedImage,
} from '#/lib/upload-image'
import { hostRead } from '#/lib/runtime-client'
import type { ImageSource } from '#/lib/upload-image'

vi.mock('#/lib/runtime-client', () => ({ hostRead: vi.fn() }))

it('shows the uploaded bytes as soon as the attachment gets its name', async () => {
  const image = new Blob(['uploaded image bytes'], { type: 'image/jpeg' })
  const src: ImageSource = { kind: 'upload', name: 'img-new.jpg' }
  rememberUploadedImage(src.name, image)
  const local = localImagePreview(src)
  expect(local).toMatch(/^blob:/)
  expect(await loadImageBlob(src)).toBe(image)
  expect(await loadImageOriginal(src)).toBe(local)
  expect(hostRead).not.toHaveBeenCalled()

  const older: ImageSource = { kind: 'upload', name: 'img-older.jpg' }
  vi.mocked(hostRead).mockResolvedValueOnce({
    data: btoa('old image'),
    size: 9,
    offset: 0,
    mime: 'image/jpeg',
  })
  expect(localImagePreview(older)).toBeUndefined()
  expect(await (await loadImageBlob(older)).text()).toBe('old image')
  expect(hostRead).toHaveBeenCalledExactlyOnceWith('upload.get', {
    name: older.name,
    offset: 0,
  })
})

it('uses a persisted upload on a fresh in-memory cache', async () => {
  const cache = {
    match: vi.fn().mockResolvedValue(
      new Response(new Blob(['disk image bytes'], { type: 'image/jpeg' }), {
        headers: { 'x-cached-at': String(Date.now()) },
      }),
    ),
  }
  vi.stubGlobal('caches', { open: vi.fn().mockResolvedValue(cache) })
  vi.stubGlobal('location', new URL('https://example.test/console'))
  vi.mocked(hostRead).mockClear()
  try {
    const blob = await loadImageBlob({
      kind: 'upload',
      name: 'img-on-disk.jpg',
    })
    expect(await blob.text()).toBe('disk image bytes')
    expect(hostRead).not.toHaveBeenCalled()
  } finally {
    vi.unstubAllGlobals()
  }
})
