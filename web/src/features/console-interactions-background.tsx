// 交互调试 › 后台任务: the turn line with background tasks, done and mid-turn.
import { useState } from 'react'

import { ChatThread } from './chat-thread'
import { SessionFrame, THREAD } from './console-interactions-demos'
import { BACKGROUND } from './console-interactions-samples'

/**
 * A turn that ended with background tasks still running, in a session-shaped
 * scroller: opening 后台仍在运行 › (an overlay) must keep the thread pinned
 * — it used to count as opening a call and showed 回到最新.
 */
export function BackgroundDoneDemo() {
  return (
    <SessionFrame
      testId="background-done-demo"
      count={THREAD.length}
      thread={
        <ChatThread
          messages={THREAD}
          start={0}
          busy={false}
          status="running"
          background={BACKGROUND}
        />
      }
      footer={
        <p className="px-1 text-meta text-brand-label">
          （输入框位置 / composer）
        </p>
      }
    />
  )
}

/** the same tasks mid-turn: the working line keeps their count */
export function BackgroundWorkingDemo() {
  const [since] = useState(() => Date.now() - 249_000)
  return (
    <div data-testid="background-working-demo" className="px-2.5">
      <ChatThread
        messages={THREAD.slice(0, 1)}
        start={0}
        busy
        status="running"
        activity={{ since, tokens: 12_300, rate: 28.5, rateEstimated: true }}
        background={BACKGROUND}
      />
    </div>
  )
}
