// The review comments a session's code views collected (features/
// code-review.tsx), kept per session in localStorage until sent or cleared,
// and the one message they become in the composer.
import { useSyncExternalStore } from 'react'

export type ReviewComment = {
  id: string
  path: string
  /** "uncommitted", a commit sha: none for the file on disk */
  ref?: string
  kind: 'diff' | 'file'
  /** "14" or "14-16" */
  lines: string
  /** only removed lines were picked: the numbers are the old side's */
  removed?: boolean
  /** the picked lines (a diff's with − / + marks), clipped */
  code: string
  body: string
  /** the last picked row, where the comment shows under the code */
  at: { kind: string; no: number }
  ts: number
}

type Line = { kind: string; text: string; no?: number }

const KEY = 'wezdeck:review:'
const EMPTY: Array<ReviewComment> = []
const cache = new Map<string, Array<ReviewComment>>()
const listeners = new Set<() => void>()

function read(sessionId: string) {
  const hit = cache.get(sessionId)
  if (hit) return hit
  let list = EMPTY
  try {
    const raw = localStorage.getItem(KEY + sessionId)
    if (raw) list = JSON.parse(raw) as Array<ReviewComment>
  } catch {
    // unreadable: start empty
  }
  cache.set(sessionId, list)
  return list
}

function write(sessionId: string, list: Array<ReviewComment>) {
  cache.set(sessionId, list)
  try {
    if (list.length) localStorage.setItem(KEY + sessionId, JSON.stringify(list))
    else localStorage.removeItem(KEY + sessionId)
  } catch {
    // full or blocked: the comments still live for this page
  }
  for (const listener of listeners) listener()
}

const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function useReviewComments(sessionId: string | undefined) {
  return useSyncExternalStore(
    subscribe,
    () => (sessionId ? read(sessionId) : EMPTY),
    () => EMPTY,
  )
}

export function addReviewComment(
  sessionId: string,
  comment: Omit<ReviewComment, 'id' | 'ts'>,
) {
  const ts = Date.now()
  const id = `${ts.toString(36)}-${Math.random().toString(36).slice(2, 6)}`
  write(sessionId, [...read(sessionId), { ...comment, id, ts }])
}

export function removeReviewComment(sessionId: string, id: string) {
  write(
    sessionId,
    read(sessionId).filter((comment) => comment.id !== id),
  )
}

export function clearReviewComments(sessionId: string) {
  write(sessionId, EMPTY)
}

/** undo a clear: the dropped comments back, before any added since */
export function restoreReviewComments(
  sessionId: string,
  comments: Array<ReviewComment>,
) {
  const ids = new Set(comments.map((comment) => comment.id))
  write(sessionId, [
    ...comments,
    ...read(sessionId).filter((comment) => !ids.has(comment.id)),
  ])
}

/** the picked rows' line numbers: the new side's, else (all removed) the old */
export function reviewLines(rows: Array<Line>) {
  const kept = rows.filter((row) => row.kind !== 'del' && row.no)
  const from = kept.length ? kept : rows.filter((row) => row.no)
  const nos = from.map((row) => row.no ?? 0)
  const low = Math.min(...nos)
  const high = Math.max(...nos)
  return {
    lines: low === high ? String(low) : `${low}-${high}`,
    removed: !kept.length || undefined,
  }
}

const EXCERPT_LINES = 8

/** the picked code for the message: a diff keeps its − / + marks */
export function reviewExcerpt(rows: Array<Line>, marks: boolean) {
  const mark = (row: Line) =>
    !marks ? '' : row.kind === 'del' ? '- ' : row.kind === 'add' ? '+ ' : '  '
  const shown = rows.slice(0, EXCERPT_LINES).map((row) => mark(row) + row.text)
  if (rows.length > EXCERPT_LINES)
    shown.push(`… (+${rows.length - EXCERPT_LINES})`)
  return shown.join('\n')
}

/**
 * The comments as one message: each names `path:lines` (the form agents
 * open), the version, the code it is about and the comment.
 */
export function formatReview(
  comments: Array<ReviewComment>,
  words: { intro: string; removed: string },
) {
  const fence = (code: string) => '```'.concat(code.includes('```') ? '`' : '')
  const items = comments.map((comment, index) => {
    const notes = [comment.ref, comment.removed ? words.removed : '']
      .filter(Boolean)
      .join(', ')
    const head = `${index + 1}. ${comment.path}:${comment.lines}${notes ? ` (${notes})` : ''}`
    const indent = (text: string) => text.replace(/\n/g, '\n   ')
    const mark = fence(comment.code)
    return [
      head,
      `   ${mark}`,
      `   ${indent(comment.code)}`,
      `   ${mark}`,
      `   ${indent(comment.body)}`,
    ].join('\n')
  })
  return `${words.intro}\n\n${items.join('\n\n')}`
}
