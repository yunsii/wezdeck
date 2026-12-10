// The painted 会话 list: one list in three sections (session-views), no
// repository sections — the repo is on each row's bottom line. A row (one
// session, or a group of them) sits in the most urgent section any of its
// sessions is in and sorts newest first by that section's time; in 待处理,
// 需要你 above 已完成 above 待跟进. A row read but not yet handled is
// `handled`: dimmed, like read mail, until you mark it 处理完.
import type { ChatRepoGroup, SessionChat } from './session-chats'
import {
  LIST_SECTIONS,
  PENDING_BANDS,
  isReadItem,
  listSectionOf,
  sectionOf,
  sectionTime,
} from './session-views'
import type { ListSection, QueueSection } from './session-views'

export type ViewChat = SessionChat & {
  /** its band in 待处理 (需要你 / 已完成 / 待跟进), or 进行中 */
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

const SECTION_RANK: Record<ListSection, number> = {
  pending: 0,
  running: 1,
  handled: 2,
}

export function listGroups(
  painted: Array<ChatRepoGroup>,
): Array<ViewRepoGroup> {
  const placed = new Map<
    ListSection,
    Array<ViewChat & { band: number; at: number }>
  >()
  for (const repo of painted)
    for (const chat of repo.chats) {
      let list: ListSection | undefined
      for (const row of chat.sessions) {
        const at = listSectionOf(row)
        if (at && (!list || SECTION_RANK[at] < SECTION_RANK[list])) list = at
      }
      if (!list) continue
      let band = PENDING_BANDS.length
      let at = 0
      let unread = false
      for (const row of chat.sessions) {
        if (listSectionOf(row) !== list) continue
        const section = sectionOf(row)
        const index = section ? PENDING_BANDS.indexOf(section) : -1
        if (index >= 0) band = Math.min(band, index)
        at = Math.max(at, sectionTime(row, list))
        if (!isReadItem(row)) unread = true
      }
      const rows = placed.get(list) ?? []
      rows.push({
        ...chat,
        band,
        at,
        section:
          list === 'pending'
            ? PENDING_BANDS[band]
            : list === 'running'
              ? 'running'
              : undefined,
        handled: list === 'pending' && !unread,
      })
      placed.set(list, rows)
    }
  return LIST_SECTIONS.flatMap((key) => {
    const rows = placed.get(key)
    if (!rows?.length) return []
    rows.sort(
      (a, b) => a.band - b.band || b.at - a.at || a.key.localeCompare(b.key),
    )
    return [
      {
        key,
        label: key,
        activity: rows[0].at,
        chats: rows.map(({ band: _b, ...chat }) => chat),
      },
    ]
  })
}
