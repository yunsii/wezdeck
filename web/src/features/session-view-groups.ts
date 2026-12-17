// The painted 会话 list (session-views): one list newest first, then 已处理;
// no repository sections — the repo is on each row's bottom line. A group is
// one row per part: the sessions you marked 处理完 leave it for 已处理, as a
// session of its own would, and come back with their next event. A row sorts
// by the newest of its sessions' times. A row read but not yet handled
// is `handled`: dimmed, like read mail, until you mark it 处理完.
import type { ChatRepoGroup, SessionChat } from './session-chats'
import { needsYou } from './console-sessions'
import { resolveChatFocus, rowRepoLabel } from './session-chats'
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

// a row you marked (待跟进) says so even while one of its sessions runs
const URGENCY: Array<QueueSection> = ['problem', 'done', 'follow', 'running']

/** the part of a row that sits in `list`. Only what you put away (处理完,
 *  稍后) leaves a live group: a member that never had anything to say stays,
 *  and so do the ones not started yet */
function partOf(chat: SessionChat, list: ListSection): SessionChat | undefined {
  const live = chat.sessions.some((row) => listSectionOf(row) === 'active')
  const sessions = chat.sessions.filter((row) => {
    const away =
      listSectionOf(row) === 'handled' && Boolean(row.inbox?.handled_at)
    return (live && !away ? 'active' : 'handled') === list
  })
  if (sessions.length === chat.sessions.length) return chat
  const focus = resolveChatFocus(sessions)
  if (!focus) return undefined
  const { spawn } = chat
  const pending = list === 'active' ? (spawn?.pending ?? []) : []
  return {
    ...chat,
    sessions,
    focus,
    repoLabel: rowRepoLabel(focus),
    unread: sessions.filter(needsYou).length,
    spawn: spawn && {
      ...spawn,
      pending,
      repos: [
        ...new Set([
          ...sessions.map(rowRepoLabel),
          ...pending.map((member) => member.repo_label),
        ]),
      ].sort((x, y) => x.localeCompare(y)),
    },
  }
}

export function listGroups(
  painted: Array<ChatRepoGroup>,
): Array<ViewRepoGroup> {
  const placed = new Map<ListSection, Array<ViewChat & { at: number }>>()
  for (const { chats } of painted)
    for (const list of LIST_SECTIONS)
      for (const chat of chats) {
        const part = partOf(chat, list)
        if (!part?.sessions.length) continue
        let band = URGENCY.length
        let at = 0
        let unread = false
        for (const row of part.sessions) {
          if (listSectionOf(row) !== list) continue
          const section = sectionOf(row)
          const index = section ? URGENCY.indexOf(section) : -1
          if (index >= 0) band = Math.min(band, index)
          at = Math.max(at, sectionTime(row, list))
          if (!isReadItem(row)) unread = true
        }
        const rows = placed.get(list) ?? []
        rows.push({
          ...part,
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
