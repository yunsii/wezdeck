// covers: web/src/lib/input-provenance.ts
import { describe, expect, it } from 'vitest'

import { classifyInput } from '../src/lib/input-provenance'

describe('Web input provenance', () => {
  it('classifies direct, pasted, composition and other insertions without text content', () => {
    expect(classifyInput('insertText', '中🙂', '', '中🙂', false)).toEqual({
      direct_chars: 2,
    })
    expect(
      classifyInput('insertFromPaste', '一段\n文字', '', '一段\n文字', false),
    ).toEqual({
      pasted_chars: 5,
    })
    expect(
      classifyInput('insertCompositionText', '候选', '', '候选', true),
    ).toEqual({})
    expect(
      classifyInput('insertFromComposition', '确认', '', '确认', false),
    ).toEqual({
      composition_chars: 2,
    })
    expect(
      classifyInput('insertReplacementText', 'fix', '', 'fix', false),
    ).toEqual({
      other_chars: 3,
    })
    expect(
      classifyInput('deleteContentBackward', null, 'ab', 'a', false),
    ).toEqual({})
  })

  it('falls back to the actual value delta when the browser omits input data', () => {
    expect(classifyInput('insertFromPaste', null, 'a', 'a🙂中', false)).toEqual(
      {
        pasted_chars: 2,
      },
    )
  })
})
