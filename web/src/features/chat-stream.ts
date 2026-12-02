// A new agent reply inking itself in, the next messages waiting their turn
// (chat-thread.tsx reveals them one at a time). The reply is rendered whole,
// once, and its characters show pale and darken in reading order — top to
// bottom, each line left to right — within ~1.5 s however long it is
// (chat-markdown.tsx `sweepInk`, chat.css `sd-ink`), so the eye reads at its
// own pace instead of waiting for the animation (2026-12-03, the Google AI
// search feel; the user picked pale-to-dark over a plain fade).
//
// It replaced phrase batches at reading pace (~60 chars a second: a
// 2000-char reply took 33 s), whose fades never showed: Streamdown marks
// every character of the previous text as shown (duration 0) when the text
// grows, so a batch every 120 ms cut each 650 ms fade short — at most ~11
// characters were ever mid-fade and the batches just popped in. Hence: never
// feed the text piecemeal while it animates.
import { useEffect, useRef, useState } from 'react'

/** the front has reached the last character within this */
export const SWEEP_MS = 1_500
/** with messages waiting behind it */
export const RUSH_SWEEP_MS = 500
/** one character's pale-to-dark */
export const SWEEP_FADE_MS = 480

const reducedMotion = () =>
  typeof matchMedia !== 'undefined' &&
  matchMedia('(prefers-reduced-motion: reduce)').matches

/**
 * `streaming` from the first frame while a just-arrived reply inks in,
 * then `onDone` (the thread moves on to the next message).
 */
export function useStream(
  text: string,
  active: boolean,
  onDone?: () => void,
  rush = false,
) {
  const [settling, setSettling] = useState(active)
  const done = useRef(onDone)
  done.current = onDone
  useEffect(() => {
    if (!active || reducedMotion() || document.hidden) {
      setSettling(false)
      done.current?.()
      return
    }
    setSettling(true)
    const tail = setTimeout(
      () => {
        setSettling(false)
        done.current?.()
      },
      (rush ? RUSH_SWEEP_MS : SWEEP_MS) + SWEEP_FADE_MS,
    )
    return () => clearTimeout(tail)
  }, [text, active, rush])
  return { text, streaming: active && settling }
}
