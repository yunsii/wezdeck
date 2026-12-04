// Phone 会话 list: the session last opened keeps the selected bar (the desk's
// split reopens it instead), and a list painted without it on screen — a cold
// launch, not a back from the detail, which the shell's scroll restore
// already keeps in view — scrolls it to the middle once.
//
// Once per page load, not per mount: a tab away and back remounts the list,
// and a reveal there fought the restore (the row scrolled to the middle and
// was pulled back to the saved offset — the 全部 view's return flash,
// 2026-12-03).
import { useEffect, useLayoutEffect } from 'react'

import { trace } from '#/lib/client-trace'
import { lastOpened } from '#/lib/last-opened'
import { LAST_SESSION_KEY } from './session-delete-state'
import type { SessionChat } from './session-chats'
import { setRecentSession } from './session-cycle'

let revealed = false

export function useRecentRowMark(
  phone: boolean,
  painted: Array<{ chats: Array<SessionChat> }>,
) {
  const listed = painted.some((repo) =>
    repo.chats.some((chat) =>
      chat.sessions.some((row) => row.id === lastOpened(LAST_SESSION_KEY)),
    ),
  )
  const id = phone && listed ? lastOpened(LAST_SESSION_KEY) : ''
  // before paint: a list mounting on the way back (a reloaded detail, a
  // remounted shell) drew its first frame unmarked, and the mark popped in
  // a frame later — the switch still seen on returning (2026-12-04)
  useLayoutEffect(() => setRecentSession(id), [id])
  useEffect(() => {
    if (!id || revealed) return
    const raf = requestAnimationFrame(() => {
      const row = document.querySelector<HTMLElement>(
        `[data-testid="session-chats"] [data-session="${CSS.escape(id)}"]`,
      )
      if (!row) return
      revealed = true
      const head =
        document
          .querySelector<HTMLElement>('.session-list-head')
          ?.getBoundingClientRect().bottom ?? 0
      const rect = row.getBoundingClientRect()
      const inView = rect.top >= head && rect.bottom <= window.innerHeight
      trace('session-follow', { action: 'recent-mark', id, in_view: inView })
      if (!inView) row.scrollIntoView({ block: 'center' })
    })
    return () => cancelAnimationFrame(raf)
  }, [id])
  // a layout cleanup too: a passive one runs after the next list's layout
  // effect (a remount on a view switch or a return) and wiped its mark
  useLayoutEffect(() => () => setRecentSession(''), [])
}

/** A phone tap on a row: the mark moves to it at once, so the page sliding
 * out (the push's snapshot) already shows the tapped row, not the one opened
 * before — it used to move only on the way back. The split's solid selection
 * says this on a wide screen. */
export function markOpening(id: string) {
  if (!window.matchMedia('(min-width: 768px)').matches) setRecentSession(id)
}
