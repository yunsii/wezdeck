// Keep the open session's row findable when the list is on screen beside it
// (wide split). Opening a session (Alt+j/k/l, the status strip, search, a
// reload) scrolls its row into the list's view; that runs when the selection
// changes or its row first appears — not on every poll, so browsing the list
// is never yanked back. Browsing it off screen instead shows an edge bar
// (↑ above / ↓ below) that scrolls back on click. A hidden list (phone detail,
// `max-md:hidden`) has no layout and is left to the shell's scroll restore.
import { useLingui } from '@lingui/react/macro'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { OVERLAY_SCROLL_READY } from '#/components/deck/overlay-scroll'
import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'
import { cn } from '#/lib/utils'
import { AgentAvatar, agentLabel, avatarTone } from './agent-avatar'
import { sessionTone } from './console-sessions'
import type { SessionChat } from './session-chats'

type Painted = Array<{ chats: Array<SessionChat> }>

/**
 * Run `fn` once the frame that is being built has painted. A selection change
 * comes with a whole new detail pane: geometry read in its effects forced
 * that pane's layout early, and again after every later style write (~7 ms
 * of the switch's long task, 2026-12-03). After the paint the layout is
 * clean and reading it costs nothing; the reveal starts a frame later.
 */
function afterPaint(fn: () => void) {
  let timer = 0
  const frame = requestAnimationFrame(() => {
    timer = window.setTimeout(fn, 0)
  })
  return () => {
    cancelAnimationFrame(frame)
    window.clearTimeout(timer)
  }
}

// true while a reveal's smooth scroll runs: the row is still off screen
// then, and the edge bar must not flash in for those frames
let revealing = false
const revealListeners = new Set<() => void>()

/** the open row; with `view`, only the one in that view's list (a view
 *  switch remounts it — the old list's row is still in the page then) */
const selectedRow = (id: string, attr = 'data-session', view?: string) =>
  document.querySelector<HTMLElement>(
    `${view ? `[data-view="${CSS.escape(view)}"] ` : ''}[${attr}="${CSS.escape(id)}"][aria-current="page"]`,
  )

/** height of the sticky repo heading over the row's section */
const headingInset = (row: HTMLElement) =>
  row
    .closest('section')
    ?.querySelector<HTMLElement>('.section-heading')
    ?.getBoundingClientRect().height ?? 0

/** scroll the open session's row into the list's view; returns the delta */
function revealRow(
  id: string,
  via: 'select' | 'appear' | 'view' | 'edge-bar' | 'rearm',
  attr = 'data-session',
  view?: string,
) {
  const row = selectedRow(id, attr, view)
  if (!row || !row.getClientRects().length) return 0
  const scroller = scrollParent(row)
  if (!scroller) return 0
  const box = scroller.getBoundingClientRect()
  const rect = row.getBoundingClientRect()
  const top = box.top + headingInset(row)
  const delta =
    rect.top < top
      ? rect.top - top
      : rect.bottom > box.bottom
        ? rect.bottom - box.bottom
        : 0
  if (!delta) return 0
  // glide only to a session just opened; a row coming back with another
  // view (进行中 → 全部) or a new scroller is jumped to
  const smooth =
    (via === 'select' || via === 'edge-bar') &&
    !window.matchMedia('(prefers-reduced-motion: reduce)').matches
  revealing = true
  revealListeners.forEach((fn) => fn())
  const done = () => {
    revealing = false
    window.clearTimeout(fallback)
    scroller.removeEventListener('scrollend', done)
  }
  // scrollend may never fire (no movement, older engines): time it out
  const fallback = window.setTimeout(done, 1000)
  scroller.addEventListener('scrollend', done)
  scroller.scrollBy({ top: delta, behavior: smooth ? 'smooth' : 'auto' })
  trace('session-follow', {
    action: 'list-reveal',
    id,
    via,
    row: attr,
    delta: Math.round(delta),
  })
  return delta
}

const findChat = (painted: Painted, id: string) => {
  for (const repo of painted)
    for (const chat of repo.chats) {
      const session = chat.sessions.find((s) => s.id === id)
      if (session) return { chat, session }
    }
  return undefined
}

