import { describe, expect, it } from 'vitest'

import type { Message } from '#/features/chat-thread'
import { currentTools, latestSteps } from '#/features/chat-tools'
import { currentStep } from '#/features/session-steps'

const tool = (name: string): Message => ({
  role: 'tool',
  tool: name,
  text: name,
})

describe('task list', () => {
  it('stands on the step in progress, else the first one to do', () => {
    const at = (...status: Array<string>) =>
      currentStep(status.map((s) => ({ title: s, status: s })))
    expect(at('done', 'pending', 'in_progress')).toBe(2)
    expect(at('done', 'failed', 'pending')).toBe(2)
    expect(at('done', 'skipped')).toBe(-1)
  })

  it('keeps only the newest update in the thread', () => {
    const [a, read, b] = ['update_steps', 'read_file', 'update_steps'].map(tool)
    const latest = latestSteps([a, read, b])
    expect(latest).toBe(b)
    expect(currentTools([a, read], latest)).toEqual([read])
    expect(currentTools([a], latest)).toEqual([])
    const last = [read, b]
    expect(currentTools(last, latest)).toBe(last)
  })
})
