// One row of the 会话 list: a single-session chat or a worktree group, with
// the ⠿ handle while its repository is in reorder mode (session-reorder). In
// 收件箱 / 进行中 it carries its section, and a row handled since the view
// was read stays dimmed (session-view-groups).
import { m } from 'motion/react'

import type { ChatRepoGroup, SessionChat } from './session-chats'
import { ChatGroupRow } from './session-chat-group'
import { ChatRow } from './session-chat-row'
import { ReorderHandle } from './session-reorder'
import { SESSION_ROW_LAYOUT_TRANSITION } from './session-row-motion'
import type { QueueSection } from './session-views'
import { cn } from '#/lib/utils'

export function ChatListItem({
  repo,
  chat,
  reordering,
  saved,
  selected,
  replace,
  preview,
  timeOf,
  section,
  dimmed = false,
}: {
  repo: ChatRepoGroup
  chat: SessionChat
  reordering: boolean
  saved: Array<string> | undefined
  selected?: string
  replace: boolean
  preview: string
  timeOf: (ms?: number) => string
  /** the view's section (收件箱 / 进行中); absent in 全部 */
  section?: QueueSection
  dimmed?: boolean
}) {
  const grouped = Boolean(chat.grouped) || chat.sessions.length > 1
  return (
    <m.li
      layout="position"
      transition={SESSION_ROW_LAYOUT_TRANSITION}
      data-worktree={chat.title}
      data-group={grouped ? '' : undefined}
      data-reorder={chat.pinned ? undefined : chat.key}
      data-section={section}
      data-handled={dimmed ? true : undefined}
      className={cn('relative', dimmed && 'opacity-55')}
    >
      {reordering && !chat.pinned ? (
        <ReorderHandle
          repo={repo}
          chat={chat}
          saved={saved}
          grouped={grouped}
        />
      ) : null}
      {grouped ? (
        <ChatGroupRow
          chat={chat}
          selectedId={selected}
          replace={replace}
          preview={preview}
          timeOf={timeOf}
        />
      ) : (
        <ChatRow
          chat={chat}
          selectedId={selected}
          replace={replace}
          preview={preview}
          timeLabel={timeOf(chat.focus.ts)}
        />
      )}
    </m.li>
  )
}
