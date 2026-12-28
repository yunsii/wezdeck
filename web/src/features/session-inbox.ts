// 收件箱 writes (host `session.inbox`, session_inbox.go): read, 处理完,
// 稍后, 标星, 置底. Each lands in the list cache at once — the row moves before
// the host answers — and a failed write re-reads the list, which puts it
// back. The page that shows a session marks it read after a moment on
// screen; it no longer clears the agent's state (the old seen-ack).
import { useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { useEffect } from 'react'

import { trace } from '#/lib/client-trace'
import { hostWrite } from '#/lib/runtime-client'
import type { SessionCard, SessionInbox } from './session-card'
import { useSessions } from './session-delete-state'
import type { SessionsReply } from './session-delete-state'

export type InboxOp =
  | 'read'
  | 'archive'
  | 'snooze'
  | 'star'
  | 'unstar'
  /** 置底: under the rest of the live list until `unsink` */
  | 'sink'
  | 'unsink'
  /** cancel a pending recycle (session_inbox_recycle.go) */
  | 'keep'

/** 处理完's recycle: pending until `at`, or why the checkout stays */
export type InboxRecycle = { pending: boolean; at?: number; reason?: string }
type InboxReply = { ok: boolean; recycle?: InboxRecycle }

const HOUR = 3_600_000
const DAY = 24 * HOUR

/** 稍后: 3 小时后 / 1 天后 / 3 天后 / 1 周后 (自定义 picks its own time) */
export const SNOOZE_PRESETS = [
  { id: '3h', ms: 3 * HOUR },
  { id: '1d', ms: DAY },
  { id: '3d', ms: 3 * DAY },
  { id: '1w', ms: 7 * DAY },
] as const

/** a row worth a marker in its tag line: snoozed (until when) or back due */
/** the row's bottom line carries an inbox mark: snoozed / due, or a star */
export function inboxMarked(inbox?: SessionInbox, now = Date.now()) {
  return Boolean(inbox?.starred || snoozeMarked(inbox, now))
}

/** snoozed, or a snooze that came due */
export function snoozeMarked(inbox?: SessionInbox, now = Date.now()) {
  return Boolean(inbox?.due || (inbox?.snooze_until ?? 0) > now)
}

/** the row as the host will report it after `op` */
export function patchInbox(
  row: SessionCard,
  op: InboxOp,
  until = 0,
  now = Date.now(),
): SessionCard {
  const inbox: SessionInbox = { in: false, ...row.inbox }
  switch (op) {
    case 'read':
      return {
        ...row,
        // a read finished turn reads as idle (session_inbox.go readDoneAsIdle)
        status: row.status === 'done' ? 'idle' : row.status,
        turn_failed: row.status === 'done' ? false : row.turn_failed,
        inbox: { ...inbox, unread: false },
      }
    case 'archive':
      return {
        ...row,
        inbox: {
          in: false,
          event_at: inbox.event_at,
          handled_at: now,
          sunk: inbox.sunk,
        },
      }
    case 'snooze':
      return until > now
        ? {
            ...row,
            inbox: {
              in: false,
              snooze_until: until,
              event_at: inbox.event_at,
              handled_at: now,
              sunk: inbox.sunk,
            },
          }
        : { ...row, inbox: { ...inbox, snooze_until: undefined } }
    case 'star':
      return { ...row, inbox: { ...inbox, in: true, starred: true } }
    case 'unstar':
      return { ...row, inbox: { ...inbox, starred: false } }
    case 'sink':
    case 'unsink':
      return { ...row, inbox: { ...inbox, sunk: op === 'sink' } }
    case 'keep':
      return row
  }
}

export async function writeInbox(
  client: QueryClient,
  ids: Array<string>,
  op: InboxOp,
  until = 0,
  recycle = false,
): Promise<InboxReply | undefined> {
  if (!ids.length) return
  const key = ['remote', 'sessions']
  await client.cancelQueries({ queryKey: key })
  const wanted = new Set(ids)
  client.setQueryData<SessionsReply>(key, (data) =>
    data
      ? {
          ...data,
          sessions: data.sessions.map((row) =>
            wanted.has(row.id) ? patchInbox(row, op, until) : row,
          ),
        }
      : data,
  )
  try {
    const reply = (await hostWrite('session.inbox', {
      ids,
      op,
      ...(until ? { until } : {}),
      ...(recycle ? { recycle } : {}),
    })) as InboxReply
    trace('session-inbox', {
      op,
      n: ids.length,
      recycle: reply.recycle?.pending ? 'pending' : reply.recycle?.reason,
    })
    return reply
  } catch (error) {
    trace('session-inbox', { op, n: ids.length, error: String(error) })
    throw error
  } finally {
    void client.invalidateQueries({ queryKey: key })
  }
}

/** on screen this long before a session counts as read */
const READ_AFTER_MS = 1_500

/**
 * A session shown in the foreground for READ_AFTER_MS is read: its 收件箱
 * row stops being bold. It stays in the inbox until handled.
 */
export function useInboxRead(id: string, writable: boolean) {
  const client = useQueryClient()
  const unread = useSessions().data?.sessions.find((row) => row.id === id)
    ?.inbox?.unread
  useEffect(() => {
    if (!unread || !writable) return
    let timer: ReturnType<typeof setTimeout> | undefined
    const arm = () => {
      clearTimeout(timer)
      if (document.visibilityState !== 'visible') return
      timer = setTimeout(() => {
        if (document.visibilityState !== 'visible') return
        writeInbox(client, [id], 'read').catch(() => undefined)
      }, READ_AFTER_MS)
    }
    arm()
    document.addEventListener('visibilitychange', arm)
    return () => {
      clearTimeout(timer)
      document.removeEventListener('visibilitychange', arm)
    }
  }, [id, unread, writable, client])
}
