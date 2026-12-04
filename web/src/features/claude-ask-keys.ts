// Keys for one tap on a Claude AskUserQuestion option. The plain list picks
// on the digit alone; with option previews (side-by-side layout) a digit only
// moves the cursor and Enter picks — a lone digit left the question waiting.
import type { ElicitQuestion } from './session-elicitation'

export function claudeAskPickKeys(
  question: ElicitQuestion | undefined,
  index: number,
): Array<string> {
  const digit = String(index + 1)
  if (question?.has_preview && !question.multi_select) return [digit, 'Enter']
  return [digit]
}

/**
 * Digit of Claude's "Type something" row (options + 1), or 0 when the
 * question has none: preview layouts offer notes instead, and on a
 * multi-select list Tab from that row stops at Submit rather than moving on
 * (measured on Claude Code 2.1.336), which claudeAskMultiDoneKeys relies on.
 */
export function claudeAskTypeDigit(question: ElicitQuestion | undefined) {
  if (!question || question.multi_select || question.has_preview) return 0
  const n = question.options.length
  return n >= 1 && n <= 4 ? n + 1 : 0
}

// Keys that finish a multi-select question. On a checkbox row Enter only
// toggles that row (2026-12-03: two rounds of "Enter, Enter" un-ticked and
// re-ticked option 1 and never submitted); Tab moves to the next question or
// the Submit tab. With one question the card has no review step of its own,
// so Enter on "Submit answers" follows.
export function claudeAskMultiDoneKeys(total: number): Array<string> {
  return total > 1 ? ['Tab'] : ['Tab', 'Enter']
}

// Claude reads the focused index on its next render: Enter in the same tick
// as the digit would pick the old row.
const SETTLE_MS = 150

/** Send keys in order with a settle gap; a failed write stops the rest. */
export async function sendClaudeAskKeys(
  keys: Array<string>,
  onKey: (key: string) => Promise<unknown> | void,
): Promise<boolean> {
  for (const [i, key] of keys.entries()) {
    if (i > 0) await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
    if ((await onKey(key)) === false) return false
  }
  return true
}

/** Send the tap's keys in order; a failed write stops before Enter. */
export function sendClaudeAskPick(
  question: ElicitQuestion | undefined,
  index: number,
  onKey: (key: string) => Promise<unknown> | void,
): Promise<boolean> {
  return sendClaudeAskKeys(claudeAskPickKeys(question, index), onKey)
}
