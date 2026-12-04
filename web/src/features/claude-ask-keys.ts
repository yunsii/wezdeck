// A whole Claude AskUserQuestion answer as one key plan. The card is a local
// form (picks + typed text per question); Submit compiles it here and the
// host plays the steps in order, 150 ms apart (agent_claude_ask_answer.go).
// After Orca's buildAskAnswerKeys (stablyai/orca native-chat-ask-answer.ts);
// every rule below was replayed on Claude Code 2.1.336 — re-check them with
// scripts/dev/claude-ask-replay.sh after a Claude Code upgrade
// (scenarios: web/tests/fixtures/claude-ask-scenarios.json).
import type { ElicitQuestion } from './session-elicitation'

export type AskStep = { key: string } | { text: string }

/** one question's answer: option indices in display order + typed text */
export type AskSelection = { picks: Array<number>; other: string }

export const emptySelection = (): AskSelection => ({ picks: [], other: '' })

/** The digit of the "Type something" row (options + 1). */
export function typeSomethingDigit(question: ElicitQuestion): string {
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

/**
 * Per question:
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
 * one more Enter submits. review: the pane is already there.
 */
export function buildClaudeAskSteps(
  questions: ReadonlyArray<ElicitQuestion>,
  selections: ReadonlyArray<AskSelection | undefined>,
  review = false,
): Array<AskStep> {
  if (review) return [{ key: 'Enter' }]
  const steps: Array<AskStep> = []
  const key = (k: string) => steps.push({ key: k })
  questions.forEach((q, qi) => {
    const sel = selections[qi] ?? emptySelection()
    const other = sel.other.trim()
    if (q.multi_select) {
      for (const i of sel.picks) key(String(i + 1))
      if (other) {
        key(typeSomethingDigit(q))
        steps.push({ text: other })
        key('Tab')
        key('Enter')
      } else key('Tab')
    } else if (q.has_preview) {
      const index = sel.picks[0] ?? 0
      // row 1 starts focused, and a note only binds to a row focus moved
      // to: "1, n, note" sent "(no option selected) notes: …" (Orca's
      // STA note; replayed on 2.1.336)
      if (index === 0 && other && q.options.length > 1) key('2')
      key(String(index + 1))
      if (other) {
        key('n')
        steps.push({ text: other })
      }
      key('Enter')
    } else if (other) {
      key(typeSomethingDigit(q))
      steps.push({ text: other })
      key('Enter')
    } else key(String((sel.picks[0] ?? 0) + 1))
  })
  const endsOnReview =
    questions.length > 1 || Boolean(questions[0]?.multi_select)
  if (endsOnReview) key('Enter')
  return steps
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
