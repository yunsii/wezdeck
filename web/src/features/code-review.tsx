// Review comments on code a session shows — a diff (Git 状态, a tool call's
// Edit) or a whole file (the file viewer): pick lines in CodeLines
// (code-lines.tsx), write a comment, and the comments of the session wait in
// a tray until 发到会话 puts them, as one message, in the composer's draft.
// Kept per session in localStorage (lib/review-comments.ts), so closing a
// sheet or reloading the page loses none. Traced `review` (`action`
// add / remove / send / clear, `source`, `lines`, `n`, `files`).
import { useLingui } from '@lingui/react/macro'
import { MessageSquarePlus, Send, X } from 'lucide-react'
import { createContext, useContext, useState } from 'react'
import type { ReactNode } from 'react'
import { toast } from 'sonner'

import { Button } from '#/components/ui/button'
import { Textarea } from '#/components/ui/textarea'
import { trace } from '#/lib/client-trace'
import {
  addReviewComment,
  clearReviewComments,
  formatReview,
  removeReviewComment,
  restoreReviewComments,
  reviewExcerpt,
  reviewLines,
  useReviewComments,
} from '#/lib/review-comments'
import type { ReviewComment } from '#/lib/review-comments'
import { cn } from '#/lib/utils'
import type { CodeRow } from './code-lines'

/** where picked lines come from: a file path and, for a diff, which side */
export type ReviewSource = {
  path: string
  /** what version: "uncommitted", a commit sha; none for the file on disk */
  ref?: string
  kind: 'diff' | 'file'
}

type ReviewContextValue = {
  sessionId: string
  /** put the text in the session composer's draft */
  send: (text: string) => void
}

const ReviewContext = createContext<ReviewContextValue | null>(null)

/** a writable session's pages: code shown inside them can be commented on */
export function ReviewProvider({
  sessionId,
  send,
  children,
}: {
  sessionId: string
  send?: (text: string) => void
  children: ReactNode
}) {
  return send ? (
    <ReviewContext.Provider value={{ sessionId, send }}>
      {children}
    </ReviewContext.Provider>
  ) : (
    children
  )
}

const pickable = (row: CodeRow | undefined) =>
  Boolean(row && row.kind !== 'hunk' && row.kind !== 'note' && row.no)

const sameSource = (comment: ReviewComment, source: ReviewSource) =>
  comment.path === source.path &&
  (comment.ref ?? '') === (source.ref ?? '') &&
  comment.kind === source.kind

export type ReviewLines = NonNullable<ReturnType<typeof useReviewLines>>

/**
 * Picking lines in one CodeLines: a click picks a line (shift-click, J / K
 * stretch it), j / k move, c or Enter writes a comment, Esc lets go. Null
 * when the lines have no source or the page is not a writable session.
 */
