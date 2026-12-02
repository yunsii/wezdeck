// A new agent reply writing itself in, and the next messages wait their
// turn (chat-thread.tsx reveals them one at a time). Two ways:
// - 'phrases': phrase-sized batches at reading pace (~60 chars a second);
// - 'sweep': the whole reply at once, its characters fading in reading
//   order — top to bottom, each line left to right — within ~1.5 s however
//   long it is (chat-markdown.tsx `sweepFade`), so the eye reads at its own
//   pace instead of waiting for the animation (2026-12-03, the Google AI
//   search feel; on trial in 交互调试 before it replaces phrases). The text
//   is rendered once: Streamdown restarts every pending fade as shown when
//   the text changes, so feeding it block by block every ~0.1 s cut each
//   fade short and the blocks just popped in.
import { useEffect, useRef, useState } from 'react'

const reducedMotion = () =>
  typeof matchMedia !== 'undefined' &&
  matchMedia('(prefers-reduced-motion: reduce)').matches

/** a new batch every 120 ms: calm, phrase-sized steps rather than a ticker */
const TICK_MS = 120
/** let the last batch finish fading in (reveal duration in chat-markdown.tsx) */
const SETTLE_MS = 700
/**
 * Reading pace, not a fixed duration: ~60 chars a second, however long the
 * reply (it used to fit any reply into 3 s, so a long one flashed past); the
 * next messages wait their turn. With two or more queued behind it the pace
 * triples to catch up — and with more than two replies waiting the thread
 * shows all but the newest at once (chat-catchup.ts).
 */
const READ_CPS = 60
const RUSH_CPS = 180
const BREAK = /[\s，。！？；：、,.!?;:）)\]】」』]/

/**
 * Where the next batch ends: at least `step` chars on, then on to the next
 * phrase break (punctuation or space) if one is near, else the end of the
 * word; a batch reads as a phrase appearing, not letters ticking in.
 */
function batchEnd(text: string, from: number, step: number) {
  let end = Math.min(text.length, from + step)
  const reach = Math.min(text.length, end + step)
  for (let at = end; at < reach; at++)
    if (BREAK.test(text[at] ?? '')) return at + 1
  while (end < text.length && /[\w\-./:@#%&+=~]/.test(text[end] ?? '')) end++
  return end
}

export type RevealMode = 'phrases' | 'sweep'

/** the whole reply has started fading in within this */
export const SWEEP_MS = 1_500
/** with messages waiting behind it */
export const RUSH_SWEEP_MS = 500
/** one character's fade */
export const SWEEP_FADE_MS = 480

/**
 * Stream a just-arrived reply in the way Gemini's feels: a phrase-sized
 * batch every 120 ms at reading pace (READ_CPS; at least 0.6 s), each
 * batch fading in softly (chat-markdown.tsx) while
 * the thread glides down after it (chat-scroll.ts). Text that grows
 * mid-stream continues from where it is, never from the start.
 */
export function useStream(
  text: string,
  active: boolean,
  onDone?: () => void,
  rush = false,
  mode: RevealMode = 'phrases',
) {
  const sweep = mode === 'sweep'
  const [shown, setShown] = useState(active && !sweep ? 0 : text.length)
  // the last words are still blurring in when the text is complete; a
  // sweep is all fading from its first frame
  const [settling, setSettling] = useState(active && sweep)
  const at = useRef(shown)
  const done = useRef(onDone)
  done.current = onDone
  useEffect(() => {
    if (!active || reducedMotion() || document.hidden) {
      at.current = text.length
      setShown(text.length)
      done.current?.()
      return
    }
    let tail: ReturnType<typeof setTimeout> | undefined
    const settle = (ms: number) => {
      setSettling(true)
      tail = setTimeout(() => {
        setSettling(false)
        done.current?.()
      }, ms)
    }
    if (sweep) {
      at.current = text.length
      setShown(text.length)
      settle((rush ? RUSH_SWEEP_MS : SWEEP_MS) + SWEEP_FADE_MS)
      return () => clearTimeout(tail)
    }
    const cps = rush ? RUSH_CPS : READ_CPS
    // short replies still take ~0.6 s, so they don't pop
    const total = Math.max(600, (text.length / cps) * 1000)
    const step = Math.max(2, Math.ceil(text.length / (total / TICK_MS)))
    const timer = setInterval(() => {
      at.current = batchEnd(text, at.current, step)
      setShown(at.current)
      if (at.current >= text.length) {
        clearInterval(timer)
        settle(SETTLE_MS)
      }
    }, TICK_MS)
    return () => {
      clearInterval(timer)
      clearTimeout(tail)
    }
  }, [text, active, rush, sweep])
  return {
    text: text.slice(0, shown),
    streaming: active && (shown < text.length || settling),
  }
}
