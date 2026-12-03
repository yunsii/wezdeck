// Session keyboard navigation: Alt+j / Alt+k / Alt+l / Alt+Shift+l walk the
// views' queues (session-views): Alt+j the 收件箱 (需要你, then 已完成),
// Alt+k its 已完成 alone, Alt+l / Alt+Shift+l 进行中 — the next stop after the
// open one, wrapping. A target outside the view on screen switches to its
// view (全部 holds every row, so it never switches). Jumps replace the
// history entry so back returns to the list. Alt+g / Alt+x / Alt+/ focus the
// list search box (or return to the list on narrow screens).
import { useNavigate } from '@tanstack/react-router'
import { useCallback, useEffect } from 'react'

import { useLocale } from '#/lib/locale-context'
import { recordVisit } from '#/lib/session-visits'
import { needsYou, useSessions } from './console-sessions'
import type { SessionCard } from './console-sessions'
import {
  buildChatGroups,
  chatTone,
  flattenChats,
  paintChatGroups,
} from './session-chats'
import { nextAfter, worktreeKey } from './session-order'
import { useSessionPinRows } from './session-pin'
import { useChatOrder } from './session-reorder'
import {
  currentView,
  queueRows,
  setSessionView,
  useHeldQueue,
} from './session-views'
import type { QueueSection } from './session-views'
import { trace } from '#/lib/client-trace'

export type JumpKind = 'waiting' | 'done' | 'running'

/** the queue sections each jump walks: Alt+J the whole 收件箱, Alt+K its 已完成 */
const JUMP_SECTIONS: Record<JumpKind, Array<QueueSection>> = {
  waiting: ['problem', 'done'],
  done: ['done'],
  running: ['running'],
}

export const JUMP_KINDS: Record<JumpKind, (row: SessionCard) => boolean> = {
  waiting: (row) => needsYou(row),
  done: (row) => !needsYou(row) && row.status === 'done',
  // the list row's ⟳ LED: a turn waiting only on background tasks still runs
  running: (row) => chatTone(row) === 'running',
}

/** per-kind session counts — the same rows Alt+j / Alt+k / Alt+l cycle */
export function countJumpKinds(
  rows: Array<SessionCard>,
): Record<JumpKind, number> {
  const counts: Record<JumpKind, number> = { waiting: 0, done: 0, running: 0 }
  for (const row of rows)
    for (const kind of Object.keys(JUMP_KINDS) as Array<JumpKind>)
      if (JUMP_KINDS[kind](row)) counts[kind] += 1
  return counts
}

export function useSessionNav(current: string) {
  const sessions = useSessions()
  const navigate = useNavigate()
  const { locale } = useLocale()
  const rows = useSessionPinRows(sessions.data?.sessions ?? [])
  // the list as painted (pins first), so a jump walks what you see
  const order = useChatOrder(sessions.data?.chat_order)
  const groups = paintChatGroups(buildChatGroups(rows, order))
  const chats = flattenChats(groups)
  // jump targets: every session, not just each worktree's focus — two agents
  // in one worktree each get their own stop (Alt+l cycles both). `ordered`
  // keeps one focus id per worktree for the split's default pick.
  const ordered = chats.map((c) => c.focus)
  const allSessions = chats.flatMap((c) => c.sessions)
  const listOrder = allSessions.map((row) => row.id)
  const byId = new Map(allSessions.map((row) => [row.id, row]))
  const matches = (kind: JumpKind) => (id: string) => {
    const row = byId.get(id)
    return Boolean(row && JUMP_KINDS[kind](row))
  }
  /** the next `kind` session down the list from `from` (wrapping) */
  const nextOf = (kind: JumpKind, from: string, step = 1, inclusive = false) =>
    nextAfter(listOrder, matches(kind), from, step, inclusive)
  // Alt+J / Alt+K / Alt+L walk the views' rows (session-views): 收件箱
  // (需要你 then 已完成, each in list order), 已完成 alone, 进行中
  const queue = useHeldQueue(allSessions)
  const queueOf = (kind: JumpKind) => {
    const items = queueRows(queue, allSessions, JUMP_SECTIONS[kind])
    return {
      order: items.map((item) => item.row.id),
      stops: items.filter((item) => item.active).map((item) => item.row.id),
    }
  }
  /** the next stop of `kind` after `from` in its queue (wrapping) */
  const nextInQueue = (kind: JumpKind, from: string, step = 1) => {
    const walk = queueOf(kind)
    const active = new Set(walk.stops)
    return nextAfter(walk.order, (id) => active.has(id), from, step)
  }
  const go = useCallback(
    (row: SessionCard | string, opts: { replace?: boolean } = {}) => {
      const target =
        typeof row === 'string' ? rows.find((r) => r.id === row) : row
      if (!target) return
      recordVisit(worktreeKey(target))
      void navigate({
        to: '/{-$locale}/console/sessions/$id',
        params: { locale: locale === 'en' ? undefined : locale, id: target.id },
        replace: opts.replace ?? true,
      })
    },
    [rows, navigate, locale],
  )
  const jump = (
    kind: JumpKind,
    step = 1,
    opts: { replace?: boolean; via?: 'key' | 'next-bar' } = {},
  ) => {
    const id = nextInQueue(kind, current, step)
    if (!id) return id
    // the target is not in the view on screen: show its own (全部 holds all)
    const view = currentView()
    const target = kind === 'running' ? 'running' : 'inbox'
    const switched = view !== 'all' && view !== target
    if (switched) setSessionView(target)
    trace('session-follow', {
      action: 'queue-jump',
      mode: opts.via ?? 'key',
      kind,
      view,
      switched,
      from: current,
      to: id,
    })
    go(id, { replace: opts.replace })
    return id
  }
  const counts = countJumpKinds(allSessions)
  return {
    rows,
    groups,
    chats,
    ordered,
    order: listOrder,
    nextOf,
    queueOf,
    nextInQueue,
    jump,
    go,
    counts,
  }
}

/**
 * Alt+j / Alt+k / Alt+l / Alt+Shift+l jump across sessions; Alt+g / Alt+x / Alt+/
 * focus the list search box (or return to the list on narrow screens).
 */
export function useSessionKeys(
  jump: (kind: JumpKind, step?: number) => void,
  onFindList: () => void,
) {
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (!event.altKey || event.ctrlKey || event.metaKey) return
      const key = event.code.replace(/^Key/, '').toLowerCase()
      const action =
        key === 'j'
          ? () => jump('waiting')
          : key === 'k'
            ? () => jump('done')
            : key === 'l'
              ? () => jump('running', event.shiftKey ? -1 : 1)
              : key === 'g' || key === 'x' || event.code === 'Slash'
                ? onFindList
                : null
      if (!action) return
      event.preventDefault()
      action()
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [jump, onFindList])
}
