// A row that jumps within its section (new activity sorts it to the top)
// leaves its old place and arrives in the new one like a row changing
// section — veil and height, rowPresence — and the rows between close up
// and open as those heights move. Not a transform: a row sliding over its
// neighbours spawns compositor layers in the wide split and flips their text
// antialiasing on HiDPI (docs/web-motion.md), and motion's `layout` runs per
// frame in JS and stalled under list renders (2026-12-03).
import { useMemo, useRef } from 'react'

/** the keys of the longest run that kept its relative order */
function stayed(keys: Array<string>, before: Map<string, number>) {
  const seq = keys.filter((key) => before.has(key))
  const at = seq.map((key) => before.get(key)!)
  // patience sorting: tails[i] = index in seq ending a run of length i + 1
  const tails: Array<number> = []
  const prev: Array<number> = []
  at.forEach((value, i) => {
    let lo = 0
    let hi = tails.length
    while (lo < hi) {
      const mid = (lo + hi) >> 1
      if (at[tails[mid]] < value) lo = mid + 1
      else hi = mid
    }
    prev[i] = lo > 0 ? tails[lo - 1] : -1
    tails[lo] = i
  })
  const keep = new Set<string>()
  for (let i = tails.at(-1) ?? -1; i >= 0; i = prev[i]) keep.add(seq[i])
  return keep
}

/**
 * The rows that jumped from `before` to `keys`: the fewest rows whose move
 * explains the new order (the rest kept theirs). `hold` is never counted
 * as jumping — the focused row: a new key remounts it and drops focus.
 */
export function jumpedRows(
  before: Array<string>,
  keys: Array<string>,
  hold?: string,
) {
  const at = new Map(before.map((key, i) => [key, i]))
  const keep = stayed(keys, at)
  return keys.filter((key) => at.has(key) && !keep.has(key) && key !== hold)
}

/**
 * The key to render each row under: its own until it jumps, then a fresh
 * one, so AnimatePresence lets the old copy leave and the new one arrive.
 */
export function useJumpKeys(keys: Array<string>) {
  const state = useRef({
    order: [] as Array<string>,
    moves: new Map<string, number>(),
  })
  const signature = keys.join('\n')
  const moves = useMemo(() => {
    const { order, moves: seen } = state.current
    const focused =
      typeof document === 'undefined'
        ? undefined
        : (document.activeElement
            ?.closest('[data-chat]')
            ?.getAttribute('data-chat') ?? undefined)
    for (const key of jumpedRows(order, keys, focused))
      seen.set(key, (seen.get(key) ?? 0) + 1)
    state.current.order = keys
    return new Map(seen)
    // keys by value: a new array of the same rows is no move
  }, [signature])
  return (key: string) => {
    const n = moves.get(key)
    return n ? `${key}~${n}` : key
  }
}
