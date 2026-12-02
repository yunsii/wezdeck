// The 会话 list's three views (docs/web-pwa.md "Session views"):
//   · 收件箱 inbox   — what wants you: 需要你 (waiting on a permission /
//                      question, or a failed turn) above 已完成 (unseen done)
//   · 进行中 running — what is moving, for its progress
//   · 全部 all       — the map: every row in its fixed / dragged place
// Queues hold still: entering a view orders its rows by when they entered
// their state (oldest first); a row that arrives later lands at the bottom
// of its section; a handled one stays, dimmed, until the view is re-read
// (leaving it, re-tapping its tab, re-tapping 会话). So nothing moves under
// a finger while you work down the list — the lesson of the retired 现在 tab.
// Alt+J / Alt+K / Alt+L and the detail's 下一个 walk these same queues.
import { useSyncExternalStore } from 'react'

import { needsYou } from './console-sessions'
import type { SessionCard } from './session-card'
import { chatTone } from './session-chats'

export type SessionView = 'inbox' | 'running' | 'all'
export type QueueSection = 'problem' | 'done' | 'running'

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

export function sectionOf(row: Row): QueueSection | undefined {
  if (row.ticket_id) return undefined
  if (isProblem(row)) return 'problem'
  if (isDoneItem(row)) return 'done'
  if (isRunningItem(row)) return 'running'
  return undefined
}

/** when the row entered its state: waiting → attention ts; done / running → order_at */
export const enteredAt = (row: Row) =>
  needsYou(row) ? row.ts : (row.order_at ?? row.ts)

type Held = { id: string; section: QueueSection }

/**
 * Fold the current rows into the held queue: a new row appends to the end
 * (rows arriving together in entered-at order); a row that changed section
 * moves to the end of its new one; a row in no section stays where it was
 * (dimmed by the caller). Pure — the store below keeps the result.
 */
export function foldQueue(held: Array<Held>, rows: Array<Row>): Array<Held> {
  const next = [...held]
  const at = new Map(next.map((item, index) => [item.id, index]))
  const arrivals: Array<{ row: Row; section: QueueSection }> = []
  for (const row of rows) {
    const section = sectionOf(row)
    if (!section) continue
    const index = at.get(row.id)
    if (index === undefined) arrivals.push({ row, section })
    else if (next[index].section !== section) {
      next[index] = { id: '', section: next[index].section }
      arrivals.push({ row, section })
    }
  }
  arrivals.sort(
    (a, b) =>
      enteredAt(a.row) - enteredAt(b.row) || a.row.id.localeCompare(b.row.id),
  )
  return [
    ...next.filter((item) => item.id),
    ...arrivals.map(({ row, section }) => ({ id: row.id, section })),
  ]
}

export type QueueItem<TRow> = { row: TRow; active: boolean }

/** a section's rows in held order; `active` = still in that section now */
export function queueRows<TRow extends Row>(
  held: Array<Held>,
  rows: Array<TRow>,
  sections: Array<QueueSection>,
): Array<QueueItem<TRow>> {
  const byId = new Map(rows.map((row) => [row.id, row]))
  const out: Array<QueueItem<TRow>> = []
  for (const section of sections)
    for (const item of held) {
      if (item.section !== section) continue
      const row = byId.get(item.id)
      if (row) out.push({ row, active: sectionOf(row) === section })
    }
  return out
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
    next.some((item, i) => item.id !== held[i].id)
  )
    held = next
  return held
}

/** ids of a kind's stops, in queue order (Alt+J / Alt+K / Alt+L, 下一个) */
export function queueStops(
  queue: Array<Held>,
  rows: Array<Row>,
  sections: Array<QueueSection>,
): Array<string> {
  return queueRows(queue, rows, sections)
    .filter((item) => item.active)
    .map((item) => item.row.id)
}
