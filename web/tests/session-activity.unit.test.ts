import { describe, expect, it } from 'vitest'

import type { SessionCard } from '#/features/session-card'
import { chatPreview } from '#/features/session-chats'

// The 进行中 row's second line (docs/remote-sessions.md): a running agent's
// newest step from the host's `activity`, over its prompt.
const labels = {
  waiting: 'Waiting on you',
  needsConfirm: 'Needs a decision',
  done: 'Done',
  failed: 'Failed',
  working: 'Working',
  empty: 'No human message yet',
}
const run = {
  status: 'running',
  last_prompt: 'fix the list',
  ts: 0,
} as SessionCard

describe('running row preview', () => {
  it("shows the agent's newest step over its prompt", () => {
    expect(
      chatPreview(
        {
          ...run,
          activity: { role: 'tool', tool: 'Bash', text: 'Bash pnpm test' },
        },
        labels,
      ),
    ).toBe('Bash pnpm test')
  })

  it('keeps the prompt until the turn has a step', () => {
    expect(chatPreview(run, labels)).toBe('fix the list')
  })

  it('shows a finished row its reply, not a stale step', () => {
    expect(
      chatPreview(
        {
          ...run,
          status: 'done',
          last_reply: 'Shipped.',
          activity: { role: 'assistant', text: 'working…' },
        },
        labels,
      ),
    ).toBe('Shipped.')
  })
})
