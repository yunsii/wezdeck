// covers: web/src/lib/review-comments.ts
import { beforeEach, describe, expect, it } from 'vitest'

import {
  addReviewComment,
  clearReviewComments,
  formatReview,
  removeReviewComment,
  restoreReviewComments,
  reviewExcerpt,
  reviewLines,
} from '#/lib/review-comments'
import type { ReviewComment } from '#/lib/review-comments'

// a Map-backed localStorage: the unit tests run in node
const store = new Map<string, string>()
globalThis.localStorage = {
  getItem: (key: string) => store.get(key) ?? null,
  setItem: (key: string, value: string) => void store.set(key, value),
  removeItem: (key: string) => void store.delete(key),
  clear: () => store.clear(),
  key: () => null,
  get length() {
    return store.size
  },
}

const saved = (id: string) =>
  JSON.parse(store.get(`wezdeck:review:${id}`) ?? '[]') as Array<ReviewComment>

describe('review comments', () => {
  beforeEach(() => store.clear())

  it('names the new side, else the old one for removed lines only', () => {
    expect(
      reviewLines([
        { kind: 'del', text: 'a', no: 13 },
        { kind: 'add', text: 'b', no: 14 },
        { kind: 'add', text: 'c', no: 15 },
      ]),
    ).toEqual({ lines: '14-15', removed: undefined })
    expect(reviewLines([{ kind: 'del', text: 'a', no: 13 }])).toEqual({
      lines: '13',
      removed: true,
    })
    expect(reviewLines([{ kind: 'ctx', text: 'a', no: 2 }]).lines).toBe('2')
  })

  it('keeps a diff excerpt’s marks and clips a long one', () => {
    expect(
      reviewExcerpt(
        [
          { kind: 'del', text: 'old()' },
          { kind: 'add', text: 'new()' },
          { kind: 'ctx', text: 'same()' },
        ],
        true,
      ),
    ).toBe('- old()\n+ new()\n  same()')
    const long = Array.from({ length: 10 }, (_, i) => ({
      kind: 'ctx',
      text: `l${i}`,
    }))
    const clipped = reviewExcerpt(long, false).split('\n')
    expect(clipped).toHaveLength(9)
    expect(clipped.at(-1)).toBe('… (+2)')
  })

  it('formats one message an agent can open', () => {
    const base = { kind: 'diff' as const, at: { kind: 'add', no: 14 }, ts: 1 }
    const text = formatReview(
      [
        {
          ...base,
          id: '1',
          path: 'a/b.go',
          ref: 'uncommitted',
          lines: '14',
          code: '+ out := run()',
          body: 'handle the error\nand log it',
        },
        {
          ...base,
          id: '2',
          path: 'c.ts',
          ref: 'abc1234',
          lines: '3',
          removed: true,
          code: '- gone()',
          body: 'why removed?',
        },
      ],
      { intro: 'Please:', removed: 'removed' },
    )
    expect(text).toBe(
      [
        'Please:',
        '',
        '1. a/b.go:14 (uncommitted)',
        '   ```',
        '   + out := run()',
        '   ```',
        '   handle the error',
        '   and log it',
        '',
        '2. c.ts:3 (abc1234, removed)',
        '   ```',
        '   - gone()',
        '   ```',
        '   why removed?',
      ].join('\n'),
    )
  })

  it('keeps comments per session, removes, clears and undoes a clear', () => {
    const one = {
      path: 'x.ts',
      kind: 'file' as const,
      lines: '2',
      code: 'x',
      body: 'first',
      at: { kind: 'ctx', no: 2 },
    }
    addReviewComment('s1', one)
    addReviewComment('s1', { ...one, body: 'second' })
    addReviewComment('s2', { ...one, body: 'other session' })
    expect(saved('s1').map((c) => c.body)).toEqual(['first', 'second'])
    expect(saved('s2')).toHaveLength(1)
    removeReviewComment('s1', saved('s1')[0].id)
    expect(saved('s1').map((c) => c.body)).toEqual(['second'])
    const kept = saved('s1')
    clearReviewComments('s1')
    expect(store.has('wezdeck:review:s1')).toBe(false)
    addReviewComment('s1', { ...one, body: 'after clear' })
    restoreReviewComments('s1', kept)
    expect(saved('s1').map((c) => c.body)).toEqual(['second', 'after clear'])
  })
})