export function useReviewLines(
  rows: Array<CodeRow>,
  source: ReviewSource | undefined,
) {
  const context = useContext(ReviewContext)
  const comments = useReviewComments(context?.sessionId)
  const [range, setRange] = useState<{ anchor: number; focus: number }>()
  const [writing, setWriting] = useState(false)
  if (!context || !source) return null
  const from = range ? Math.min(range.anchor, range.focus) : -1
  const to = range ? Math.max(range.anchor, range.focus) : -1
  const mine = comments.filter((comment) => sameSource(comment, source))
  const atRow = (index: number) => {
    const row = rows[index]
    return mine.filter(
      (comment) => comment.at.kind === row.kind && comment.at.no === row.no,
    )
  }
  const reveal = (pre: HTMLElement, index: number) =>
    requestAnimationFrame(() => {
      const row = pre.querySelectorAll('[data-row]')[index] as
        HTMLElement | undefined
      row?.scrollIntoView({ block: 'nearest' })
    })
  const letGo = () => {
    setRange(undefined)
    setWriting(false)
  }
  const add = (body: string) => {
    const picked = rows.slice(from, to + 1).filter(pickable)
    const last = picked.at(-1)
    if (!body.trim() || !last || last.no === undefined) return
    addReviewComment(context.sessionId, {
      path: source.path,
      ref: source.ref,
      kind: source.kind,
      ...reviewLines(picked),
      code: reviewExcerpt(picked, source.kind === 'diff'),
      body: body.trim(),
      at: { kind: last.kind, no: last.no },
    })
    trace('review', {
      action: 'add',
      source: source.kind,
      lines: picked.length,
    })
    letGo()
  }
  return {
    from,
    to,
    writing,
    picked: (index: number) => index >= from && index <= to,
    /** keep a chunk with a pick or a comment rendered */
    near: (start: number, end: number) =>
      (from < end && to >= start) ||
      rows.slice(start, end).some((_, i) => atRow(start + i).length > 0),
    atRow,
    remove: (id: string) => {
      removeReviewComment(context.sessionId, id)
      trace('review', { action: 'remove', source: source.kind })
    },
    write: () => setWriting(true),
    cancel: () => setWriting(false),
    letGo,
    add,
    click: (event: React.MouseEvent, index: number) => {
      if (!pickable(rows[index])) return
      // a drag that selected text is a copy, not a pick
      const selection = getSelection()
      if (selection && !selection.isCollapsed) return
      if (event.shiftKey && range) setRange({ ...range, focus: index })
      else if (from === index && to === index && !writing) letGo()
      else setRange({ anchor: index, focus: index })
      if (!event.shiftKey) setWriting(false)
    },
    keyDown: (event: React.KeyboardEvent<HTMLElement>) => {
      if (event.target !== event.currentTarget) return
      const key = event.key
      if (key === 'Escape' && range) {
        event.preventDefault()
        event.stopPropagation()
        letGo()
        return
      }
      if ((key === 'c' || key === 'Enter') && range) {
        event.preventDefault()
        setWriting(true)
        return
      }
      const step =
        key === 'j' || key === 'J' ? 1 : key === 'k' || key === 'K' ? -1 : 0
      if (!step) return
      event.preventDefault()
      const start = range ? range.focus : step > 0 ? -1 : rows.length
      let next = start + step
      while (next >= 0 && next < rows.length && !pickable(rows[next]))
        next += step
      if (next < 0 || next >= rows.length) return
      setRange(
        event.shiftKey && range
          ? { ...range, focus: next }
          : { anchor: next, focus: next },
      )
      setWriting(false)
      reveal(event.currentTarget, next)
    },
  }
}

/** under a row: its saved comments, then — under the last picked line — the
 * comment action or the comment box */
export function ReviewLayer({
  pick,
  index,
}: {
  pick: ReviewLines
  index: number
}) {
  const saved = pick.atRow(index)
  const last = index === pick.to
  if (!saved.length && !last) return null
  return (
    <div className="grid gap-1.5 px-2 py-1.5 font-sans whitespace-normal">
      {saved.map((comment) => (
        <SavedComment
          key={comment.id}
          comment={comment}
          onRemove={() => pick.remove(comment.id)}
        />
      ))}
      {last ? (
        pick.writing ? (
          <CommentBox onAdd={pick.add} onCancel={pick.cancel} />
        ) : (
          <PickBar pick={pick} />
        )
      ) : null}
    </div>
  )
}

function PickBar({ pick }: { pick: ReviewLines }) {
  const { t } = useLingui()
  const n = pick.to - pick.from + 1
  return (
    <div className="flex items-center gap-1" data-review-pick>
      <Button
        variant="solid"
        size="sm"
        type="button"
        data-review-write
        onClick={pick.write}
        className="inline-flex items-center gap-1.5"
      >
        <MessageSquarePlus size={14} aria-hidden />
        {n > 1
          ? t`Comment on ${n} lines`
          : t({ message: 'Comment', context: 'review' })}
      </Button>
      <Button
        variant="ghost"
        size="icon"
        type="button"
        aria-label={t`Cancel`}
        onClick={pick.letGo}
        className="inline-flex items-center justify-center"
      >
        <X size={15} aria-hidden />
      </Button>
    </div>
  )
}

