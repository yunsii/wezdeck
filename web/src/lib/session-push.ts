// A session a page reads changed on the host (native session_watch.go): the
// relay sends {t:"session.changed", data:{id}} over its client link and the
// local entry {"t":"session"} over /events. Both become one window event
// whose detail is the session id ('' = any session: its status may have
// changed). Only the id arrives — the page reads the change with its usual
// `since` read, and keeps its poll as the fallback.
import { LOCAL_NUDGE_EVENT } from './runtime-client'

export const SESSION_CHANGED_EVENT = 'wezdeck:session-changed'

export function dispatchSessionChanged(id: string) {
  window.dispatchEvent(new CustomEvent(SESSION_CHANGED_EVENT, { detail: id }))
}

/** call `fn(id)` on each change pushed while subscribed; returns the cleanup */
export function onSessionChanged(fn: (id: string) => void) {
  const pushed = (event: Event) => fn(String((event as CustomEvent).detail))
  const nudged = (event: Event) => {
    if ((event as CustomEvent<string>).detail === 'session') fn('')
  }
  window.addEventListener(SESSION_CHANGED_EVENT, pushed)
  window.addEventListener(LOCAL_NUDGE_EVENT, nudged)
  return () => {
    window.removeEventListener(SESSION_CHANGED_EVENT, pushed)
    window.removeEventListener(LOCAL_NUDGE_EVENT, nudged)
  }
}
