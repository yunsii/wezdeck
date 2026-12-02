import { describe, expect, it } from 'vitest'

import { blockEnds } from '#/features/chat-stream'

// the shown prefix at each step of the block reveal
const steps = (text: string) => blockEnds(text).map((end) => text.slice(0, end))

describe('blockEnds (where the block reveal cuts a reply)', () => {
  it('cuts after each paragraph', () => {
    expect(steps('one\ntwo\n\nthree')).toEqual([
      'one\ntwo',
      'one\ntwo\n\nthree',
    ])
  })

  it('cuts after each list item, tight or loose', () => {
    expect(steps('- a\n- b\n\n1. c\n2. d')).toEqual([
      '- a',
      '- a\n- b',
      '- a\n- b\n\n1. c',
      '- a\n- b\n\n1. c\n2. d',
    ])
  })

  it('keeps a code fence whole, blank lines and all', () => {
    const text = 'intro\n\n```ts\nconst a = 1\n\nconst b = 2\n```\nafter'
    expect(steps(text)).toEqual([
      'intro',
      'intro\n\n```ts\nconst a = 1\n\nconst b = 2\n```',
      text,
    ])
  })

  it('keeps a table whole and a heading apart', () => {
    const text = '## T\n| a | b |\n| - | - |\n| 1 | 2 |\n\nend'
    expect(steps(text)).toEqual([
      '## T',
      '## T\n| a | b |\n| - | - |\n| 1 | 2 |',
      text,
    ])
  })

  it('always ends at the whole text, even mid-line or empty', () => {
    expect(blockEnds('half a para')).toEqual([11])
    expect(blockEnds('')).toEqual([0])
    expect(blockEnds('a\n\n')).toEqual([3])
  })
})
