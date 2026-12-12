import type { Detail } from './session-detail-types'

// Dormant sessions (cold restore or auto dormancy) resume only when a
// message is sent; opening one shows its history and is not activity.
// a dormant session takes messages: the host resumes its agent first and
// delivers once it is ready (resumeDormantForSend)
export const acceptsDormantInput = (data?: Detail) =>
  data?.read_only !== true ||
  (data.dormant === true && data.can_recover === true)
export const canSendTo = (
  data: Detail | undefined,
  deviceState: string,
  blocked: unknown,
) => acceptsDormantInput(data) && deviceState === 'approved' && !blocked
