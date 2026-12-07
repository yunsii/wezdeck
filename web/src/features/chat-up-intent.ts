// A wheel notch or key up while the thread follows its bottom leaves the
// bottom at once. The browser glides a notch over ~150 ms, and a streaming
// reply's follow (chat-scroll useFollowGrowth glideDown, every frame) wrote
// scrollTop under it, which cancels that glide: the notch never got
// NEAR_BOTTOM away, the reader stayed pinned, and a desk needed several
// notches to scroll up mid-reply (2026-12-07). For a moment after, being
// near the bottom does not re-pin. Traced `chat-wheel-up` (via, gap, dy).
import { trace } from '#/lib/client-trace'

const HOLD_MS = 500

export function watchUpIntent(
  el: HTMLElement,
  gap: () => number,
  pinned: React.RefObject<boolean>,
  pin: (value: boolean) => void,
  /** the reader's input, as any other wheel / key */
  intent: () => void,
) {
  let until = 0
  const leave = (via: 'wheel' | 'key', dy = 0) => {
    intent()
    // nothing to scroll: leaving would only show 回到最新
    if (el.scrollHeight <= el.clientHeight + 1) return
    until = performance.now() + HOLD_MS
    if (!pinned.current) return
    trace('chat-wheel-up', {
      via,
      gap: Math.round(gap()),
      dy: Math.round(dy),
    })
    pin(false)
  }
  const onWheel = (event: WheelEvent) => {
    if (event.deltaY < 0) leave('wheel', event.deltaY)
    else intent()
  }
  const onKey = (event: KeyboardEvent) => {
    if (!['ArrowUp', 'PageUp', 'Home'].includes(event.key)) return
    // the caret moving in the composer is not reading back
    const target = event.target
    if (
      target instanceof HTMLElement &&
      (target.isContentEditable || target.closest('input, textarea, select'))
    )
      intent()
    else leave('key')
  }
  el.addEventListener('wheel', onWheel, { passive: true })
  window.addEventListener('keydown', onKey)
  return {
    /** an up intent this recent: near the bottom does not re-pin yet */
    recent: () => performance.now() < until,
    stop: () => {
      el.removeEventListener('wheel', onWheel)
      window.removeEventListener('keydown', onKey)
    },
  }
}
