import { beforeEach, describe, expect, it, vi } from 'vitest'

import { uploadBlob } from '#/lib/upload'

const write = vi.hoisted(() => vi.fn())
vi.mock('#/lib/runtime-client', () => ({ hostWrite: write }))

beforeEach(() => write.mockReset())

describe('upload across a relay replacement', () => {
  it('starts a fresh upload when the old host lost earlier chunks', async () => {
    write
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({})
      .mockResolvedValueOnce({ name: 'image.jpg' })
    const progress = vi.fn()
    const blob = new Blob([new Uint8Array(36 * 1024 + 1)])

    expect(await uploadBlob(blob, 'image/jpeg', progress)).toBe('image.jpg')
    expect(write).toHaveBeenCalledTimes(4)
    const ids = write.mock.calls.map(([, args]) => args.upload as string)
    expect(ids[0]).toBe(ids[1])
    expect(ids[2]).toBe(ids[3])
    expect(ids[0]).not.toBe(ids[2])
    expect(progress.mock.calls).toEqual([
      [1, 2],
      [2, 2],
      [0, 2],
      [1, 2],
      [2, 2],
    ])
  })
})
