// One row of the 会话 list: a single-session chat or a worktree group, with
// the ⠿ handle while its repository is in reorder mode (session-reorder).
import { m } from 'motion/react'

import type { ChatRepoGroup, SessionChat } from './session-chats'
import { ChatGroupRow } from './session-chat-group'
import { ChatRow } from './session-chat-row'
import { ReorderHandle } from './session-reorder'
import { SESSION_ROW_LAYOUT_TRANSITION } from './session-row-motion'

export function ChatListItem({
  repo,
  chat,
  reordering,
  saved,
  selected,
  replace,
  preview,
  timeOf,
}: {
  repo: ChatRepoGroup
  chat: SessionChat
  reordering: boolean
  saved: Array<string> | undefined
  selected?: string
  replace: boolean
  preview: string
  timeOf: (ms?: number) => string
}) {
  const grouped = Boolean(chat.grouped) || chat.sessions.length > 1
  return (
    <m.li
      layout="position"
      transition={SESSION_ROW_LAYOUT_TRANSITION}
      data-worktree={chat.title}
      data-group={grouped ? '' : undefined}
      data-reorder={chat.pinned ? undefined : chat.key}
      className="relative"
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
