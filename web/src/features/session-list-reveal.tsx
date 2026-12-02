// Keep the open session's row findable when the list is on screen beside it
// (wide split). Opening a session (Alt+j/k/l, the status strip, search, a
// reload) scrolls its row into the list's view; that runs when the selection
// changes or its row first appears — not on every poll, so browsing the list
// is never yanked back. Browsing it off screen instead shows an edge bar
// (↑ above / ↓ below) that scrolls back on click. A hidden list (phone detail,
// `max-md:hidden`) has no layout and is left to the shell's scroll restore.
import { useLingui } from '@lingui/react/macro'
import { ArrowDown, ArrowUp } from 'lucide-react'
import { useEffect, useState } from 'react'

import { Led } from '#/components/deck/led'
import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'
import { cn } from '#/lib/utils'
import { agentLabel } from './agent-avatar'
import { sessionTone } from './console-sessions'
import type { SessionChat } from './session-chats'

type Painted = Array<{ chats: Array<SessionChat> }>

// true while a reveal's smooth scroll runs: the row is still off screen
// then, and the edge bar must not flash in for those frames
let revealing = false
const revealListeners = new Set<() => void>()

const selectedRow = (id: string) =>
  document.querySelector<HTMLElement>(
    `[data-session="${CSS.escape(id)}"][aria-current="page"]`,
  )

/** height of the sticky repo heading over the row's section */
const headingInset = (row: HTMLElement) =>
  row
    .closest('section')
    ?.querySelector<HTMLElement>('.section-heading')
    ?.getBoundingClientRect().height ?? 0

/** scroll the open session's row into the list's view; returns the delta */
function revealRow(id: string, via: 'select' | 'edge-bar') {
  const row = selectedRow(id)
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
  const smooth = !window.matchMedia('(prefers-reduced-motion: reduce)').matches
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

function useRevealSelectedRow(selected: string, painted: Painted) {
  const present = !!selected && !!findChat(painted, selected)
  useEffect(() => {
    if (present) revealRow(selected, 'select')
  }, [selected, present])
}

/**
 * Edge bar for the open session's row while it is scrolled out of the list:
 * pinned to the side it went off (↑ top under the repo heading, ↓ bottom).
 * Rendered in SplitColumn's overlay slot, over the scroller; it also owns the
 * reveal on selection, since only the wide split shows list and session.
 */
export function SelectedRowEdgeBar({
  selected = '',
  painted,
}: {
  selected?: string
  painted: Painted
}) {
  const { t } = useLingui()
  useRevealSelectedRow(selected, painted)
  const [side, setSide] = useState<'up' | 'down' | null>(null)
  const found = selected ? findChat(painted, selected) : undefined
  // re-observe when the row may have remounted (reorder / regroup)
  const order = painted
    .flatMap((repo) => repo.chats.map((chat) => chat.key))
    .join('|')
  useEffect(() => {
    setSide(null)
    if (!found || typeof IntersectionObserver === 'undefined') return
    const row = selectedRow(selected)
    const scroller = row && scrollParent(row, false)
    if (!row || !scroller) return
    const inset = Math.round(headingInset(row))
    const observer = new IntersectionObserver(
      ([entry]) => {
        if (revealing || entry.isIntersecting || !entry.rootBounds)
          return setSide(null)
        setSide(
          entry.boundingClientRect.top < entry.rootBounds.top ? 'up' : 'down',
        )
      },
      { root: scroller, rootMargin: `-${inset}px 0px 0px 0px` },
    )
    observer.observe(row)
    const hide = () => setSide(null)
    revealListeners.add(hide)
    return () => {
      observer.disconnect()
      revealListeners.delete(hide)
    }
  }, [selected, !!found, order])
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
      onClick={() => revealRow(selected, 'edge-bar')}
      className={cn(
        'absolute inset-x-[var(--split-pad)] z-20 flex h-7 cursor-pointer items-center gap-2 rounded-control bg-brand-deck px-2 text-meta text-brand-text shadow-md outline-none focus-visible:ring-2 focus-visible:ring-brand-running',
        side === 'up' ? 'top-9' : 'bottom-1',
      )}
    >
      <Led
        tone={sessionTone(found.session.status, found.session.waiting_kind)}
        size={10}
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
    if (
      (overflowY === 'auto' || overflowY === 'scroll') &&
      (!overflowing || node.scrollHeight > node.clientHeight)
    )
      return node
  }
  return null
}
