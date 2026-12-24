// 拖动排序: a row of the 会话 list you drag (mouse; touch: hold, then move;
// Alt+↑ / Alt+↓ on a focused row) sorts where you dropped it, on every
// device — the host keeps it on the session's inbox record
// (session_inbox.go `place`). It holds only while the row's own sort time
// stays the one it was dropped with (sort_base): a new event, a turn you
// start, 处理完 or 稍后 put the row back in time order with no write. A row
// with a running turn neither moves nor keeps a place; within its part of
// the list only (拖进已处理 would be 处理完, which is its own action).
import { useQueryClient } from '@tanstack/react-query'
import type { QueryClient } from '@tanstack/react-query'
import { useEffect, useRef, useState } from 'react'
import type { DragEvent, KeyboardEvent, PointerEvent, TouchEvent } from 'react'

import { trace } from '#/lib/client-trace'
import { hostWrite } from '#/lib/runtime-client'
import type { SessionsReply } from './session-delete-state'
import type { ViewChat } from './session-view-groups'
import { isRunningItem } from './session-views'

type Input = 'mouse' | 'touch' | 'key' | 'menu'
type Ranked = { key: string; sortAt: number }

/**
 * The time to sort `key` at so it lands at `index` of the list without it
 * (0 = top), or undefined when that is where it already is.
 */
export function placeBetween(
  order: Array<Ranked>,
  key: string,
  index: number,
): number | undefined {
  const from = order.findIndex((row) => row.key === key)
  if (from < 0) return undefined
  const rest = order.filter((row) => row.key !== key)
  const to = Math.max(0, Math.min(rest.length, index))
  if (to === from) return undefined
  const above = rest.at(to - 1)
  const below = rest.at(to)
  if (to > 0 && above && to < rest.length && below)
    return (above.sortAt + below.sortAt) / 2
  if (to < rest.length && below) return below.sortAt + 1
  if (to > 0 && above) return above.sortAt - 1
  return undefined
}

/** a row that can be dragged: not running, with a time to hold it against */
export const movable = (chat: ViewChat) =>
  Boolean(chat.at) && !chat.sessions.some(isRunningItem)

/** write (or with `at` null, clear) a row's placement; lands in the list
 *  cache at once, and a failed write re-reads the list */
export async function writePlacement(
  client: QueryClient,
  chat: ViewChat,
  at: number | null,
  note: { input: Input; from?: number; to?: number },
) {
  const ids = chat.sessions.map((row) => row.id)
  const base = chat.at ?? 0
  if (!ids.length || (at !== null && !base)) return
  const key = ['remote', 'sessions']
  await client.cancelQueries({ queryKey: key })
  const wanted = new Set(ids)
  client.setQueryData<SessionsReply>(key, (data) =>
    data
      ? {
          ...data,
          sessions: data.sessions.map((row) =>
            wanted.has(row.id)
              ? {
                  ...row,
                  inbox: {
                    in: false,
                    ...row.inbox,
                    sort_at: at ?? undefined,
                    sort_base: at === null ? undefined : base,
                  },
                }
              : row,
          ),
        }
      : data,
  )
  const op = at === null ? 'unplace' : 'place'
  try {
    await hostWrite('session.inbox', {
      ids,
      op,
      ...(at === null ? {} : { at, base }),
    })
    trace('session-list-place', { op, n: ids.length, ...note })
  } catch (error) {
    trace('session-list-place', {
      op,
      n: ids.length,
      ...note,
      error: String(error),
    })
  } finally {
    void client.invalidateQueries({ queryKey: key })
  }
}

/** hold this long before a touch drags (the row menu opens at 500 ms) */
const HOLD_MS = 450
const MOUSE_SLOP = 6
const TOUCH_SLOP = 8
const EDGE = 56

type Drag = { key: string; index: number; line: number }
type Press = {
  key: string
  y: number
  input: 'mouse' | 'touch'
  at: number
  started: boolean
  lastY: number
}

const keyOf = (target: EventTarget | null) =>
  target instanceof Element
    ? (target.closest<HTMLElement>('[data-chat]')?.dataset.chat ?? undefined)
    : undefined

