// Drag rows into order inside a repository (host chat_order.go: first seen in
// name order, later rows last). Repositories stay by name.
//   · 调整顺序 (row menu: right-click, long press, Shift+F10) puts one
//     repository in reorder mode: rows grow a ⠿ handle and stop opening;
//     完成 or Escape leaves it. Drag the handle (pointer or touch: a row swaps
//     once the pointer crosses its neighbour's middle, the list's layout
//     motion plays the move), or focus it and press ↑ / ↓.
//   · Alt+Shift+↑ / ↓ on a focused row moves it without the mode.
// A move is saved at once (`session.order {repo, keys}`), written into the
// sessions cache first and rolled back on failure (web-motion optimistic
// policy). Rows hidden by the tag filter keep their place: a move lands the
// row next to its visible neighbour in the repository's full order.
import { ContextMenu } from '@base-ui/react/context-menu'
import { useLingui } from '@lingui/react/macro'
import { useMutation, useQueryClient } from '@tanstack/react-query'
import { ArrowUpDown, GripVertical } from 'lucide-react'
import { useEffect, useRef, useSyncExternalStore } from 'react'
import type { KeyboardEvent, MouseEvent, PointerEvent } from 'react'
import { toast } from 'sonner'

import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'
import { hostWrite } from '#/lib/runtime-client'
import { cn } from '#/lib/utils'
import type { ChatRepoGroup, SessionChat } from './session-chats'
import type { SessionsReply } from './session-delete-state'
import { currentView, setSessionView } from './session-views'

const orderAction = 'session.order'
const sessionsKey = ['remote', 'sessions']

type Drag = { repo: string; keys: Array<string> }

let mode = '' // the repository in reorder mode
let drag: Drag | null = null // live order while a handle is held
const listeners = new Set<() => void>()
const emit = () => listeners.forEach((fn) => fn())
const subscribe = (fn: () => void) => {
  listeners.add(fn)
  return () => listeners.delete(fn)
}

export function setReorderRepo(repo: string) {
  if (repo === mode) return
  mode = repo
  trace('session-order', { action: repo ? 'mode-on' : 'mode-off' })
  emit()
}

export const useReorderRepo = () =>
  useSyncExternalStore(
    subscribe,
    () => mode,
    () => '',
  )

const useDrag = () =>
  useSyncExternalStore(
    subscribe,
    () => drag,
    () => null,
  )

/** the reply's chat_order with a held drag over it */
export function useChatOrder(
  saved: Record<string, Array<string>> | undefined,
): Record<string, Array<string>> {
  const live = useDrag()
  const base = saved ?? {}
  return live ? { ...base, [live.repo]: live.keys } : base
}

const draggable = (repo: ChatRepoGroup) =>
  repo.chats.filter((chat) => !chat.pinned)

/**
 * The repository's full order after moving `key` to `to` among the visible
 * rows: it lands right after its new visible predecessor (or before its new
 * visible successor), so rows the filter hides keep their place.
 */
export function moveInOrder(
  full: Array<string>,
  visible: Array<string>,
  key: string,
  to: number,
): Array<string> {
  const shown = visible.filter((k) => k !== key)
  const at = Math.max(0, Math.min(to, shown.length))
  const base = [...full]
  for (const k of visible) if (!base.includes(k)) base.push(k)
  const rest = base.filter((k) => k !== key)
  const before = at > 0 ? shown[at - 1] : undefined
  const index = before
    ? rest.indexOf(before) + 1
    : shown[0]
      ? rest.indexOf(shown[0])
      : rest.length
  rest.splice(index, 0, key)
  return rest
}

