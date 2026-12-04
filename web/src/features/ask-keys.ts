// A whole answer to an agent's question tool (Claude AskUserQuestion, Grok
// ask_user_question, Agy ask_question) as one key plan. The card is a local
// form (picks + typed text per question); Submit compiles it here and the
// host plays the steps in order, 150 ms apart (agent_ask_answer.go). After
// Orca's buildAskAnswerKeys (stablyai/orca native-chat-ask-answer.ts), which
// covers Claude only: every rule below was replayed on the live CLIs
// (Claude Code 2.1.336, Grok Build 1.0.98, Antigravity CLI 1.5.21) — re-check
// them with scripts/dev/ask-replay.py after an agent CLI upgrade (scenarios:
// web/tests/fixtures/ask-scenarios.json).
import type { ElicitQuestion } from './session-elicitation'

export type AskStep = { key: string } | { text: string }

/** one question's answer: option indices in display order + typed text */
export type AskSelection = { picks: Array<number>; other: string }

export type AskAgent = 'claude' | 'grok' | 'agy'

export const emptySelection = (): AskSelection => ({ picks: [], other: '' })

export function askAgent(agent: string | undefined): AskAgent {
  return agent === 'grok' || agent === 'agy' ? agent : 'claude'
}

/** Options a digit reaches: Claude has ≤ 4 (5 = Type something), the others up to 9. */
export function askOptionLimit(agent: AskAgent): number {
  return agent === 'claude' ? 4 : 9
}

/**
 * The key of the question's own-words row, or '' when the card offers none:
 * Claude "Type something" / Agy "Write-in" = options + 1, Grok "Type your
 * answer here" = z. A Claude preview layout takes a note on the pick instead
 * (`n`). Agy keeps typed text on a multi-select list only through "Submit
 * All": Esc there drops it, so only its last question takes one.
 */
export function askTypeKey(
  agent: AskAgent,
  question: ElicitQuestion,
  index: number,
  total: number,
): string {
  if (agent === 'grok') return 'z'
  if (agent === 'agy' && question.multi_select && index < total - 1) return ''
  if (question.options.length > askOptionLimit(agent)) return ''
  return String(question.options.length + 1)
}

/** Answered enough to submit: a pick, or typed text (a preview note needs a pick). */
export function askAnswered(
  question: ElicitQuestion,
  sel: AskSelection | undefined,
): boolean {
  if (!sel) return false
  if (sel.picks.length > 0) return true
  return !question.has_preview && sel.other.trim().length > 0
}

type Plan = {
  steps: Array<AskStep>
  key: (k: string) => void
  text: (t: string) => void
}

function plan(): Plan {
  const steps: Array<AskStep> = []
  return {
    steps,
    key: (k) => steps.push({ key: k }),
    text: (t) => steps.push({ text: t }),
  }
}

const digit = (i: number) => String(i + 1)

/**
 * Claude:
 * - single-select: the digit picks and moves on;
 * - single-select + typed: the Type something digit focuses its row (it
 *   does not pick it), paste, Enter;
 * - preview layout: a digit only focuses, Enter picks; a note goes in
 *   between with `n` + paste (Claude gets "selected preview … notes: …"),
 *   and a note on row 1 first moves focus away and back;
 * - multi-select: each digit toggles; typed text: the row's digit, paste
 *   (the paste ticks the row — Enter there would untick it), then Tab to
 *   Next and Enter; without text Tab alone moves on from a checkbox row
 *   (Right only moves the text cursor inside the typed row).
 * Several questions, or one multi-select question, end on the review page:
 * one more Enter submits.
 */
