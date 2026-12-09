// A view (session-views) applied to the painted 会话 list: the same
// repository sections, only the rows the view shows. Inside a repository the
// inbox puts 需要你 above 已完成 above 待跟进; each keeps the list's
// (dragged) order. A row read but not yet handled is `handled`: dimmed, like
// read mail, until you mark it 处理完.
import type { ChatRepoGroup, SessionChat } from './session-chats'
import { isReadItem, sectionOf, VIEW_SECTIONS } from './session-views'
import type { QueueSection, SessionView } from './session-views'

export type ViewChat = SessionChat & {
  /** the view's section this row sits in (absent in 全部) */
  section?: QueueSection
  /** read, not yet handled: dimmed */
  handled?: boolean
}
export type ViewRepoGroup = Omit<ChatRepoGroup, 'chats'> & {
  chats: Array<ViewChat>
}

export function viewGroups(
  painted: Array<ChatRepoGroup>,
  view: SessionView,
): Array<ViewRepoGroup> {
  if (view === 'all') return painted
  const sections = VIEW_SECTIONS[view]
  return painted
    .map((repo) => {
      const chats: Array<ViewChat & { rank: number }> = []
      for (const chat of repo.chats) {
        let rank = sections.length
        let unread = false
        for (const row of chat.sessions) {
          const section = sectionOf(row)
          const index = section ? sections.indexOf(section) : -1
          if (index < 0) continue
          rank = Math.min(rank, index)
          if (!isReadItem(row)) unread = true
        }
        if (rank < sections.length)
          chats.push({
            ...chat,
            rank,
            section: sections[rank],
            handled: !unread,
          })
      }
      // stable: same-section rows keep the list's order
      chats.sort((a, b) => a.rank - b.rank)
      return { ...repo, chats: chats.map(({ rank: _, ...chat }) => chat) }
    })
    .filter((repo) => repo.chats.length > 0)
}

/** the finished rows a view shows that are already read: 全部处理完's ids */
export function readInboxIds(shown: Array<ViewRepoGroup>) {
  return shown.flatMap((repo) =>
    repo.chats.flatMap((chat) =>
      chat.sessions
        .filter((row) => sectionOf(row) === 'done' && isReadItem(row))
        .map((row) => row.id),
    ),
  )
}