function useSaveOrder() {
  const { t } = useLingui()
  const client = useQueryClient()
  return useMutation({
    mutationKey: [orderAction],
    mutationFn: (request: { repo: string; keys: Array<string> }) =>
      hostWrite(orderAction, request),
    onMutate: async (request) => {
      await client.cancelQueries({ queryKey: sessionsKey })
      const before = client.getQueryData<SessionsReply>(sessionsKey)
      client.setQueryData<SessionsReply>(
        sessionsKey,
        (current) =>
          current && {
            ...current,
            chat_order: {
              ...current.chat_order,
              [request.repo]: request.keys,
            },
          },
      )
      // the held order hands over to the cache in the same render: no
      // frame of the old order between letting go and the write
      if (drag?.repo === request.repo) drag = null
      emit()
      return { before }
    },
    onSuccess: () =>
      trace('web-write', { action: orderAction, stage: 'host-accepted' }),
    onError: (_, __, context) => {
      if (context?.before) client.setQueryData(sessionsKey, context.before)
      trace('web-write', { action: orderAction, stage: 'failed' })
      toast.error(t`Could not save the order`)
    },
    onSettled: () => void client.invalidateQueries({ queryKey: sessionsKey }),
  })
}

function useMove(repo: ChatRepoGroup, saved: Array<string> | undefined) {
  const save = useSaveOrder()
  const visible = draggable(repo).map((chat) => chat.key)
  return {
    visible,
    full: saved ?? visible,
    commit(keys: Array<string>, via: string, key: string) {
      trace('session-order', {
        action: 'move',
        via,
        from: visible.indexOf(key),
        to: keys.filter((k) => visible.includes(k)).indexOf(key),
        count: visible.length,
      })
      save.mutate({ repo: repo.key, keys })
    },
  }
}

/** the ⠿ on a row in reorder mode: drag it, or focus it and press ↑ / ↓ */
export function ReorderHandle({
  repo,
  chat,
  saved,
  grouped,
}: {
  repo: ChatRepoGroup
  chat: SessionChat
  saved: Array<string> | undefined
  grouped: boolean
}) {
  const { t } = useLingui()
  const title = chat.title
  const move = useMove(repo, saved)
  const start = useRef<Array<string>>([])
  const onPointerDown = (event: PointerEvent<HTMLButtonElement>) => {
    if (event.button !== 0) return
    event.preventDefault()
    event.currentTarget.setPointerCapture(event.pointerId)
    start.current = move.full
    drag = { repo: repo.key, keys: move.full }
    emit()
  }
  const onPointerMove = (event: PointerEvent<HTMLButtonElement>) => {
    if (!drag || drag.repo !== repo.key) return
    const rows = Array.from(
      document.querySelectorAll<HTMLElement>(
        `section[data-repo-key="${CSS.escape(repo.key)}"] li[data-reorder]`,
      ),
    )
    const keys = rows.map((row) => row.dataset.reorder ?? '')
    const from = keys.indexOf(chat.key)
    if (from < 0) return
    // the row moves once the pointer crosses a neighbour's middle
    let to = from
    rows.forEach((row, index) => {
      const rect = row.getBoundingClientRect()
      const middle = rect.top + rect.height / 2
      if (index < from && event.clientY < middle) to = Math.min(to, index)
      if (index > from && event.clientY > middle) to = Math.max(to, index)
    })
    if (to === from) return
    drag = {
      repo: repo.key,
      keys: moveInOrder(drag.keys, keys, chat.key, to),
    }
    emit()
  }
  const onPointerUp = () => {
    const held = drag
    if (held && held.keys.join('\0') !== start.current.join('\0')) {
      // the save's optimistic write releases the hold (useSaveOrder)
      move.commit(held.keys, 'drag', chat.key)
      return
    }
    drag = null
    emit()
  }
  const onKeyDown = (event: KeyboardEvent<HTMLButtonElement>) => {
    const step =
      event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
    if (!step) return
    event.preventDefault()
    const from = move.visible.indexOf(chat.key)
    const to = from + step
    if (from < 0 || to < 0 || to >= move.visible.length) return
    move.commit(
      moveInOrder(move.full, move.visible, chat.key, to),
      'handle-key',
      chat.key,
    )
  }
  return (
    <Button
      variant="plain"
      size="none"
      type="button"
      data-testid="reorder-handle"
      aria-label={t`Move ${title} (↑ / ↓)`}
      title={t`Drag to reorder, or ↑ / ↓`}
      onPointerDown={onPointerDown}
      onPointerMove={onPointerMove}
      onPointerUp={onPointerUp}
      onPointerCancel={onPointerUp}
      onKeyDown={onKeyDown}
      className={cn(
        'absolute right-1 z-10 flex size-10 cursor-grab touch-none items-center justify-center rounded-control bg-brand-surface text-brand-muted outline-none focus-visible:ring-2 focus-visible:ring-brand-running active:cursor-grabbing',
        grouped ? 'top-0' : 'top-1/2 -translate-y-1/2',
      )}
    >
      <GripVertical size={18} aria-hidden />
    </Button>
  )
}