function claudeSteps(
  questions: ReadonlyArray<ElicitQuestion>,
  selections: ReadonlyArray<AskSelection | undefined>,
): Array<AskStep> {
  const p = plan()
  questions.forEach((q, qi) => {
    const sel = selections[qi] ?? emptySelection()
    const other = sel.other.trim()
    const typeKey = askTypeKey('claude', q, qi, questions.length)
    if (q.multi_select) {
      for (const i of sel.picks) p.key(digit(i))
      if (other && typeKey) {
        p.key(typeKey)
        p.text(other)
        p.key('Tab')
        p.key('Enter')
      } else p.key('Tab')
    } else if (q.has_preview) {
      const index = sel.picks[0] ?? 0
      // row 1 starts focused, and a note only binds to a row focus moved
      // to: "1, n, note" sent "(no option selected) notes: …"
      if (index === 0 && other && q.options.length > 1) p.key('2')
      p.key(digit(index))
      if (other) {
        p.key('n')
        p.text(other)
      }
      p.key('Enter')
    } else if (other && typeKey) {
      p.key(typeKey)
      p.text(other)
      p.key('Enter')
    } else p.key(digit(sel.picks[0] ?? 0))
  })
  if (questions.length > 1 || questions[0]?.multi_select) p.key('Enter')
  return p.steps
}

/**
 * Grok: no review page — the last question's Enter (or digit) submits all.
 * - single-select: the digit picks and moves on; a lone question still
 *   needs Enter;
 * - typed: z focuses "Type your answer here", paste, Enter (Grok records
 *   "Other" user notes: …);
 * - multi-select: digits toggle, typed text via z + paste ticks that row;
 *   the last question submits with Enter, an earlier one moves on with →
 *   (Esc first leaves the text field, keeping the text).
 */
function grokSteps(
  questions: ReadonlyArray<ElicitQuestion>,
  selections: ReadonlyArray<AskSelection | undefined>,
): Array<AskStep> {
  const p = plan()
  questions.forEach((q, qi) => {
    const sel = selections[qi] ?? emptySelection()
    const other = sel.other.trim()
    const last = qi === questions.length - 1
    if (q.multi_select) {
      for (const i of sel.picks) p.key(digit(i))
      if (other) {
        p.key('z')
        p.text(other)
        if (!last) p.key('Escape')
      }
      p.key(last ? 'Enter' : 'Right')
    } else if (other) {
      p.key('z')
      p.text(other)
      p.key('Enter')
    } else {
      p.key(digit(sel.picks[0] ?? 0))
      if (questions.length === 1) p.key('Enter')
    }
  })
  return p.steps
}

/**
 * Agy: no review page — a single-select digit on the last question, or
 * Enter ("Submit All"), submits everything.
 * - single-select: the digit picks and moves on (on the last, submits);
 * - typed: options + 1 = Write-in, paste, Enter;
 * - multi-select: digits toggle; the last question submits with Enter
 *   (after its Write-in, if any), an earlier one moves on with →.
 */
function agySteps(
  questions: ReadonlyArray<ElicitQuestion>,
  selections: ReadonlyArray<AskSelection | undefined>,
): Array<AskStep> {
  const p = plan()
  questions.forEach((q, qi) => {
    const sel = selections[qi] ?? emptySelection()
    const typeKey = askTypeKey('agy', q, qi, questions.length)
    const other = typeKey ? sel.other.trim() : ''
    const last = qi === questions.length - 1
    if (q.multi_select) {
      for (const i of sel.picks) p.key(digit(i))
      if (other) {
        p.key(typeKey)
        p.text(other)
      }
      p.key(last ? 'Enter' : 'Right')
    } else if (other) {
      p.key(typeKey)
      p.text(other)
      p.key('Enter')
    } else p.key(digit(sel.picks[0] ?? 0))
  })
  return p.steps
}

/** review: Claude's pane already waits on its review page — Enter submits. */
export function buildAskSteps(
  agent: AskAgent,
  questions: ReadonlyArray<ElicitQuestion>,
  selections: ReadonlyArray<AskSelection | undefined>,
  review = false,
): Array<AskStep> {
  if (review) return [{ key: 'Enter' }]
  if (agent === 'grok') return grokSteps(questions, selections)
  if (agent === 'agy') return agySteps(questions, selections)
  return claudeSteps(questions, selections)
}

/** What the card lists as the answer: picked labels, then the typed text. */
export function askAnswerLabel(
  question: ElicitQuestion,
  sel: AskSelection | undefined,
): string {
  if (!sel) return ''
  const picked = sel.picks
    .map((i) => question.options[i]?.label)
    .filter((label): label is string => Boolean(label))
  const other = sel.other.trim()
  if (question.has_preview && other) return `${picked.join(', ')} · ${other}`
  return [...picked, ...(other ? [other] : [])].join(', ')
}
