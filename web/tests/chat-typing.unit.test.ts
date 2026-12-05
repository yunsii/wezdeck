import { describe, expect, it, vi } from 'vitest'
import type { ChatTypingSummary } from '../src/lib/chat-typing-trace'

const summary = (at: number): ChatTypingSummary => ({
  at,
  path: '/zh/console/sessions/example',
  durationMs: 1_000,
  messages: 554,
  inputs: 3,
  viewportResizes: 1,
  composerResizes: 0,
  unpromptedScrolls: 1,
  maxScrollDeltaPx: 12,
  maxAnchorShiftPx: 12,
  unexpectedAnchorShiftPx: 12,
  frameGaps: 0,
  maxFrameGapMs: 0,
  longtasks: 0,
  maxLongtaskMs: 0,
  threadLayoutShifts: 0,
  maxLayoutShift: 0,
  holdCorrections: 0,
  maxHoldDeltaPx: 0,
  maxHoldFrameGapMs: 0,
})

describe('chat typing diagnostics', () => {
  it('retains only eight bounded anomalies across a reload', async () => {
    const data = new Map<string, string>()
    vi.stubGlobal('localStorage', {
      getItem: (key: string) => data.get(key) ?? null,
      setItem: (key: string, value: string) => data.set(key, value),
    })
    try {
      const {
        finishChatTyping,
        chatTypingSnapshot,
        setChatTypingCurrent,
        recordChatHoldResult,
        recordChatTypingLongtask,
        recordChatTypingLayoutShift,
      } = await import('../src/lib/chat-typing-trace')
      const now = Date.now()
      for (let i = 0; i < 10; i++)
        finishChatTyping(summary(now - (10 - i) * 1_000))
      expect(() =>
        recordChatTypingLayoutShift(0.0071, () => {
          throw new Error('source inspection ran while idle')
        }),
      ).not.toThrow()
      const live = summary(Date.now())
      setChatTypingCurrent(live)
      recordChatHoldResult({ corrections: 2, maxDeltaPx: 9, maxFrameGapMs: 70 })
      recordChatTypingLongtask(103)
      recordChatTypingLayoutShift(0.0071, () => true)
      expect(chatTypingSnapshot().current?.messages).toBe(554)
      expect(chatTypingSnapshot().current).toMatchObject({
        holdCorrections: 2,
        maxHoldDeltaPx: 9,
        maxHoldFrameGapMs: 70,
        maxLongtaskMs: 103,
        maxLayoutShift: 0.0071,
      })
      expect(chatTypingSnapshot().recent).toHaveLength(8)
      finishChatTyping({
        ...summary(Date.now()),
        unpromptedScrolls: 0,
        unexpectedAnchorShiftPx: 0,
      })
      expect(chatTypingSnapshot().recent).toHaveLength(8)
      vi.resetModules()
      const afterReload = await import('../src/lib/chat-typing-trace')
      expect(afterReload.chatTypingSnapshot().recent).toHaveLength(8)
      expect(afterReload.chatTypingSnapshot().recent[0].at).toBeGreaterThan(
        afterReload.chatTypingSnapshot().recent[7].at,
      )
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('names the IME state of each detail event and caps them per run', async () => {
    vi.resetModules()
    const lib = await import('../src/lib/chat-typing-trace')
    expect(lib.takeChatTypingDetail()).toBeNull()
    lib.setChatTypingCurrent(summary(Date.now()))
    lib.startChatTypingDetail()
    lib.noteChatTypingInput('compose')
    expect(lib.takeChatTypingDetail()).toMatchObject({
      composing: true,
      sinceInputMs: null,
    })
    lib.noteChatTypingInput('end')
    lib.noteChatTypingInput('input')
    const after = lib.takeChatTypingDetail()
    expect(after).toMatchObject({ composing: false })
    expect(after?.sinceInputMs).toBeTypeOf('number')
    for (let i = 0; i < 18; i++)
      expect(lib.takeChatTypingDetail()).not.toBeNull()
    expect(lib.takeChatTypingDetail()).toBeNull()
    lib.startChatTypingDetail()
    expect(lib.takeChatTypingDetail()).not.toBeNull()
    lib.setChatTypingCurrent(null)
  })
})
