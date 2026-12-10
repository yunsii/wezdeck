// Phone 会话 list: the session last opened keeps the selected bar (the desk's
// split reopens it instead), and a list painted without it on screen — a cold
// launch, not a back from the detail, which the shell's scroll restore
// already keeps in view — scrolls it to the middle once.
//
// Once per page load, not per mount: a tab away and back remounts the list,
// and a reveal there fought the restore (the row scrolled to the middle and
// was pulled back to the saved offset — the 全部 view's return flash,
// 2026-12-03).
import { useEffect, useLayoutEffect, useRef } from 'react'
import type { MouseEvent } from 'react'
import { useNavigate } from '@tanstack/react-router'

import { trace } from '#/lib/client-trace'
import { lastOpened } from '#/lib/last-opened'
import { LAST_SESSION_KEY } from './session-delete-state'
import type { SessionChat } from './session-chats'
import { setRecentSession } from './session-cycle'

let revealed = false

/** the marked row to the middle when it is off screen; false: not painted */
function revealRecent(id: string, why: 'load' | 'view') {
  const row = document.querySelector<HTMLElement>(
    `[data-testid="session-chats"] [data-session="${CSS.escape(id)}"]`,
  )
  if (!row) return false
  const head =
    document
      .querySelector<HTMLElement>('.session-list-head')
      ?.getBoundingClientRect().bottom ?? 0
  const rect = row.getBoundingClientRect()
  const inView = rect.top >= head && rect.bottom <= window.innerHeight
  trace('session-follow', { action: 'recent-mark', id, in_view: inView, why })
  if (!inView) row.scrollIntoView({ block: 'center' })
  return true
}

export function useRecentRowMark(
  phone: boolean,
  painted: Array<{ chats: Array<SessionChat> }>,
  view: string,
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
  // another view (进行中 → 全部) brings the marked row back: in view at
  // once, before paint — it stayed wherever the new list put it
  const seenView = useRef(view)
  useLayoutEffect(() => {
    if (seenView.current === view) return
    seenView.current = view
    if (id) revealRecent(id, 'view')
  }, [view, id])
  useEffect(() => {
    if (!id || revealed) return
    const raf = requestAnimationFrame(() => {
      if (revealRecent(id, 'load')) revealed = true
    })
    return () => cancelAnimationFrame(raf)
  }, [id])
  // a layout cleanup too: a passive one runs after the next list's layout
  // effect (a remount on a view switch or a return) and wiped its mark
  useLayoutEffect(() => () => setRecentSession(''), [])
}

/** A phone tap on a row: the mark moves to it at once, so the page sliding
 * out (the push's snapshot) already shows the tapped row, not the one opened
 * before — it used to move only on the way back. The split's selection tint
 * says this on a wide screen.
 *
 * And the push waits until that mark is on screen (two frames): Android's
 * back swipe shows a screenshot of the list taken as it was left, and the
 * mark and the push in one task left it on the row opened before — a swipe
 * back showed that row marked, then the live list switched to this one
 * (2026-12-11; the in-app back button showed the live list and was fine). */
export function useMarkOpening() {
  const navigate = useNavigate()
  return (
    event: MouseEvent<HTMLAnchorElement>,
    id: string,
    replace: boolean,
  ) => {
    if (window.matchMedia('(min-width: 768px)').matches) return
    setRecentSession(id)
    const href = event.currentTarget.getAttribute('href')
    // a new tab / window keeps the browser's own way
    if (
      !href ||
      event.button !== 0 ||
      event.metaKey ||
      event.ctrlKey ||
      event.shiftKey ||
      event.altKey
    )
      return
    event.preventDefault()
    const start = performance.now()
    requestAnimationFrame(() =>
      requestAnimationFrame(() => {
        trace('session-follow', {
          action: 'mark-before-push',
          id,
          ms: Math.round(performance.now() - start),
        })
        void navigate({ href, replace })
      }),
    )
  }
}
