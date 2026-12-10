// The painted 会话 list (session-views): one list newest first, then 已处理;
// no repository sections — the repo is on each row's bottom line. A row (one
// session, or a group of them) is in the live list when any of its sessions
// is, and sorts by the newest of their times. A row read but not yet handled
// is `handled`: dimmed, like read mail, until you mark it 处理完.
import type { ChatRepoGroup, SessionChat } from './session-chats'
import {
  LIST_SECTIONS,
  isReadItem,
  listSectionOf,
  sectionOf,
  sectionTime,
} from './session-views'
import type { ListSection, QueueSection } from './session-views'

export type ViewChat = SessionChat & {
  /** its most urgent state: 需要你 / 已完成 / 待跟进 / 进行中 */
  section?: QueueSection
  /** read, not yet handled: dimmed */
  handled?: boolean
  /** the time it sorts by in its section (shown on the row) */
  at?: number
}
/** one section of the list, shaped like a repository group for the readers
 *  that walk `chats` (reveal, trace, Space) */
export type ViewRepoGroup = Omit<ChatRepoGroup, 'chats' | 'key'> & {
  key: ListSection
  chats: Array<ViewChat>
}

const SECTION_RANK: Record<ListSection, number> = { active: 0, handled: 1 }
// a row you marked (待跟进) says so even while one of its sessions runs
const URGENCY: Array<QueueSection> = ['problem', 'done', 'follow', 'running']

export function listGroups(
  painted: Array<ChatRepoGroup>,
): Array<ViewRepoGroup> {
  const placed = new Map<ListSection, Array<ViewChat & { at: number }>>()
  for (const repo of painted)
    for (const chat of repo.chats) {
      let list: ListSection | undefined
      for (const row of chat.sessions) {
        const at = listSectionOf(row)
        if (at && (!list || SECTION_RANK[at] < SECTION_RANK[list])) list = at
      }
      if (!list) continue
      let band = URGENCY.length
      let at = 0
      let unread = false
      for (const row of chat.sessions) {
        if (listSectionOf(row) !== list) continue
        const section = sectionOf(row)
        const index = section ? URGENCY.indexOf(section) : -1
        if (index >= 0) band = Math.min(band, index)
        at = Math.max(at, sectionTime(row, list))
        if (!isReadItem(row)) unread = true
      }
      const rows = placed.get(list) ?? []
      rows.push({
        ...chat,
        at,
        section: URGENCY[band],
        handled: list === 'active' && !unread,
      })
      placed.set(list, rows)
    }
  return LIST_SECTIONS.flatMap((key) => {
    const rows = placed.get(key)
    if (!rows?.length) return []
    rows.sort((a, b) => b.at - a.at || a.key.localeCompare(b.key))
    return [
      {
        key,
        label: key,
        activity: rows[0].at,
        chats: rows,
      },
    ]
  })
}
