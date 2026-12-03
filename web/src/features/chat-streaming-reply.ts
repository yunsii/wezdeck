// Claude's reply while it streams (host claude_stream.go, `streaming` on a
// session read): drawn as the thread's next message until its transcript
// line lands in the same place.
import { useMemo } from 'react'
import type { Message } from './chat-thread'

/** the reply's completed lines so far, not in the transcript yet */
export type StreamingReply = { id: string; text: string; final?: boolean }

/** the thread as drawn: the transcript, then the reply streaming in */
export function withStreaming(
  messages: Array<Message>,
  streaming: StreamingReply | undefined,
): Array<Message> {
  if (!streaming?.text) return messages
  return [...messages, { role: 'assistant', text: streaming.text }]
}

/**
 * The streaming reply sits where its transcript line will land: the same
 * index, so the same bubble keeps writing itself in when the line arrives.
 * `held` is that index: the reveal waits on it for more lines.
 */
export function useDrawnThread(
  messages: Array<Message>,
  start: number,
  streaming: StreamingReply | undefined,
) {
  const shown = useMemo(
    () => withStreaming(messages, streaming),
    [messages, streaming],
  )
  return {
    shown,
    /** start + shown.length: the thread's end as drawn */
    end: start + shown.length,
    held: streaming ? start + messages.length : -1,
  }
}
