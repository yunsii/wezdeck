// Keep the open session's row in view when the list is on screen beside it
// (wide split): Alt+j/k/l, the status strip, search or a reload can open a
// session whose row sits outside the list scroller. Runs when the selection
// changes or its row first appears — not on every poll, so browsing the list
// while a session is open is never yanked back. A hidden list (phone detail,
// `max-md:hidden`) has no layout and is left to the shell's scroll restore.
import { useEffect } from 'react'

import { trace } from '#/lib/client-trace'
import type { SessionChat } from './session-chats'

export function useRevealSelectedRow(
  selected: string,
  painted: Array<{ chats: Array<SessionChat> }>,
) {
  const present = painted.some((repo) =>
    repo.chats.some((chat) => chat.sessions.some((s) => s.id === selected)),
  )
  useEffect(() => {
    if (!selected || !present) return
    const row = document.querySelector<HTMLElement>(
      `[data-session="${CSS.escape(selected)}"][aria-current="page"]`,
    )
    if (!row || !row.getClientRects().length) return
    const scroller = scrollParent(row)
    if (!scroller) return
    const box = scroller.getBoundingClientRect()
    const rect = row.getBoundingClientRect()
    // the repo section heading is sticky at the scroller's top
    const heading = row
      .closest('section')
      ?.querySelector<HTMLElement>('.section-heading')
    const top = box.top + (heading?.getBoundingClientRect().height ?? 0)
    const delta =
      rect.top < top
        ? rect.top - top
        : rect.bottom > box.bottom
          ? rect.bottom - box.bottom
          : 0
    if (!delta) return
    const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)')
      .matches
    scroller.scrollBy({ top: delta, behavior: smooth ? 'smooth' : 'auto' })
    trace('session-follow', {
      action: 'list-reveal',
      id: selected,
      delta: Math.round(delta),
    })
  }, [selected, present])
}

function scrollParent(el: HTMLElement): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      node.scrollHeight > node.clientHeight
    )
      return node
  }
  return null
}
