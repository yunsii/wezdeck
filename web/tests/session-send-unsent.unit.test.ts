import { describe, expect, it } from 'vitest'
import {
  unsentComposerText,
  writeErrorText,
} from '../src/features/session-send-helpers'

describe('unsentComposerText', () => {
  it('reads the text the host found in the composer', () => {
    expect(
      unsentComposerText(
        'the terminal input holds unsent text ("111"); clear it at the terminal, then answer',
      ),
    ).toBe('111')
  })
  it('leaves other host errors alone', () => {
    expect(unsentComposerText('session not found (ended or not tracked)')).toBe(
      undefined,
    )
  })
  it('words only the composer refusal', () => {
    const word = (unsent: string) => `unsent:${unsent}`
    expect(
      writeErrorText(
        'the terminal input holds unsent text ("111"); clear it at the terminal, then answer',
        word,
      ),
    ).toBe('unsent:111')
    expect(writeErrorText('key not allowed', word)).toBe('key not allowed')
  })
})
