import { useSyncExternalStore } from 'react'

type LoadingDebug = {
  get: (key: string) => boolean
  set: (key: string, value?: boolean) => void
  clear: () => void
  snapshot: () => Record<string, boolean>
}

/** In DevTools use `window.wezdeckDebug.loading.set('sessions')` to force it. */

declare global {
  interface Window {
    wezdeckDebug?: { loading: LoadingDebug }
  }
}

const values = new Map<string, boolean>()
const listeners = new Set<() => void>()
let version = 0
const notify = () => {
  version += 1
  for (const listener of listeners) listener()
}

const loading: LoadingDebug = {
  get: (key) =>
    values.get(key) === true ||
    values.get('all') === true ||
    values.get('*') === true,
  set: (key, value = true) => {
    if (value) values.set(key, true)
    else values.delete(key)
    notify()
  },
  clear: () => {
    values.clear()
    notify()
  },
  snapshot: () => Object.fromEntries(values),
}

export function useLoadingDebug(key: string) {
  return useSyncExternalStore(
    (listener) => {
      listeners.add(listener)
      return () => listeners.delete(listener)
    },
    () => `${version}:${loading.get(key)}`,
    () => '0:false',
  ).endsWith('true')
}

if (typeof window !== 'undefined') window.wezdeckDebug ??= { loading }
