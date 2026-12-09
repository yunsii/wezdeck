// What the session page does for as long as it is shown, besides drawing
// the conversation (console-sessions.tsx SessionDetail).
import { useScreenWakeLock } from '#/lib/wake-lock'
import { useInboxRead } from './session-inbox'

/**
 * Keep the screen awake while following an agent and mark its 收件箱 row
 * read. Foreground refetch lives with the transient notice.
 */
export function useWhileShown(id: string, writable: boolean) {
  useScreenWakeLock(true)
  useInboxRead(id, writable)
}
