// What the session page does for as long as it is shown, besides drawing
// the conversation (console-sessions.tsx SessionDetail).
import { useInboxRead } from './session-inbox'

/**
 * Mark the session's 收件箱 row read. The screen wake lock is held by the
 * whole sessions page (session-split.tsx). Foreground refetch lives with
 * the transient notice.
 */
export function useWhileShown(id: string, writable: boolean) {
  useInboxRead(id, writable)
}
