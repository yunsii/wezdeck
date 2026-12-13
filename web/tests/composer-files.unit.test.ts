import { describe, expect, it } from 'vitest'

import {
  MAX_DATA_FILE_BYTES,
  imageNumber,
  isDataFile,
  isFileEntry,
  isPickable,
} from '#/features/composer-images'
import type { ComposerImage } from '#/features/composer-images'

const file = (name: string, type = '', size = 10) => {
  const f = new File([new Uint8Array(1)], name, { type })
  Object.defineProperty(f, 'size', { value: size })
  return f
}

describe('composer data files', () => {
  it('accepts data files by extension whatever MIME the phone gives', () => {
    expect(isDataFile(file('导出.ZIP'))).toBe(true)
    expect(isDataFile(file('steps.csv', 'application/vnd.ms-excel'))).toBe(true)
    expect(isDataFile(file('run.fit', 'application/octet-stream'))).toBe(true)
    expect(isDataFile(file('a.exe'))).toBe(false)
    expect(isDataFile(file('shot.png', 'image/png'))).toBe(false)
    expect(isPickable(file('shot.png', 'image/png'))).toBe(true)
    expect(isPickable(file('a.exe'))).toBe(false)
    expect(isPickable(file('big.zip', '', MAX_DATA_FILE_BYTES + 1))).toBe(false)
  })

  it('numbers images among images only', () => {
    const entries: Array<ComposerImage> = [
      {
        kind: 'uploaded',
        key: 'a',
        name: 'file-20261213-000000-abcd1234-x.zip',
      },
      { kind: 'uploaded', key: 'b', name: 'img-20261213-000000-abcd1234.jpg' },
      { kind: 'local', key: 'c', file: file('s.csv'), url: '' },
      { kind: 'local', key: 'd', file: file('p.png', 'image/png'), url: '' },
    ]
    expect(entries.map(isFileEntry)).toEqual([true, false, true, false])
    expect(imageNumber(entries, 1)).toBe(1)
    expect(imageNumber(entries, 3)).toBe(2)
  })
})
