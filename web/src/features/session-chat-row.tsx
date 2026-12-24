// Single-session workstation row in the unified Telegram-style flat IM list:
// 48 px brand avatar, title + clock time on line 1, draft + neutral preview +
// unread count on line 2, repo[/workstation] + tags on line 3, with swipe
// actions; its right-click / long-press menu is the list's (session-row-menu).
// The row itself is session-row, shared with a group's members.
import { useRowLead } from './repo-avatar'
import type { SessionChat } from './session-chats'
import { chatPlace } from './session-chats'
import { SessionRow } from './session-row'
import type { ViewChat } from './session-view-groups'

export function ChatRow({
  chat,
  selectedId,
  replace,
  preview,
  timeLabel,
}: {
  chat: SessionChat | ViewChat
  selectedId?: string
  replace: boolean
  preview: string
  timeLabel: string
}) {
  return (
    <SessionRow
      chat={chat}
      session={chat.focus}
      selected={chat.focus.id === selectedId}
      replace={replace}
      preview={preview}
      timeLabel={timeLabel}
      place={chatPlace(chat, useRowLead() !== 'repo')}
      unread={chat.unread > 0}
    />
  )
}
