// One numbered, syntax-coloured line view for both a diff (a tool call's
// Edit, Git 状态's hunks — chat-diff.tsx's ToolBody) and a whole file (the
// file viewer, host-file-body.tsx's CodeFileBody): the same rows, tokens
// and line numbers, so a review comment (code-review.tsx) works on either.
import { startTransition, useEffect, useMemo, useRef, useState } from 'react'

import { highlightLines } from '#/lib/highlight'
import type { Token } from '#/lib/highlight'
import { cn } from '#/lib/utils'
import { ReviewLayer, useReviewLines } from './code-review'
import type { ReviewSource } from './code-review'

export type CodeRow = {
  kind: 'hunk' | 'del' | 'add' | 'ctx' | 'note'
  text: string
  /** the line number: old side for a removed line, new side otherwise */
  no?: number
}

/** a source row (worth colours, can be picked); hunk heads and notes are not */
export const isCodeRow = (row: CodeRow) =>
  row.kind !== 'hunk' && row.kind !== 'note'

/** colours for the code rows, once the grammar loaded (plain until then) */
function useTokens(rows: Array<CodeRow>, lang: string | null) {
  const [tokens, setTokens] = useState<Array<Array<Token>> | null>(null)
  const key = rows.map((row) => row.text).join('\n')
  useEffect(() => {
    if (!lang) {
      setTokens(null)
      return
    }
    let live = true
    void highlightLines(
      rows.filter(isCodeRow).map((row) => row.text),
      lang,
    ).then((out) => {
      if (live) startTransition(() => setTokens(out))
    })
    return () => {
      live = false
    }
  }, [key, lang])
  return tokens
}

const ROW_TONE: Record<CodeRow['kind'], string> = {
  del: 'bg-brand-error/12',
  add: 'bg-brand-done/12',
  ctx: '',
  hunk: 'text-brand-label',
  note: 'text-brand-label',
}
const MARK: Record<CodeRow['kind'], string> = {
  del: '-',
  add: '+',
  ctx: ' ',
  hunk: '',
  note: '',
}

/**
 * `diff`: compact rows that wrap (a chat card, a diff pane); `file`: the
 * reader's roomier rows that scroll sideways, rendered in chunks the
 * browser may skip while off screen (`.code-chunk`), each `data-line`.
 */
type Variant = 'diff' | 'file'

const CHUNK_LINES = 60

export function CodeLines({
  rows,
  lang,
  variant,
  marks = false,
  highlight,
  marked,
  review,
  testId,
  className,
}: {
  rows: Array<CodeRow>
  lang: string | null
  variant: Variant
  /** the − / + column of a diff */
  marks?: boolean
  /** line numbers to mark and scroll to (a `#L10-L20` link) */
  highlight?: { start: number; end: number }
  /** line numbers tinted as added (a whole file beside its diff) */
  marked?: ReadonlySet<number>
  /** where the lines come from: picking them writes a review comment */
  review?: ReviewSource
  testId?: string
  className?: string
}) {
  const tokens = useTokens(rows, lang)
  const numbered = rows.some((row) => row.no !== undefined)
  const width = String(Math.max(0, ...rows.map((row) => row.no ?? 0))).length
  const target = useRef<HTMLDivElement>(null)
  const pick = useReviewLines(rows, review)
  // the token line of each row (code rows only have one)
  const tokenAt = useMemo(() => {
    let at = 0
    return rows.map((row) => (isCodeRow(row) ? at++ : -1))
  }, [rows])
  useEffect(() => {
    if (!highlight || !target.current) return
    target.current.scrollIntoView({ block: 'center', behavior: 'instant' })
  }, [highlight?.start, rows])
  const file = variant === 'file'
  const line = (row: CodeRow, index: number) => {
    const coded = isCodeRow(row)
    const words = coded ? tokens?.[tokenAt[index]] : undefined
    const hit = Boolean(
      highlight &&
      row.no !== undefined &&
      row.no >= highlight.start &&
      row.no <= highlight.end,
    )
    const picked = pick?.picked(index)
    const changed = row.no !== undefined && marked?.has(row.no)
    return (
      <div key={index}>
        <div
          ref={hit && row.no === highlight?.start ? target : undefined}
          data-row={row.kind}
          data-line={file ? row.no : undefined}
          data-highlighted={hit ? 'true' : undefined}
          data-picked={picked ? '' : undefined}
          data-changed={changed ? '' : undefined}
          onClick={pick ? (event) => pick.click(event, index) : undefined}
          className={cn(
            'flex min-w-0',
            file && 'px-3',
            ROW_TONE[row.kind],
            changed && ROW_TONE.add,
            hit && 'bg-brand-running/15',
            picked && 'bg-brand-running/20',
            pick && coded && 'cursor-pointer',
          )}
        >
          {numbered ? (
            <span
              aria-hidden
              style={{ width: `${width + 1}ch` }}
              className={cn(
                'shrink-0 text-right tabular-nums select-none',
                file ? 'pr-3' : 'pr-1',
                hit || picked
                  ? 'font-medium text-status-running'
                  : 'text-brand-label/70',
              )}
            >
              {row.no ?? ''}
            </span>
          ) : null}
          {marks && coded ? (
            <span
              aria-hidden
              className={cn(
                'w-[2ch] shrink-0 text-center select-none',
                row.kind === 'del' && 'text-status-error',
                row.kind === 'add' && 'text-status-done',
              )}
            >
              {MARK[row.kind]}
            </span>
          ) : null}
          <span
            className={cn(
              'min-w-0 flex-1',
              file ? 'whitespace-pre' : 'px-1 break-all whitespace-pre-wrap',
            )}
          >
            {words
              ? words.map((token, i) => (
                  <span key={i} className="code-token" style={token.style}>
                    {token.content}
                  </span>
                ))
              : row.text || ' '}
          </span>
        </div>
        {pick ? <ReviewLayer pick={pick} index={index} /> : null}
      </div>
    )
  }
  const body = file
    ? chunked(rows).map((chunk) => {
        const keep =
          chunk.start === 0 ||
          (highlight !== undefined &&
            chunk.rows.some((row) => row.no === highlight.start)) ||
          (pick?.near(chunk.start, chunk.start + chunk.rows.length) ?? false)
        return (
          <div key={chunk.start} className={keep ? undefined : 'code-chunk'}>
            {chunk.rows.map((row, offset) => line(row, chunk.start + offset))}
          </div>
        )
      })
    : rows.map(line)
  return (
    <pre
      data-testid={testId}
      data-lang={lang ?? undefined}
      data-review={pick ? '' : undefined}
      tabIndex={pick ? 0 : undefined}
      onKeyDown={pick?.keyDown}
      className={cn(
        'max-w-full min-w-0 font-mono text-meta outline-none focus-visible:ring-2 focus-visible:ring-brand-running',
        className,
      )}
    >
      {file ? <div>{body}</div> : body}
    </pre>
  )
}

function chunked(rows: Array<CodeRow>) {
  const out: Array<{ start: number; rows: Array<CodeRow> }> = []
  for (let i = 0; i < rows.length; i += CHUNK_LINES)
    out.push({ start: i, rows: rows.slice(i, i + CHUNK_LINES) })
  return out
}
