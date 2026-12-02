// A view (session-views) applied to the painted 会话 list: the same
// repository sections, only the rows the view holds. Inside a repository the
// inbox puts 需要你 above 已完成; each keeps the list's (dragged) order. A row
// whose sessions all left the view since it was read stays, `handled`.
import type { ChatRepoGroup, SessionChat } from './session-chats'
import { sectionOf, VIEW_SECTIONS } from './session-views'
import type { Held, SessionView } from './session-views'

export type ViewChat = SessionChat & {
  /** the view's section this row sits in (absent in 全部) */
  section?: Held['section']
  /** handled since the view was read: stays, dimmed */
  handled?: boolean
}
export type ViewRepoGroup = Omit<ChatRepoGroup, 'chats'> & {
  chats: Array<ViewChat>
}

export function viewGroups(
  painted: Array<ChatRepoGroup>,
  held: Array<Held>,
  view: SessionView,
): Array<ViewRepoGroup> {
  if (view === 'all') return painted
  const sections = VIEW_SECTIONS[view]
  const sectionById = new Map(held.map((item) => [item.id, item.section]))
  return painted
    .map((repo) => {
      const chats: Array<ViewChat & { rank: number }> = []
      for (const chat of repo.chats) {
        let rank = sections.length
        let active = false
        for (const row of chat.sessions) {
          const section = sectionById.get(row.id)
          const index = section ? sections.indexOf(section) : -1
          if (index < 0) continue
          rank = Math.min(rank, index)
          if (sectionOf(row) === section) active = true
        }
        if (rank < sections.length)
          chats.push({
            ...chat,
            rank,
            section: sections[rank],
            handled: !active,
          })
      }
      // stable: same-section rows keep the list's order
      chats.sort((a, b) => a.rank - b.rank)
      return { ...repo, chats: chats.map(({ rank: _, ...chat }) => chat) }
    })
    .filter((repo) => repo.chats.length > 0)
}