function CommentBox({
  onAdd,
  onCancel,
}: {
  onAdd: (body: string) => void
  onCancel: () => void
}) {
  const { t } = useLingui()
  const [body, setBody] = useState('')
  return (
    <div className="grid gap-1.5" data-review-box>
      <Textarea
        // opened on purpose (a click or c): the comment is what comes next
        autoFocus
        rows={3}
        value={body}
        aria-label={t`Review comment`}
        placeholder={t`What should the agent change here?`}
        onChange={(event) => setBody(event.target.value)}
        onKeyDown={(event) => {
          // the sheet must not take Esc / Enter meant for the box
          event.stopPropagation()
          if (event.key === 'Escape') {
            event.preventDefault()
            onCancel()
          }
          if (event.key === 'Enter' && (event.metaKey || event.ctrlKey)) {
            event.preventDefault()
            onAdd(body)
          }
        }}
        className="text-caption"
      />
      <div className="flex justify-end gap-1.5">
        <Button variant="ghost" size="sm" type="button" onClick={onCancel}>
          {t`Cancel`}
        </Button>
        <Button
          variant="solid"
          size="sm"
          type="button"
          data-review-add
          disabled={!body.trim()}
          onClick={() => onAdd(body)}
        >
          {t`Add comment`}
        </Button>
      </div>
    </div>
  )
}

function SavedComment({
  comment,
  onRemove,
}: {
  comment: ReviewComment
  onRemove: () => void
}) {
  const { t } = useLingui()
  return (
    <div
      data-review-comment={comment.id}
      className="flex min-w-0 items-start gap-2 rounded-card bg-brand-surface px-3 py-2 text-caption text-brand-text"
    >
      <MessageSquarePlus
        size={14}
        aria-hidden
        className="mt-0.5 shrink-0 text-status-running"
      />
      <p className="min-w-0 flex-1 break-words whitespace-pre-wrap">
        {comment.body}
      </p>
      <Button
        variant="plain"
        size="none"
        type="button"
        aria-label={t`Delete comment`}
        onClick={onRemove}
        className="shrink-0 text-brand-label hover:text-brand-text"
      >
        <X size={14} aria-hidden />
      </Button>
    </div>
  )
}

/**
 * The session's waiting comments: 发到会话 puts them in the composer's draft
 * as one message and empties the tray; 清空 drops them (undo in the toast).
 * Nothing when there are none or the session is not writable.
 */
export function ReviewTray({
  onSent,
  className,
}: {
  /** after the draft took them: a sheet closes to show the composer */
  onSent?: () => void
  className?: string
}) {
  const { t } = useLingui()
  const context = useContext(ReviewContext)
  const comments = useReviewComments(context?.sessionId)
  if (!context || !comments.length) return null
  const n = comments.length
  const files = new Set(comments.map((comment) => comment.path)).size
  return (
    <div
      data-testid="review-tray"
      className={cn(
        'flex min-w-0 items-center gap-2 border-t border-brand-edge bg-brand-surface px-3 py-2',
        className,
      )}
    >
      <MessageSquarePlus
        size={15}
        aria-hidden
        className="shrink-0 text-status-running"
      />
      <span className="min-w-0 flex-1 truncate text-caption text-brand-text">
        {files > 1
          ? t`${n} comments in ${files} files`
          : t`${n} review comments`}
      </span>
      <Button
        variant="ghost"
        size="sm"
        type="button"
        onClick={() => {
          const kept = comments
          clearReviewComments(context.sessionId)
          trace('review', { action: 'clear', n })
          toast(t`Comments cleared`, {
            action: {
              label: t`Undo`,
              onClick: () => restoreReviewComments(context.sessionId, kept),
            },
          })
        }}
      >
        {t`Clear`}
      </Button>
      <Button
        variant="solid"
        size="sm"
        type="button"
        data-review-send
        onClick={() => {
          context.send(
            formatReview(comments, {
              intro: t`Please address these review comments:`,
              removed: t`removed`,
            }),
          )
          clearReviewComments(context.sessionId)
          trace('review', { action: 'send', n, files })
          onSent?.()
        }}
        className="inline-flex items-center gap-1.5"
      >
        <Send size={14} aria-hidden />
        {t`Send to session`}
      </Button>
    </div>
  )
}
