// Phone list marks (no session is open beside the list there):
//   · cycle  — the 运行中 chip walks the list in place; the stop gets
//              `.row-cycled` and the next tap continues below it
//   · recent — the session last opened keeps the desk's selected bar, so the
//              way back is one tap (the desk's split simply reopens it)
import { useSyncExternalStore } from 'react'

let cycled = ''
let recent = ''
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

export function setCycledSession(id: string) {
  if (id === cycled) return
  cycled = id
  for (const listener of listeners) listener()
}

export const cycledSession = () => cycled

/** the phone list's last-opened row ('' on the wide split, which opens it) */
export function setRecentSession(id: string) {
  if (id === recent) return
  recent = id
  for (const listener of listeners) listener()
}

export function useRecentSession() {
  return useSyncExternalStore(
    subscribe,
    () => recent,
    () => '',
  )
}

export function useCycledSession() {
  return useSyncExternalStore(
    subscribe,
    () => cycled,
    () => '',
  )
}

const listRows = () =>
  Array.from(
    document.querySelectorAll<HTMLElement>(
      '[data-testid="session-chats"] [data-session], [data-testid="session-chats"] [data-chat][aria-expanded="false"]',
    ),
  )

/**
 * Where a fresh cycle starts: the first row at least half below the sticky
 * list head. A folded group answers with its first session id.
 */
export function firstVisibleRow(
  chatFirst: (chat: string) => string | undefined,
): string {
  const head =
    document
      .querySelector<HTMLElement>('.session-list-head')
      ?.getBoundingClientRect().bottom ?? 0
  for (const el of listRows()) {
    const rect = el.getBoundingClientRect()
    if (!rect.height || rect.top + rect.height / 2 < head) continue
    if (el.dataset.session) return el.dataset.session
    const first = el.dataset.chat ? chatFirst(el.dataset.chat) : undefined
    if (first) return first
  }
  return ''
}

/** scroll the row to the list's middle; false when it is not on the page */
export function revealCycled(id: string) {
  const row = document.querySelector<HTMLElement>(
    `[data-testid="session-chats"] [data-session="${CSS.escape(id)}"]`,
  )
  if (!row) return false
  row.scrollIntoView({
    block: 'center',
    behavior: window.matchMedia('(prefers-reduced-motion: reduce)').matches
      ? 'auto'
      : 'smooth',
  })
  return true
}
