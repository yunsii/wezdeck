// A tool call's body as code: Edit / Write diffs with line numbers and
// syntax colours, like the desk's TUI. The host sends either unified hunks
// (`@@ -a,b +c,d @@`, from Claude's structuredPatch once the call returned,
// native/wezdeck-host/tool_patch.go) or, before that and for other agents,
// "- old" / "+ new" lines. Anything else (commands, results) is plain.
import { langOf } from '#/lib/highlight'
import { cn } from '#/lib/utils'
import { CodeLines } from './code-lines'
import type { CodeRow } from './code-lines'
import type { ReviewSource } from './code-review'

export type Row = CodeRow

const HUNK = /^@@ -(\d+)(?:,\d+)? \+(\d+)(?:,\d+)? @@/

/** body text → rows; `code` says whether the rows are source (worth colours) */
export function parseBody(text: string): { rows: Array<Row>; code: boolean } {
  const lines = text.split('\n')
  if (HUNK.test(lines[0] ?? '')) {
    let oldNo = 0
    let newNo = 0
    const rows = lines.map((line): Row => {
      const hunk = HUNK.exec(line)
      if (hunk) {
        oldNo = Number(hunk[1])
        newNo = Number(hunk[2])
        return { kind: 'hunk', text: line }
      }
      const mark = line[0]
      const body = line.slice(1)
      if (mark === '-') return { kind: 'del', text: body, no: oldNo++ }
      if (mark === '+') return { kind: 'add', text: body, no: newNo++ }
      if (mark === ' ') {
        oldNo++
        return { kind: 'ctx', text: body, no: newNo++ }
      }
      return { kind: 'note', text: line } // "… (+N lines)", "\ No newline"
    })
    return { rows, code: true }
  }
  const diff = lines.some((l) => l.startsWith('- ') || l.startsWith('+ '))
  if (diff)
    return {
      rows: lines.map((line): Row => {
        if (line.startsWith('- ')) return { kind: 'del', text: line.slice(2) }
        if (line.startsWith('+ ')) return { kind: 'add', text: line.slice(2) }
        return { kind: 'note', text: line }
      }),
      code: true,
    }
  return {
    rows: lines.map((line) => ({ kind: 'ctx', text: line })),
    code: false,
  }
}

export function ToolBody({
  text,
  file,
  className,
  testId,
  scrollable = true,
  review,
}: {
  text: string
  file?: string
  className?: string
  testId?: string
  scrollable?: boolean
  /** picking lines writes a review comment on this file (code-review.tsx) */
  review?: Omit<ReviewSource, 'kind'>
}) {
  const { rows, code } = parseBody(text)
  // a Write body is the file itself: colour it too
  const lang = code || file ? langOf(file) : null
  return (
    <CodeLines
      rows={rows}
      lang={lang}
      variant="diff"
      marks={code}
      review={review ? { ...review, kind: 'diff' } : undefined}
      testId={testId}
      className={cn(
        'max-h-80 rounded-control bg-brand-deck py-1.5 leading-snug',
        scrollable ? 'overflow-auto' : 'overflow-hidden',
        className,
      )}
    />
  )
}