/**
 * Run `fn` once the open row is in the page, before that frame paints: a
 * view tab swaps the list a frame after the selection data (the tab's block
 * slides first), so the row is not there yet when this commit's layout
 * effects run. A MutationObserver callback comes after the commit that adds
 * it and still before its paint. Given up after a second.
 */
function whenRowIn(
  id: string,
  attr: string,
  view: string | undefined,
  fn: () => void,
) {
  const row = selectedRow(id, attr, view)
  if (row?.getClientRects().length) {
    fn()
    return undefined
  }
  const observer = new MutationObserver(() => {
    if (!selectedRow(id, attr, view)?.getClientRects().length) return
    stop()
    fn()
  })
  const timer = window.setTimeout(() => stop(), 1000)
  const stop = () => {
    observer.disconnect()
    window.clearTimeout(timer)
  }
  observer.observe(document.body, { childList: true, subtree: true })
  return stop
}

function useRevealSelectedRow(
  selected: string,
  present: boolean,
  epoch: number,
  attr = 'data-session',
  view?: string,
) {
  const seen = useRef(epoch)
  const opened = useRef(selected)
  const shownView = useRef(view)
  // before paint: a row coming back with another view (收件箱 → 全部) is
  // placed in the commit that brings it — after paint the list showed its
  // top for a frame and jumped 700 px (a desk, 2026-12-04). Opening a
  // session still waits for the paint (its detail pane's layout) and glides.
  useLayoutEffect(() => {
    const via =
      seen.current !== epoch
        ? 'rearm'
        : opened.current !== selected
          ? 'select'
          : shownView.current !== view
            ? 'view'
            : 'appear'
    seen.current = epoch
    opened.current = selected
    shownView.current = view
    if (!present) return
    if (via !== 'select')
      return whenRowIn(selected, attr, view, () =>
        revealRow(selected, via, attr, view),
      )
    return afterPaint(() => revealRow(selected, via, attr, view))
  }, [selected, present, epoch, attr, view])
}

/** bumped when the list's scroller was swapped under the row (a reload:
 *  native fallback → OverlayScrollbars, see OVERLAY_SCROLL_READY): an
 *  observer on the old pair stayed silent or reported the visible row as
 *  off screen (↓) for good, and the reveal's scroll was lost */
function useScrollerEpoch(selected: string, attr = 'data-session') {
  const [epoch, setEpoch] = useState(0)
  useEffect(() => {
    const rearm = (event: Event) => {
      // only the list holding this row — another OverlayScroll (a dialog)
      // initializing later must not yank a browsed list back
      const row = selected && selectedRow(selected, attr)
      if (
        !row ||
        !(event.target instanceof Node) ||
        !event.target.contains(row)
      )
        return
      trace('session-follow', { action: 'edge-rearm', id: selected, row: attr })
      setEpoch((n) => n + 1)
    }
    document.addEventListener(OVERLAY_SCROLL_READY, rearm)
    return () => document.removeEventListener(OVERLAY_SCROLL_READY, rearm)
  }, [selected, attr])
  return epoch
}

/**
 * The same landing for another wide split list (工单): its open row
 * `[<attr>="<id>"][aria-current="page"]` scrolls into the list's view when
 * the selection changes or its row first appears (`present`).
 */
export function useRevealSelected(attr: string, id: string, present: boolean) {
  const epoch = useScrollerEpoch(id, attr)
  useRevealSelectedRow(id, present && !!id, epoch, attr)
}

/**
 * Edge bar for the open session's row while it is scrolled out of the list:
 * pinned to the side it went off (↑ top, under the section's sticky heading
 * when it has one; ↓ bottom).
 * Rendered in SplitColumn's overlay slot, over the scroller; it also owns the
 * reveal on selection, since only the wide split shows list and session.
 */
