import type { Detail } from './session-detail-types'

// Resumable sessions (dormant after cold restore or auto dormancy, or
// left by an agent that exited) resume only when a message is sent; there
// is no 恢复 button, and opening one shows its history and is not activity.
// It takes messages: the host resumes its agent first and delivers once it
// is ready (resumeDormantForSend).
export const acceptsDormantInput = (data?: Detail) =>
  data?.read_only !== true || data.can_recover === true
export const canSendTo = (
  data: Detail | undefined,
  deviceState: string,
  blocked: unknown,
) => acceptsDormantInput(data) && deviceState === 'approved' && !blocked
