import { beforeEach, describe, expect, it, vi } from 'vitest'

import { uploadBlob } from '#/lib/upload'

const write = vi.hoisted(() => vi.fn())
vi.mock('#/lib/runtime-client', () => ({ hostWrite: write }))

// a braced body: mockReset() returns the mock, and vitest runs a function
// returned from beforeEach as teardown (it called hostWrite with no args)
beforeEach(() => {
  write.mockReset()
})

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

describe('chunks in flight', () => {
  it('keeps a few chunks in flight and passes a data file name on each', async () => {
    let inFlight = 0
    let peak = 0
    let calls = 0
    write.mockImplementation(async () => {
      inFlight += 1
      peak = Math.max(peak, inFlight)
      await new Promise((resolve) => setTimeout(resolve, 1))
      inFlight -= 1
      calls += 1
      return calls === 10 ? { name: 'file-20261213-000000-abcd1234-x.zip' } : {}
    })
    const blob = new Blob([new Uint8Array(36 * 1024 * 10)])
    const progress = vi.fn()

    expect(await uploadBlob(blob, '', progress, 'x.zip')).toBe(
      'file-20261213-000000-abcd1234-x.zip',
    )
    expect(peak).toBe(4)
    expect(write).toHaveBeenCalledTimes(10)
    const seqs = write.mock.calls.map(([, args]) => args.seq as number)
    expect([...seqs].sort((a, b) => a - b)).toEqual([
      0, 1, 2, 3, 4, 5, 6, 7, 8, 9,
    ])
    for (const [, args] of write.mock.calls) expect(args.filename).toBe('x.zip')
    expect(progress).toHaveBeenLastCalledWith(10, 10)
  })

  it('an image upload sends no filename', async () => {
    write.mockResolvedValueOnce({ name: 'img.jpg' })
    await uploadBlob(new Blob([new Uint8Array(10)]), 'image/jpeg')
    expect(write.mock.calls[0][1]).not.toHaveProperty('filename')
  })

  it('stops the other lanes after a chunk fails', async () => {
    write.mockImplementation(async (_action: string, args: { seq: number }) => {
      await new Promise((resolve) => setTimeout(resolve, 1))
      if (args.seq === 1) throw new Error('file is over 64 MB')
      return {}
    })
    await expect(
      uploadBlob(
        new Blob([new Uint8Array(36 * 1024 * 20)]),
        '',
        undefined,
        'a.csv',
      ),
    ).rejects.toThrow('over 64 MB')
    expect(write.mock.calls.length).toBeLessThan(20)
  })
})