function scrollerOf(el: HTMLElement): HTMLElement {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      node.scrollHeight > node.clientHeight
    )
      return node
  }
  return (document.scrollingElement ?? document.body) as HTMLElement
}

/**
 * Drag, touch-hold and Alt+↑ / Alt+↓ for one part of the list. Spread
 * `listProps` on its <ul>; `drag` is the row being dragged and where the
 * drop line sits (px from the list's top).
 */
export function useRowPlacement(
  chats: Array<ViewChat>,
  enabled: boolean,
  closeMenu: () => void,
) {
  const client = useQueryClient()
  const listRef = useRef<HTMLUListElement>(null)
  const [drag, setDrag] = useState<Drag | null>(null)
  const latest = useRef({ chats, closeMenu })
  latest.current = { chats, closeMenu }
  const press = useRef<Press | null>(null)
  const stop = useRef<(() => void) | null>(null)
  useEffect(() => () => stop.current?.(), [])

  const find = (key: string) =>
    latest.current.chats.find((chat) => chat.key === key)

  const commit = (key: string, index: number, input: Input) => {
    const list = latest.current.chats
    const chat = find(key)
    if (!chat || !movable(chat)) return
    const order = list.map((row) => ({
      key: row.key,
      sortAt: row.sortAt ?? row.at ?? 0,
    }))
    const at = placeBetween(order, key, index)
    const from = order.findIndex((row) => row.key === key)
    if (at === undefined) {
      trace('session-list-place', { op: 'noop', input, from })
      return
    }
    void writePlacement(client, chat, at, { input, from, to: index })
  }

  const targetOf = (key: string, y: number): Drag | null => {
    const ul = listRef.current
    if (!ul) return null
    const others = [
      ...ul.querySelectorAll<HTMLElement>(
        ':scope > li[data-chat-row]:not([data-leaving])',
      ),
    ].filter((li) => li.dataset.chatRow !== key)
    let index = others.findIndex((li) => {
      const r = li.getBoundingClientRect()
      return y < r.top + r.height / 2
    })
    if (index < 0) index = others.length
    const top = ul.getBoundingClientRect().top
    const edge =
      index < others.length
        ? others[index].getBoundingClientRect().top
        : (others.at(-1)?.getBoundingClientRect().bottom ?? top)
    return { key, index, line: edge - top }
  }

  const begin = (key: string, y: number, input: 'mouse' | 'touch') => {
    stop.current?.()
    const ul = listRef.current
    if (!ul) return
    const scroller = scrollerOf(ul)
    press.current = { key, y, input, at: Date.now(), started: false, lastY: y }
    let frame = 0
    const update = () => {
      const p = press.current
      if (!p?.started) return
      const next = targetOf(p.key, p.lastY)
      setDrag((prev) =>
        prev && next && prev.index === next.index && prev.line === next.line
          ? prev
          : next,
      )
    }
    // near the scroller's top or bottom edge the list scrolls under the row
    const autoScroll = () => {
      frame = requestAnimationFrame(autoScroll)
      const p = press.current
      if (!p?.started) return
      const r =
        scroller === document.scrollingElement
          ? { top: 0, bottom: window.innerHeight }
          : scroller.getBoundingClientRect()
      const dy =
        p.lastY < r.top + EDGE
          ? -Math.ceil((r.top + EDGE - p.lastY) / 4)
          : p.lastY > r.bottom - EDGE
            ? Math.ceil((p.lastY - (r.bottom - EDGE)) / 4)
            : 0
      if (!dy) return
      scroller.scrollTop += dy
      update()
    }
    const start = () => {
      const p = press.current
      if (!p || p.started) return
      p.started = true
      if (p.input === 'touch') latest.current.closeMenu()
      trace('session-list-place-drag', { input: p.input })
      update()
      frame = requestAnimationFrame(autoScroll)
    }
    const end = (drop: boolean) => {
      const p = press.current
      cleanup()
      if (!p?.started) return
      const target = targetOf(p.key, p.lastY)
      if (drop && target) commit(p.key, target.index, p.input)
      else trace('session-list-place', { op: 'cancel', input: p.input })
      if (p.input === 'mouse') {
        // the press ended on a link: it must not open the session too
        const swallow = (event: Event) => {
          event.preventDefault()
          event.stopPropagation()
        }
        window.addEventListener('click', swallow, { capture: true, once: true })
        setTimeout(() => window.removeEventListener('click', swallow, true), 0)
      }
    }
    const onPointerMove = (event: globalThis.PointerEvent) => {
      const p = press.current
      if (!p) return
      p.lastY = event.clientY
      if (!p.started && Math.abs(event.clientY - p.y) > MOUSE_SLOP) start()
      else update()
    }
    const onPointerUp = () => end(true)
    const onPointerCancel = () => end(false)
    const onTouchMove = (event: globalThis.TouchEvent) => {
      const p = press.current
      const touch = event.touches.item(0)
      if (!p || !touch) return
      p.lastY = touch.clientY
      if (!p.started) {
        if (Date.now() - p.at < HOLD_MS) {
          // moved before the hold: a scroll or a swipe, not a drag
          if (Math.abs(touch.clientY - p.y) > TOUCH_SLOP) cleanup()
          return
        }
        // held: the list must not scroll under the finger
        event.preventDefault()
        if (Math.abs(touch.clientY - p.y) > TOUCH_SLOP) start()
        return
      }
      event.preventDefault()
      update()
    }
    const onTouchEnd = () => end(true)
    const onTouchCancel = () => end(false)
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key !== 'Escape' || !press.current?.started) return
      event.preventDefault()
      event.stopPropagation()
      end(false)
    }
    const cleanup = () => {
      cancelAnimationFrame(frame)
      press.current = null
      stop.current = null
      setDrag(null)
      window.removeEventListener('pointermove', onPointerMove)
      window.removeEventListener('pointerup', onPointerUp)
      window.removeEventListener('pointercancel', onPointerCancel)
      document.removeEventListener('touchmove', onTouchMove)
      document.removeEventListener('touchend', onTouchEnd)
      document.removeEventListener('touchcancel', onTouchCancel)
      window.removeEventListener('keydown', onKey, true)
    }
    stop.current = cleanup
    if (input === 'mouse') {
      window.addEventListener('pointermove', onPointerMove)
      window.addEventListener('pointerup', onPointerUp)
      window.addEventListener('pointercancel', onPointerCancel)
    } else {
      document.addEventListener('touchmove', onTouchMove, { passive: false })
      document.addEventListener('touchend', onTouchEnd)
      document.addEventListener('touchcancel', onTouchCancel)
    }
    window.addEventListener('keydown', onKey, true)
  }

  const pressable = (target: EventTarget | null) => {
    if (!enabled || latest.current.chats.length < 2) return undefined
    const key = keyOf(target)
    const chat = key ? find(key) : undefined
    return chat && movable(chat) ? chat.key : undefined
  }

  const listProps = {
    ref: listRef,
    onPointerDown: (event: PointerEvent<HTMLUListElement>) => {
      if (
        event.pointerType === 'touch' ||
        event.button !== 0 ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey
      )
        return
      const key = pressable(event.target)
      if (key) begin(key, event.clientY, 'mouse')
    },
    onTouchStart: (event: TouchEvent<HTMLUListElement>) => {
      if (event.touches.length !== 1) {
        stop.current?.()
        return
      }
      const key = pressable(event.target)
      if (key) begin(key, event.touches[0].clientY, 'touch')
    },
    // a link drags itself natively, which would swallow the pointer moves
    onDragStart: (event: DragEvent<HTMLUListElement>) => {
      if (pressable(event.target)) event.preventDefault()
    },
    onKeyDown: (event: KeyboardEvent<HTMLUListElement>) => {
      if (
        !event.altKey ||
        event.ctrlKey ||
        event.metaKey ||
        event.shiftKey ||
        (event.key !== 'ArrowUp' && event.key !== 'ArrowDown')
      )
        return
      const key = pressable(event.target)
      if (!key) return
      event.preventDefault()
      const from = latest.current.chats.findIndex((chat) => chat.key === key)
      commit(key, from + (event.key === 'ArrowUp' ? -1 : 1), 'key')
    },
  }
  return { listProps, drag }
}
