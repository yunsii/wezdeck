// A new agent reply writing itself in, and the next messages wait their
// turn (chat-thread.tsx reveals them one at a time). Two ways:
// - 'phrases': phrase-sized batches at reading pace (~60 chars a second);
// - 'blocks': block by block — a paragraph, a list item, a code block —
//   each wiping in top to bottom, left to right (chat.css `block-wipe`), the
//   whole reply laid out within ~1.5 s however long it is, so the eye reads
//   at its own pace instead of waiting for the animation (2026-12-03, the
//   Google AI search feel; on trial in 交互调试 before it replaces phrases).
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

export type RevealMode = 'phrases' | 'blocks'

/** the whole reply is laid out within this, however many blocks */
const BLOCKS_CAP_MS = 1_500
/** gap between two blocks: calm for a few, quick for many */
const BLOCK_MIN_MS = 90
const BLOCK_MAX_MS = 320
const RUSH_BLOCK_MS = 60
/** one block's wipe (chat.css `block-wipe`) */
export const WIPE_MS = 420

const FENCE = /^\s*(```|~~~)/
/** a line that starts a block of its own (list item, heading, quote, fence, rule, table) */
const BLOCK_START =
  /^\s*([-*+]\s|\d+[.)]\s|#{1,6}\s|>|```|~~~|([-*_]\s*){3,}$|\|)/

/**
 * Where each block of a Markdown reply ends (exclusive offsets, ascending;
 * the last is always text.length): after a paragraph, a list item, a
 * heading, a whole code fence. Cut there, the shown text never holds half
 * a paragraph or an open fence.
 */
export function blockEnds(text: string): Array<number> {
  const lines = text.split('\n')
  const ends: Array<number> = []
  let offset = 0
  let fenced = false
  lines.forEach((line, i) => {
    const end = offset + line.length
    offset = end + 1
    const fence = FENCE.test(line)
    if (fence) fenced = !fenced
    if (fenced || !line.trim()) return
    let next = i + 1
    while (next < lines.length && !lines[next]?.trim()) next++
    if (next >= lines.length) return
    const tableRow = /^\s*\|/.test(line) && /^\s*\|/.test(lines[next] ?? '')
    if (
      // a fence that closes here (an opening one returned above)
      fence ||
      next > i + 1 ||
      (!tableRow && BLOCK_START.test(lines[next] ?? ''))
    )
      ends.push(end)
  })
  if (ends.at(-1) !== text.length) ends.push(text.length)
  return ends
}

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
  const [shown, setShown] = useState(active ? 0 : text.length)
  // the last words are still blurring in when the text is complete
  const [settling, setSettling] = useState(false)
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
    const settle = () => {
      setSettling(true)
      tail = setTimeout(
        () => {
          setSettling(false)
          done.current?.()
        },
        mode === 'blocks' ? WIPE_MS : SETTLE_MS,
      )
    }
    if (mode === 'blocks') {
      const ends = blockEnds(text).filter((end) => end > at.current)
      if (!ends.length) {
        settle()
        return () => clearTimeout(tail)
      }
      const gap = rush
        ? RUSH_BLOCK_MS
        : Math.min(
            BLOCK_MAX_MS,
            Math.max(BLOCK_MIN_MS, BLOCKS_CAP_MS / ends.length),
          )
      let next = 0
      const step = () => {
        at.current = ends[next++] ?? text.length
        setShown(at.current)
        if (next < ends.length) return
        clearInterval(timer)
        settle()
      }
      // the first block goes in at once; the rest follow `gap` apart
      const timer = setInterval(step, gap)
      step()
      return () => {
        clearInterval(timer)
        clearTimeout(tail)
      }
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
        settle()
      }
    }, TICK_MS)
    return () => {
      clearInterval(timer)
      clearTimeout(tail)
    }
  }, [text, active, rush, mode])
  return {
    text: text.slice(0, shown),
    streaming: active && (shown < text.length || settling),
  }
}
