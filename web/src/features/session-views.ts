// The 会话 list's three views (docs/web-pwa.md "Session views"):
//   · 收件箱 inbox   — what wants you: 需要你 (waiting on a permission /
//                      question, or a failed turn) and 已完成 (unseen done),
//                      then 待跟进 — sessions you marked to come back to (a
//                      tag set to show here in the tag panel, or a follow-up
//                      note): last, not in the badge, not on Alt+J
//   · 进行中 running — what is moving, for its progress
//   · 全部 all       — every row
// All three render the same repository sections and rows; a view filters
// them. Inside a repository the inbox puts 需要你 rows above 已完成 rows,
// each keeping the list's own (dragged) order, so the only thing that moves
// a row is its state. A view holds its rows: a handled one — or one whose
// state left the view, like a 进行中 row that finished — stays, dimmed,
// until the view is re-read (leaving it, re-tapping its tab, re-tapping 会话),
// so nothing drops out under a finger while you work down the list.
// Alt+J / Alt+K / Alt+L walk these same rows.
import { useSyncExternalStore } from 'react'

import { needsYou } from './console-sessions'
import type { SessionCard } from './session-card'
import { chatTone } from './session-chats'

export type SessionView = 'inbox' | 'running' | 'all'
/** the tabs' order, left to right (a sideways swipe on the list walks it) */
export const VIEW_ORDER: Array<SessionView> = ['inbox', 'running', 'all']
export type QueueSection = 'problem' | 'done' | 'running' | 'follow'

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
>

/** 需要你: waiting on you, or a turn that failed */
export const isProblem = (row: Row) =>
  !row.restart_pending &&
  (needsYou(row) || (row.status === 'done' && Boolean(row.turn_failed)))

/** 已完成: finished and not yet seen */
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

export function sectionOf(row: Row): QueueSection | undefined {
  if (row.ticket_id) return undefined
  if (isProblem(row)) return 'problem'
  if (isDoneItem(row)) return 'done'
  if (isRunningItem(row)) return 'running'
  if (isFollowItem(row)) return 'follow'
  return undefined
}

/**
 * `section` is the row's latest section (the jumps walk it); `seen` every
 * section it was held in since the read, so a view keeps a row whose state
 * moved out of it (a 进行中 row that finished stays there, dimmed).
 */
export type Held = {
  id: string
  section: QueueSection
  seen: Array<QueueSection>
}

/**
 * Fold the current rows into the held set: a row entering a section is held
 * in it (a section change re-holds it in the new one, remembering the old in
 * `seen`); a row in no section stays held where it was (dimmed by the
 * caller). Order lives in the list, not here. Pure — the store below keeps
 * the result.
 */
export function foldQueue(held: Array<Held>, rows: Array<Row>): Array<Held> {
  const next = [...held]
  const at = new Map(next.map((item, index) => [item.id, index]))
  for (const row of rows) {
    const section = sectionOf(row)
    if (!section) continue
    const index = at.get(row.id)
    if (index === undefined) next.push({ id: row.id, section, seen: [section] })
    else if (next[index].section !== section) {
      const { seen } = next[index]
      next[index] = {
        id: row.id,
        section,
        seen: seen.includes(section) ? seen : [...seen, section],
      }
    }
  }
  return next
}

export type QueueItem<TRow> = { row: TRow; active: boolean }

/**
 * The held rows of `sections`, section by section, each in the order of
 * `rows` (the list's); `active` = still in that section now.
 */
export function queueRows<TRow extends Row>(
  held: Array<Held>,
  rows: Array<TRow>,
  sections: Array<QueueSection>,
): Array<QueueItem<TRow>> {
  const sectionById = new Map(held.map((item) => [item.id, item.section]))
  const out: Array<QueueItem<TRow>> = []
  for (const section of sections)
    for (const row of rows)
      if (sectionById.get(row.id) === section)
        out.push({ row, active: sectionOf(row) === section })
  return out
}

/** the sections a view shows, in their order inside a repository */
export const VIEW_SECTIONS: Record<
  Exclude<SessionView, 'all'>,
  Array<QueueSection>
> = {
  inbox: ['problem', 'done', 'follow'],
  running: ['running'],
}

// --- store: the chosen view (remembered per browser) and the held queue ---

const VIEW_KEY = 'wezdeck.session-view'
const readView = (): SessionView => {
  try {
    const value = localStorage.getItem(VIEW_KEY)
    return value === 'inbox' || value === 'running' ? value : 'all'
  } catch {
    return 'all'
  }
}

let view: SessionView | undefined
let held: Array<Held> = []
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

export const currentView = () => (view ??= readView())

/** switch view; the queue is re-read (handled rows drop out) */
export function setSessionView(next: SessionView) {
  view = next
  held = []
  try {
    localStorage.setItem(VIEW_KEY, next)
  } catch {
    // not remembered: the list opens on 全部
  }
  emit()
}

/** re-read the queue in place (re-tapping a view tab or 会话) */
export function resetQueue() {
  held = []
  emit()
}

export const useSessionView = () =>
  useSyncExternalStore(subscribe, currentView, (): SessionView => 'all')

/** the held queue folded with `rows` (stored, so every reader agrees) */
export function useHeldQueue(rows: Array<Row>): Array<Held> {
  useSyncExternalStore(
    subscribe,
    () => version,
    () => 0,
  )
  const next = foldQueue(held, rows)
  if (
    next.length !== held.length ||
    next.some(
      (item, i) => item.id !== held[i].id || item.section !== held[i].section,
    )
  )
    held = next
  return held
}

/** ids of a kind's stops, in view order (Alt+J / Alt+K / Alt+L, 下一个) */
export function queueStops(
  queue: Array<Held>,
  rows: Array<Row>,
  sections: Array<QueueSection>,
): Array<string> {
  return queueRows(queue, rows, sections)
    .filter((item) => item.active)
    .map((item) => item.row.id)
}
