// covers: web/src/features/ask-keys.ts
// The scenarios are shared with scripts/dev/ask-replay.py, which plays the
// same steps on live Claude Code / Grok / Agy: this file pins the compiler,
// the replay pins the TUIs.
import { describe, expect, it } from 'vitest'

import {
  askAgent,
  askAnswerLabel,
  askAnswered,
  askTypeKey,
  buildAskSteps,
} from '#/features/ask-keys'
import type { AskSelection } from '#/features/ask-keys'
import type { ElicitQuestion } from '#/features/session-elicitation'
import fixture from './fixtures/ask-scenarios.json'

type RawQuestion = {
  header?: string
  question: string
  multiSelect?: boolean
  options: Array<{ label: string; description?: string; preview?: string }>
}

/** the host's parse (agent_grok.go parseAskQuestions) */
function elicit(raw: RawQuestion): ElicitQuestion {
  return {
    header: raw.header,
    question: raw.question,
    multi_select: Boolean(raw.multiSelect),
    has_preview: raw.options.some((o) => Boolean(o.preview?.trim())),
    options: raw.options,
  }
}

describe('buildAskSteps: shared scenarios', () => {
  for (const s of fixture.scenarios) {
    it(`${s.agent}: ${s.name}`, () => {
      const questions = s.input.questions.map((raw: RawQuestion) => elicit(raw))
      const sels: Array<AskSelection> = s.selections
      expect(buildAskSteps(askAgent(s.agent), questions, sels)).toEqual(s.steps)
      expect(
        questions.every((one: ElicitQuestion, i: number) =>
          askAnswered(one, sels[i]),
        ),
      ).toBe(true)
    })
  }
})

const q = (extra: Partial<ElicitQuestion> = {}): ElicitQuestion => ({
  question: '怎么发？',
  options: [{ label: '直接发' }, { label: '先不发' }],
  ...extra,
})

describe('buildAskSteps', () => {
  it('the pane already on the review page: Enter submits', () => {
    expect(buildAskSteps('claude', [q(), q()], [], true)).toEqual([
      { key: 'Enter' },
    ])
  })
  it('typed text is trimmed; blank text is no answer', () => {
    expect(
      buildAskSteps('claude', [q()], [{ picks: [], other: '  就这样 ' }]),
    ).toEqual([{ key: '3' }, { text: '就这样' }, { key: 'Enter' }])
    expect(
      buildAskSteps('claude', [q()], [{ picks: [0], other: '   ' }]),
    ).toEqual([{ key: '1' }])
  })
  it('Agy drops typed text on an earlier multi-select list', () => {
    const multi = q({ multi_select: true })
    expect(
      buildAskSteps(
        'agy',
        [multi, q()],
        [
          { picks: [0], other: '丢掉' },
          { picks: [1], other: '' },
        ],
      ),
    ).toEqual([{ key: '1' }, { key: 'Right' }, { key: '2' }])
  })
  it('unknown agents compile as Claude', () => {
    expect(askAgent('codex')).toBe('claude')
    expect(askAgent(undefined)).toBe('claude')
  })
})

describe('askTypeKey', () => {
  it('own-words row per agent', () => {
    expect(askTypeKey('claude', q(), 0, 1)).toBe('3')
    expect(askTypeKey('agy', q(), 0, 1)).toBe('3')
    expect(askTypeKey('grok', q(), 0, 2)).toBe('z')
  })
  it('Agy: none on an earlier multi-select list, a row on the last', () => {
    const multi = q({ multi_select: true })
    expect(askTypeKey('agy', multi, 0, 2)).toBe('')
    expect(askTypeKey('agy', multi, 1, 2)).toBe('3')
  })
  it('none past the digit range', () => {
    const many = q({
      options: Array.from({ length: 5 }, (_, i) => ({ label: `选项${i}` })),
    })
    expect(askTypeKey('claude', many, 0, 1)).toBe('')
    expect(askTypeKey('agy', many, 0, 1)).toBe('6')
  })
})

describe('askAnswered', () => {
  it('a preview note alone is no answer: it needs a pick', () => {
    const preview = q({ has_preview: true })
    expect(askAnswered(preview, { picks: [], other: '备注' })).toBe(false)
    expect(askAnswered(preview, { picks: [1], other: '备注' })).toBe(true)
  })
  it('typed text alone answers a plain or multi-select question', () => {
    expect(askAnswered(q(), { picks: [], other: '自己写' })).toBe(true)
    expect(
      askAnswered(q({ multi_select: true }), { picks: [], other: '自己写' }),
    ).toBe(true)
    expect(askAnswered(q(), { picks: [], other: ' ' })).toBe(false)
  })
})

describe('askAnswerLabel', () => {
  it('picks then typed text; a preview note follows its pick', () => {
    expect(
      askAnswerLabel(q({ multi_select: true }), {
        picks: [0, 1],
        other: '都行',
      }),
    ).toBe('直接发, 先不发, 都行')
    expect(
      askAnswerLabel(q({ has_preview: true }), { picks: [1], other: '宽一点' }),
    ).toBe('先不发 · 宽一点')
  })
})
