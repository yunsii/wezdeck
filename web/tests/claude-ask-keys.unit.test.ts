// covers: web/src/features/claude-ask-keys.ts
// The scenarios are shared with scripts/dev/claude-ask-replay.sh, which
// plays the same steps on a live Claude Code: this file pins the compiler,
// the replay pins the TUI.
import { describe, expect, it } from 'vitest'

import {
  askAnswerLabel,
  askAnswered,
  buildClaudeAskSteps,
} from '#/features/claude-ask-keys'
import type { AskSelection } from '#/features/claude-ask-keys'
import type { ElicitQuestion } from '#/features/session-elicitation'
import fixture from './fixtures/claude-ask-scenarios.json'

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

describe('buildClaudeAskSteps: shared scenarios', () => {
  for (const s of fixture.scenarios) {
    it(s.name, () => {
      const questions = s.input.questions.map(elicit)
      const sels: Array<AskSelection> = s.selections
      expect(buildClaudeAskSteps(questions, sels)).toEqual(s.steps)
      expect(questions.every((q, i) => askAnswered(q, sels[i]))).toBe(true)
    })
  }
})

const q = (extra: Partial<ElicitQuestion> = {}): ElicitQuestion => ({
  question: '怎么发？',
  options: [{ label: '直接发' }, { label: '先不发' }],
  ...extra,
})

describe('buildClaudeAskSteps', () => {
  it('the pane already on the review page: Enter submits', () => {
    expect(buildClaudeAskSteps([q(), q()], [], true)).toEqual([
      { key: 'Enter' },
    ])
  })
  it('typed text is trimmed; blank text is no answer', () => {
    expect(
      buildClaudeAskSteps([q()], [{ picks: [], other: '  就这样 ' }]),
    ).toEqual([{ key: '3' }, { text: '就这样' }, { key: 'Enter' }])
    expect(buildClaudeAskSteps([q()], [{ picks: [0], other: '   ' }])).toEqual([
      { key: '1' },
    ])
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
