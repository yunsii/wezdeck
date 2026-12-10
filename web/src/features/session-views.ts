// The 会话 list is one list in three sections (docs/web-pwa.md "Session
// views"), each newest first by a time that does not churn:
//   · 待处理 pending — like mail: a session enters when its agent wants you
//                      (a question, a finished or failed turn) and stays,
//                      read or not, until you mark it 处理完, snooze it
//                      (稍后) or start a new turn in it. 需要你 (waiting,
//                      failed) above 已完成 (finished; read ones dimmed; a
//                      snooze that came due) above 待跟进 (starred, or a
//                      session you tagged / noted to come back to); each by
//                      when it last wanted you (inbox.event_at). The
//                      membership is the host's (session_inbox.go), so every
//                      device and every reload show the same list.
//   · 进行中 running — what is moving now, by when its turn started
//   · 已处理 handled — the rest, folded, by when you put it away
// Alt+J / Alt+K / Alt+L walk these same rows in this order.
import { useSyncExternalStore } from 'react'

import { needsYou } from './console-sessions'
import type { SessionCard } from './session-card'
import { chatTone } from './session-chats'

export type QueueSection = 'problem' | 'done' | 'running' | 'follow'
/** the list's sections, top to bottom */
export type ListSection = 'pending' | 'running' | 'handled'
export const LIST_SECTIONS: Array<ListSection> = [
  'pending',
  'running',
  'handled',
]
/** 待处理's bands, top to bottom */
export const PENDING_BANDS: Array<QueueSection> = ['problem', 'done', 'follow']

type Row = Pick<
  SessionCard,
  | 'id'
  | 'status'
  | 'waiting_kind'
  | 'turn_failed'
  | 'running_kind'
  | 'restart_pending'
  | 'ts'
  | 'order_at'
  | 'ticket_id'
  | 'tags'
  | 'follow_up'
  | 'inbox'
>

/** 需要你: waiting on you, or a turn that failed */
export const isProblem = (row: Row) =>
  !row.restart_pending &&
  (needsYou(row) || (row.status === 'done' && Boolean(row.turn_failed)))

/** 已完成: finished, read or not, until 处理完 */
export const isDoneItem = (row: Row) =>
  !row.restart_pending &&
  !needsYou(row) &&
  row.status === 'done' &&
  !row.turn_failed

export const isRunningItem = (row: Row) => chatTone(row) === 'running'

/** tags whose sessions show in 收件箱's 待跟进 group (the sessions reply's
 * `inbox_tags`, set by useSessions as each reply lands) */
let inboxTags: ReadonlySet<string> = new Set()
export function setInboxTags(tags: ReadonlyArray<string> = []) {
  if (tags.length === inboxTags.size && tags.every((tag) => inboxTags.has(tag)))
    return
  inboxTags = new Set(tags)
}

/** 待跟进: marked to come back to — a 收件箱 tag or a follow-up note */
export const isFollowItem = (row: Row) =>
  !row.restart_pending &&
  (Boolean(row.follow_up?.trim()) ||
    Boolean(row.tags?.some((tag) => inboxTags.has(tag))))

/** in the 收件箱 (an older host without inbox state: by live state) */
const inInbox = (row: Row) =>
  row.inbox ? row.inbox.in : isProblem(row) || isDoneItem(row)

export function sectionOf(row: Row): QueueSection | undefined {
  if (row.ticket_id) return undefined
  if (inInbox(row)) {
    if (isProblem(row)) return 'problem'
    if (row.inbox?.starred) return 'follow'
    return 'done'
  }
  if (isRunningItem(row)) return 'running'
  if (isFollowItem(row)) return 'follow'
  return undefined
}

/** read, in the inbox: dimmed like read mail (needs-you rows never are) */
export const isReadItem = (row: Row) =>
  sectionOf(row) === 'done' && !isProblem(row) && row.inbox
    ? !row.inbox.unread && !row.inbox.due
    : false

export type QueueItem<TRow> = { row: TRow; active: boolean }

/** the list section a row sits in */
export function listSectionOf(row: Row): ListSection | undefined {
  if (row.ticket_id) return undefined
  const section = sectionOf(row)
  if (section === 'running') return 'running'
  return section ? 'pending' : 'handled'
}

/**
 * The time a row sorts by in its section, newest first. Each is set once
 * per event, so a list left open does not reshuffle: 待处理 by when it last
 * wanted you, 进行中 by when its turn started (order_at), 已处理 by when you
 * put it away.
 */
export function sectionTime(row: Row, section = listSectionOf(row)): number {
  const fallback = row.order_at ?? row.ts
  if (section === 'pending') return row.inbox?.event_at || fallback
  if (section === 'handled') return row.inbox?.handled_at || fallback
  return fallback
}

/** the rows of `sections`, section by section, each newest first */
export function queueRows<TRow extends Row>(
  rows: Array<TRow>,
  sections: Array<QueueSection>,
): Array<QueueItem<TRow>> {
  const out: Array<QueueItem<TRow>> = []
  for (const section of sections)
    for (const row of rows
      .filter((item) => sectionOf(item) === section)
      .sort((a, b) => sectionTime(b) - sectionTime(a)))
      out.push({ row, active: !isReadItem(row) })
  return out
}

// --- store: a version readers re-render on (a reset re-reads the list) ---

let version = 0
const listeners = new Set<() => void>()
const emit = () => {
  version += 1
  listeners.forEach((fn) => fn())
}
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

/** re-read the list in place (re-tapping 会话) */
export function resetQueue() {
  emit()
}

/** ids of a kind's stops, in view order (Alt+J / Alt+K / Alt+L, 下一个) */
export function queueStops(
  rows: Array<Row>,
  sections: Array<QueueSection>,
): Array<string> {
  return queueRows(rows, sections)
    .filter((item) => item.active)
    .map((item) => item.row.id)
}

/** the view store's version, for readers that must re-render on a reset */
export const useViewVersion = () =>
  useSyncExternalStore(
    subscribe,
    () => version,
    () => 0,
  )
