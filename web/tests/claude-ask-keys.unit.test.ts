// covers: web/src/features/claude-ask-keys.ts
import { describe, expect, it } from 'vitest'
import {
  claudeAskPickKeys,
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
