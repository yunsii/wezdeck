import { useSyncExternalStore } from 'react'

const noopSubscribe = () => () => undefined

/**
 * false on the server and in the hydrating render, true after. Anything the
 * first render reads from browser state (localStorage, sessionStorage,
 * location, the bootstrap script's data-*) must wait for it, or the server
 * HTML and the first client render disagree and hydration fails (React #418).
 */
export function useHydrated() {
  return useSyncExternalStore(
    noopSubscribe,
    () => true,
    () => false,
  )
}
