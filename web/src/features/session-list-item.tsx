// One row of the 会话 list: a single-session chat or a group (one worktree
// with several panes, or a session group over several checkouts). It carries
// its band (需要你 / 已完成 / 待跟进 / 进行中), and a 待处理 row already read
// is dimmed until 处理完 (session-view-groups).

import { m, useIsPresent } from 'motion/react'

import type { SessionChat } from './session-chats'
import { ChatGroupRow } from './session-chat-group'
import { ChatRow } from './session-chat-row'
import { useRowPresence } from './session-row-motion'
import type { ViewChat } from './session-view-groups'
import type { QueueSection } from './session-views'

export function ChatListItem({
  chat,
  selected,
  replace,
  preview,
  timeOf,
  section,
  dimmed = false,
  dragging = false,
}: {
  chat: SessionChat | ViewChat
  selected?: string
  replace: boolean
  preview: string
  timeOf: (ms?: number) => string
  /** its band in the list (需要你 / 已完成 / 待跟进 / 进行中) */
  section?: QueueSection
  dimmed?: boolean
  /** being dragged to a new place (session-placement) */
  dragging?: boolean
}) {
  const grouped =
    chat.sessions.length > 1 || Boolean(chat.spawn?.pending.length)
  // a row leaving (deleted, or moving to another section) closes while its
  // successor opens: it must not still read as the open session, or the
  // list shows two selections for those frames
  const present = useIsPresent()
  const shownSelected = present ? selected : undefined
  const presence = useRowPresence()
  return (
    <m.li
      {...presence}
      data-worktree={chat.title}
      data-chat-row={chat.key}
      data-placed={'placed' in chat && chat.placed ? '' : undefined}
      data-dragging={dragging ? '' : undefined}
      data-group={grouped ? '' : undefined}
      data-section={section}
      data-handled={dimmed ? true : undefined}
      data-leaving={present ? undefined : ''}
      // closing in its old place while its copy opens in the new: neither a
      // tap nor a screen reader should reach the copy that is going
      inert={!present}
      className="relative data-[dragging]:opacity-50"
    >
      {grouped ? (
        <ChatGroupRow
          chat={chat}
          selectedId={shownSelected}
          replace={replace}
          preview={preview}
          timeOf={timeOf}
        />
      ) : (
        <ChatRow
          chat={chat}
          selectedId={shownSelected}
          replace={replace}
          preview={preview}
          // the time it sorts by, so the order reads true
          timeLabel={timeOf(('at' in chat && chat.at) || chat.focus.ts)}
        />
      )}
    </m.li>
  )
}
