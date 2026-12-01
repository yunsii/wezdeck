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

// Claude reads the focused index on its next render: Enter in the same tick
// as the digit would pick the old row.
const SETTLE_MS = 150

/** Send the tap's keys in order; a failed write stops before Enter. */
export async function sendClaudeAskPick(
  question: ElicitQuestion | undefined,
  index: number,
  onKey: (key: string) => Promise<unknown> | void,
): Promise<boolean> {
  const keys = claudeAskPickKeys(question, index)
  for (const [i, key] of keys.entries()) {
    if (i > 0) await new Promise((resolve) => setTimeout(resolve, SETTLE_MS))
    if ((await onKey(key)) === false) return false
  }
  return true
}