export function SelectedRowEdgeBar({
  selected = '',
  painted,
  view,
}: {
  selected?: string
  painted: Painted
  /** the list's view: a switch remounts its rows — the open one, also when
   *  in both views (a running session, 进行中 → 全部), is placed again */
  view?: string
}) {
  const { t } = useLingui()
  const epoch = useScrollerEpoch(selected)
  useRevealSelectedRow(
    selected,
    !!selected && !!findChat(painted, selected),
    epoch,
    'data-session',
    view,
  )
  const [side, setSide] = useState<'up' | 'down' | null>(null)
  // the row's sticky section heading (已处理), 0 in the untitled list:
  // the ↑ bar sits under it, not under a fixed 36 px a heading once took
  const [inset, setInset] = useState(0)
  const found = selected ? findChat(painted, selected) : undefined
  // re-observe when the row may have remounted (reorder / regroup)
  const order = painted
    .flatMap((repo) => repo.chats.map((chat) => chat.key))
    .join('|')
  useEffect(() => {
    setSide(null)
    if (!found || typeof IntersectionObserver === 'undefined') return
    let observer: IntersectionObserver | undefined
    const cancel = afterPaint(() => {
      const row = selectedRow(selected, 'data-session', view)
      const scroller = row && scrollParent(row, false)
      if (!row || !scroller) return
      const inset = Math.round(headingInset(row))
      setInset(inset)
      observer = new IntersectionObserver(
        ([entry]) => {
          // a row unmounted by the scroller swap reads as off screen for the
          // frames until OVERLAY_SCROLL_READY re-arms: not a real side
          if (!entry.target.isConnected) return
          if (revealing || entry.isIntersecting || !entry.rootBounds)
            return setSide(null)
          setSide(
            entry.boundingClientRect.top < entry.rootBounds.top ? 'up' : 'down',
          )
        },
        { root: scroller, rootMargin: `-${inset}px 0px 0px 0px` },
      )
      observer.observe(row)
    })
    const hide = () => setSide(null)
    revealListeners.add(hide)
    return () => {
      cancel()
      observer?.disconnect()
      revealListeners.delete(hide)
    }
  }, [selected, !!found, order, epoch, view])
  if (!found || !side) return null
  // the session's own title exactly as its row shows it (agent name when
  // untitled) — not the worktree name (chat.title), which a long-running
  // checkout keeps
  const { session } = found
  const title =
    session.title?.trim() || agentLabel(session.agent, session.agent_profile)
  const Arrow = side === 'up' ? ArrowUp : ArrowDown
  return (
    <Button
      variant="plain"
      type="button"
      data-testid="selected-row-edge"
      data-side={side}
      title={t`Scroll to the open session`}
      onClick={() => revealRow(selected, 'edge-bar', 'data-session', view)}
      className={cn(
        'absolute inset-x-[var(--split-pad)] z-20 flex h-7 cursor-pointer items-center gap-2 rounded-control bg-brand-deck px-2 text-meta text-brand-text shadow-md outline-none focus-visible:ring-2 focus-visible:ring-brand-running',
        side === 'up' ? undefined : 'bottom-1',
      )}
      style={side === 'up' ? { top: inset + 4 } : undefined}
    >
      <AgentAvatar
        agent={found.session.agent}
        profile={found.session.agent_profile}
        backend={found.session.backend}
        size={20}
        tone={avatarTone(
          sessionTone(found.session.status, found.session.waiting_kind),
        )}
      />
      <span
        data-testid="selected-row-edge-title"
        className="min-w-0 flex-1 truncate text-left"
      >
        {title}
      </span>
      <Arrow className="size-3.5 shrink-0 text-brand-muted" aria-hidden />
    </Button>
  )
}

function scrollParent(el: HTMLElement, overflowing = true): HTMLElement | null {
  for (let node = el.parentElement; node; node = node.parentElement) {
    const { overflowY } = getComputedStyle(node)
    // an OverlayScrollbars viewport sets overflow: hidden while it measures
    // a freshly mounted list — the moment a reveal before paint runs
    if (
      (overflowY === 'auto' ||
        overflowY === 'scroll' ||
        node.hasAttribute('data-overlayscrollbars-viewport')) &&
      (!overflowing || node.scrollHeight > node.clientHeight)
    )
      return node
  }
  return null
}
