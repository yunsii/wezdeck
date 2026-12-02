// Phone list mark: the session last opened keeps the desk's selected bar, so
// the way back is one tap (the desk's split simply reopens it). Set by
// session-recent.ts; '' on the wide split.
import { useSyncExternalStore } from 'react'

let recent = ''
const listeners = new Set<() => void>()
const subscribe = (listener: () => void) => {
  listeners.add(listener)
  return () => listeners.delete(listener)
}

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
