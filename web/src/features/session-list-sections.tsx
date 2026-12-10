// One section of the 会话 list (待处理 / 进行中 / 已处理): a 32 px heading
// with its count, then its rows newest first (session-view-groups). 已处理
// folds by default — it holds what you put away, kept until its worktree is
// recycled — and the fold is remembered per browser; the heading is a
// button, so Tab + Enter opens it.
import { useLingui } from '@lingui/react/macro'
import { AnimatePresence, m } from 'motion/react'
import { ChevronDown, ChevronRight } from 'lucide-react'
import { useState } from 'react'

import { sectionBar } from '#/components/deck/bar'
import { Button } from '#/components/ui/button'
import { trace } from '#/lib/client-trace'
import { cn } from '#/lib/utils'
import type { SessionChat } from './session-chats'
import { ChatListItem } from './session-list-item'
import { ROW_PRESENCE } from './session-row-motion'
import type { ViewRepoGroup } from './session-view-groups'
import type { ListSection } from './session-views'

const FOLD_KEY = 'wezdeck.session-handled-open'

const readOpen = () => {
  try {
    return localStorage.getItem(FOLD_KEY) === '1'
  } catch {
    return false
  }
}

function useSectionTitles(): Record<ListSection, string> {
  const { t } = useLingui()
  return {
    pending: t({ message: 'To do', context: 'session list section' }),
    running: t({ message: 'In progress', context: 'session list section' }),
    handled: t({ message: 'Handled', context: 'session list section' }),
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
  const titles = useSectionTitles()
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
  const Chevron = open ? ChevronDown : ChevronRight
  const label = (
    <>
      <span className="min-w-0 truncate">{titles[section.key]}</span>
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
      <h2 className={cn(sectionBar, 'gap-1.5')}>
        {foldable ? (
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
        ) : (
          label
        )}
      </h2>
      <ul className="chat-list">
        <AnimatePresence initial={false}>
          {rows.map((chat) => (
            <ChatListItem
              // the worktree, or the group: a row that gains a session stays
              // the same row instead of leaving and coming
              key={chat.key}
              chat={chat}
              section={chat.section}
              dimmed={chat.handled}
              selected={selected}
              replace={replace}
              preview={previewOf(chat)}
              timeOf={timeOf}
            />
          ))}
        </AnimatePresence>
      </ul>
    </m.section>
  )
}