/** 调整顺序 in a row's menu */
export function ReorderMenuItem({
  repoKey,
  className,
}: {
  repoKey: string
  className: string
}) {
  const { t } = useLingui()
  return (
    <ContextMenu.Item
      className={className}
      data-testid="session-row-reorder"
      onClick={() => {
        // order is the 全部 map's (a view sorts by state): show it there
        if (currentView() !== 'all') setSessionView('all')
        setReorderRepo(repoKey)
      }}
    >
      <ArrowUpDown size={14} aria-hidden />
      {t`Reorder sessions`}
    </ContextMenu.Item>
  )
}

/** under the repository heading while it is in reorder mode */
export function ReorderBar() {
  const { t } = useLingui()
  return (
    <div
      data-testid="reorder-bar"
      className="flex items-center justify-between gap-2 px-3 py-1.5 text-caption text-brand-muted"
    >
      <span className="truncate">{t`Drag ⠿ or press ↑ / ↓ to reorder`}</span>
      <Button
        variant="plain"
        type="button"
        data-testid="reorder-done"
        onClick={() => setReorderRepo('')}
        className="h-8 shrink-0 rounded-control px-3 text-caption font-medium text-brand-running hover:bg-brand-soft"
      >
        {t`Done`}
      </Button>
    </div>
  )
}

/**
 * Alt+Shift+↑ / ↓ moves the focused row (no mode needed); Escape leaves
 * reorder mode. One listener for the list.
 */
export function useReorderKeys(
  painted: Array<ChatRepoGroup>,
  saved: Record<string, Array<string>> | undefined,
) {
  const save = useSaveOrder()
  const now = useRef({ painted, saved, save })
  now.current = { painted, saved, save }
  useEffect(() => {
    const onKey = (event: globalThis.KeyboardEvent) => {
      if (event.key === 'Escape' && mode) {
        setReorderRepo('')
        return
      }
      const step =
        event.key === 'ArrowUp' ? -1 : event.key === 'ArrowDown' ? 1 : 0
      if (!step || !event.altKey || !event.shiftKey) return
      const row = (event.target as HTMLElement | null)?.closest<HTMLElement>(
        'li[data-reorder]',
      )
      const key = row?.dataset.reorder
      const repoKey = row?.closest<HTMLElement>('section[data-repo-key]')
        ?.dataset.repoKey
      const repo = now.current.painted.find((r) => r.key === repoKey)
      if (!key || !repo) return
      event.preventDefault()
      const visible = draggable(repo).map((chat) => chat.key)
      const from = visible.indexOf(key)
      const to = from + step
      if (from < 0 || to < 0 || to >= visible.length) return
      const keys = moveInOrder(
        now.current.saved?.[repo.key] ?? visible,
        visible,
        key,
        to,
      )
      trace('session-order', {
        action: 'move',
        via: 'row-key',
        from,
        to,
        count: visible.length,
      })
      now.current.save.mutate({ repo: repo.key, keys })
      // keep focus on the row that moved
      requestAnimationFrame(() =>
        row.querySelector<HTMLElement>('[data-session], [data-chat]')?.focus(),
      )
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [])
  // leaving the list leaves the mode
  useEffect(() => () => setReorderRepo(''), [])
}

/** a repository's <ul> in reorder mode: a tap on a row does not open it */
export function reorderListProps(active: boolean) {
  if (!active) return {}
  return {
    'data-reordering': true,
    onClickCapture: (event: MouseEvent) => {
      if (
        !(event.target as HTMLElement).closest('[data-testid=reorder-handle]')
      ) {
        event.preventDefault()
        event.stopPropagation()
      }
    },
  }
}
