import { describe, expect, it } from 'vitest'

import { chatPreview, chatTone } from '#/features/session-chats'
import type { SessionCard } from '#/features/session-card'

describe('failed session tone', () => {
  const card = {
    status: 'done',
    turn_failed: true,
    last_prompt: 'check the service',
    last_reply: 'API Error: unavailable',
  } as SessionCard

  it('marks only a completed failed turn red', () => {
    expect(chatTone(card)).toBe('error')
    expect(chatTone({ ...card, status: 'idle' })).toBe('idle')
  })

  it('names the failure in the preview', () => {
    expect(
      chatPreview(card, {
        waiting: 'Waiting',
        needsConfirm: 'Confirm',
        failed: 'Failed',
        working: 'Working',
        empty: 'Empty',
      }),
    ).toBe('Failed · API Error: unavailable')
  })
})
