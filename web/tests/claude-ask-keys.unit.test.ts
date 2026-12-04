// covers: web/src/features/claude-ask-keys.ts
import { describe, expect, it } from 'vitest'
import {
  claudeAskMultiDoneKeys,
  claudeAskPickKeys,
  claudeAskTypeDigit,
  claudeAskTypedDoneKeys,
  sendClaudeAskKeys,
  sendClaudeAskPick,
} from '#/features/claude-ask-keys'

const q = (extra = {}) => ({
  question: '怎么发？',
  options: [{ label: '直接发' }, { label: '先不发' }],
  ...extra,
})

describe('claudeAskPickKeys', () => {
  it('plain list: the digit alone picks', () => {
    expect(claudeAskPickKeys(q(), 1)).toEqual(['2'])
  })
  it('preview layout: the digit moves, Enter picks', () => {
    expect(claudeAskPickKeys(q({ has_preview: true }), 0)).toEqual([
      '1',
      'Enter',
    ])
  })
  it('multi-select digits only toggle', () => {
    expect(
      claudeAskPickKeys(q({ has_preview: true, multi_select: true }), 0),
    ).toEqual(['1'])
  })
})

describe('sendClaudeAskPick', () => {
  it('sends digit then Enter in order', async () => {
    const sent: Array<string> = []
    const ok = await sendClaudeAskPick(q({ has_preview: true }), 2, (k) => {
      sent.push(k)
    })
    expect(ok).toBe(true)
    expect(sent).toEqual(['3', 'Enter'])
  })
  it('a failed digit write never presses Enter', async () => {
    const sent: Array<string> = []
    const ok = await sendClaudeAskPick(q({ has_preview: true }), 0, (k) => {
      sent.push(k)
      return Promise.resolve(false)
    })
    expect(ok).toBe(false)
    expect(sent).toEqual(['1'])
  })
})

// Measured on Claude Code 2026-12-03 (two-question ask, Q2 multi-select):
// Enter on a checkbox row toggles it — "1, Enter, Enter" left the question
// open with option 1 flipped twice; Tab opened the Submit tab, Enter there
// submitted. A lone multi-select question also gets a Submit tab.
describe('claudeAskMultiDoneKeys', () => {
  it('never finishes a multi-select question with Enter alone', () => {
    expect(claudeAskMultiDoneKeys(2)[0]).toBe('Tab')
    expect(claudeAskMultiDoneKeys(1)[0]).toBe('Tab')
  })
  it('several questions: Tab only, the card then shows its own Submit step', () => {
    expect(claudeAskMultiDoneKeys(2)).toEqual(['Tab'])
    expect(claudeAskMultiDoneKeys(4)).toEqual(['Tab'])
  })
  it('one question: Tab to the Submit tab, then Enter submits', () => {
    expect(claudeAskMultiDoneKeys(1)).toEqual(['Tab', 'Enter'])
  })
})

describe('sendClaudeAskKeys', () => {
  it('a failed Tab never presses Enter', async () => {
    const sent: Array<string> = []
    const ok = await sendClaudeAskKeys(['Tab', 'Enter'], (k) => {
      sent.push(k)
      return Promise.resolve(false)
    })
    expect(ok).toBe(false)
    expect(sent).toEqual(['Tab'])
  })
})

describe('claudeAskTypeDigit', () => {
  it('plain single-select list: the row after the options', () => {
    expect(claudeAskTypeDigit(q())).toBe(3)
    const four = q({
      options: ['a', 'b', 'c', 'd'].map((label) => ({ label })),
    })
    expect(claudeAskTypeDigit(four)).toBe(5)
  })
  it('no input row: preview layout, nothing open', () => {
    expect(claudeAskTypeDigit(q({ has_preview: true }))).toBe(0)
    expect(claudeAskTypeDigit(undefined)).toBe(0)
  })
  it('multi-select lists have one too', () => {
    expect(claudeAskTypeDigit(q({ multi_select: true }))).toBe(3)
  })
})

describe('claudeAskTypedDoneKeys', () => {
  it('single-select: the host Enter answers, nothing more', () => {
    expect(claudeAskTypedDoneKeys(q(), 2)).toEqual([])
  })
  it('multi-select: Tab to Next, Enter; alone, Enter again on the review page', () => {
    expect(claudeAskTypedDoneKeys(q({ multi_select: true }), 2)).toEqual([
      'Tab',
      'Enter',
    ])
    expect(claudeAskTypedDoneKeys(q({ multi_select: true }), 1)).toEqual([
      'Tab',
      'Enter',
      'Enter',
    ])
  })
})
