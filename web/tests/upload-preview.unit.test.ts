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
