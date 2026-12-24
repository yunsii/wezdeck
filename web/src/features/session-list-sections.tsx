// One part of the 会话 list: the live list (no heading — the avatar's dot
// says each row's state), or 已处理 under a 32 px heading with its count
// (session-view-groups). 已处理 folds by default — it holds what you put
// away, kept until its worktree is recycled — and the fold is remembered
// per browser; the heading is a button, so Tab + Enter opens it.
import { useLingui } from '@lingui/react/macro'
import { AnimatePresence, m } from 'motion/react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useState } from 'react'

import { sectionBar } from '#/components/deck/bar'
import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'
import { cn } from '#/lib/utils'
import type { SessionChat } from './session-chats'
import { useJumpKeys } from './session-row-moves'
import { useRowPlacement } from './session-placement'
import { useCloseRowMenu } from './session-row-menu'
import { useDeviceState } from './device-state'
import { ChatListItem } from './session-list-item'
import { ROW_PRESENCE } from './session-row-motion'
import type { ViewRepoGroup } from './session-view-groups'

const FOLD_KEY = 'wezdeck.session-handled-open'

const readOpen = () => {
  try {
    return localStorage.getItem(FOLD_KEY) === '1'
  } catch {
    return false
  }
}

export function ListSectionBlock({
  section,
  selected,
  replace,
  previewOf,
  timeOf,
}: {
  section: ViewRepoGroup
  selected?: string
  replace: boolean
  previewOf: (chat: SessionChat) => string
  timeOf: (ms?: number) => string
}) {
  const { t } = useLingui()
  const foldable = section.key === 'handled'
  const [open, setOpen] = useState(() => !foldable || readOpen())
  // the open session stays reachable: a folded 已处理 still shows its row
  const rows =
    open || !foldable
      ? section.chats
      : section.chats.filter((chat) =>
          chat.sessions.some((row) => row.id === selected),
        )
  const toggle = () => {
    const next = !open
    setOpen(next)
    trace('session-list-section', { section: section.key, open: next })
    try {
      localStorage.setItem(FOLD_KEY, next ? '1' : '0')
    } catch {
      // not remembered: it folds again next time
    }
  }
  const jumpKey = useJumpKeys(rows.map((chat) => chat.key))
  // drag only a whole, open part: a folded 已处理 shows one row
  const { listProps, drag } = useRowPlacement(
    section.chats,
    useDeviceState().state === 'approved' && (open || !foldable),
    useCloseRowMenu(),
  )
  const Chevron = open ? ChevronDown : ChevronRight
  const label = (
    <>
      <span className="min-w-0 truncate">
        {t({ message: 'Handled', context: 'session list section' })}
      </span>
      <span className="shrink-0 tabular-nums">{section.chats.length}</span>
    </>
  )
  return (
    <m.section
      {...ROW_PRESENCE}
      className="bg-brand-surface"
      data-list-section={section.key}
      data-count={section.chats.length}
    >
      {foldable ? (
        <h2 className={cn(sectionBar, 'gap-1.5')}>
          <Button
            variant="plain"
            size="none"
            type="button"
            aria-expanded={open}
            data-testid="handled-toggle"
            onClick={toggle}
            className="flex h-7 min-w-0 flex-1 items-center gap-1.5 rounded-control text-left outline-none focus-visible:ring-2 focus-visible:ring-brand-running"
          >
            <Chevron size={14} aria-hidden className="shrink-0" />
            {label}
          </Button>
        </h2>
      ) : null}
      <ul className="chat-list relative" {...listProps}>
        <AnimatePresence initial={false}>
          {rows.map((chat) => (
            <ChatListItem
              // the worktree, or the group: a row that gains a session stays
              // the same row instead of leaving and coming — unless it jumps
              // within the section, then it leaves and arrives
              // (session-row-moves.ts)
              key={jumpKey(chat.key)}
              chat={chat}
              section={chat.section}
              dimmed={chat.handled}
              selected={selected}
              replace={replace}
              preview={previewOf(chat)}
              timeOf={timeOf}
              dragging={drag?.key === chat.key}
            />
          ))}
        </AnimatePresence>
        {drag ? (
          <li
            aria-hidden
            data-testid="place-line"
            className="pointer-events-none absolute inset-x-3 z-10 h-0.5 rounded-full bg-brand-running"
            style={{ top: drag.line - 1 }}
          />
        ) : null}
      </ul>
    </m.section>
  )
}
