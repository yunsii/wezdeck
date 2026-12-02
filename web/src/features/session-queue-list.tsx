// The 收件箱 / 进行中 views of the 会话 list: one flat row per session in queue
// order (session-views), sectioned 需要你 / 已完成 in the inbox. Each row
// carries its repo (the 全部 view shows it as a heading) and no status word
// (the view says it); a row
// handled since the queue was read stays in place, dimmed.
import { useLingui } from '@lingui/react/macro'

import type { SessionCard } from './session-card'
import { ChatRow } from './session-chat-row'
import { buildChatGroups, chatPreview } from './session-chats'
import type { SessionChat } from './session-chats'
import { repoName } from './session-order'
import { queueRows, useHeldQueue } from './session-views'
import type { QueueSection } from './session-views'

type PreviewLabels = Parameters<typeof chatPreview>[1]

/**
 * The view and its section already say 等你 / 已完成 / 工作中: the row's
 * preview drops that word (失败 stays — 需要你 mixes both); a row with
 * nothing else to say keeps the full preview.
 */
export function queuePreview(row: SessionCard, labels: PreviewLabels) {
  const bare = chatPreview(row, {
    ...labels,
    waiting: '',
    done: '',
    working: '',
  }).replace(/^\s*·\s*/, '')
  return bare || chatPreview(row, labels)
}

const SECTIONS: Record<'inbox' | 'running', Array<QueueSection>> = {
  inbox: ['problem', 'done'],
  running: ['running'],
}

export function SessionQueueList({
  view,
  rows,
  shown,
  selected,
  replace,
  labels,
  timeOf,
}: {
  view: 'inbox' | 'running'
  /** every listed session (the queue folds them all) */
  rows: Array<SessionCard>
  /** ids the tag filter lets through */
  shown: Set<string>
  selected?: string
  replace: boolean
  labels: PreviewLabels
  timeOf: (ms?: number) => string
}) {
  const { t } = useLingui()
  const queue = useHeldQueue(rows)
  // titles and repo labels as the 全部 view names them
  const chatOf = new Map<string, SessionChat>()
  for (const repo of buildChatGroups(rows))
    for (const chat of repo.chats)
      for (const row of chat.sessions) chatOf.set(row.id, chat)
  const heading: Record<QueueSection, string> = {
    problem: t`Needs you`,
    done: t`Done`,
    running: t`In progress`,
  }
  const sections = SECTIONS[view]
    .map((section) => ({
      section,
      items: queueRows(queue, rows, [section]).filter((item) =>
        shown.has(item.row.id),
      ),
    }))
    .filter(({ items }) => items.length > 0)
  if (!sections.length)
    return (
      <p
        data-testid="queue-empty"
        className="px-4 py-12 text-center text-caption text-brand-muted"
      >
        {view === 'inbox'
          ? t`Nothing needs you right now.`
          : t`No session is running.`}
      </p>
    )
  return (
    <div data-testid="session-chats" data-view={view}>
      {sections.map(({ section, items }) => (
        <section
          key={section}
          data-queue={section}
          className="bg-brand-surface"
        >
          {view === 'inbox' ? (
            <h2 className="section-heading sticky top-[calc(var(--session-list-head,1px)-1px)] z-10 flex h-8 items-center border-b border-brand-edge bg-brand-deck px-3 text-meta font-medium text-brand-label md:top-0">
              {heading[section]}
            </h2>
          ) : null}
          <ul className="chat-list">
            {items.map(({ row, active }) => {
              const base = chatOf.get(row.id)
              const chat: SessionChat = {
                key: base?.key ?? row.id,
                title: base?.title ?? '',
                purpose: base?.purpose ?? '',
                editable: false,
                repoKey: base?.repoKey ?? '',
                repoLabel: base?.repoLabel ?? repoName(row),
                sessions: [row],
                focus: row,
                unread: 0,
                activity: row.order_at ?? row.ts,
              }
              // the repo alone: the row's title already names the session, and
              // workstation names (session-<hash>) only add noise
              const context = chat.repoLabel
              return (
                <li key={row.id} data-queue-row={row.id}>
                  <ChatRow
                    chat={chat}
                    selectedId={selected}
                    replace={replace}
                    preview={queuePreview(row, labels)}
                    timeLabel={timeOf(row.ts)}
                    context={context}
                    dimmed={!active}
                  />
                </li>
              )
            })}
          </ul>
        </section>
      ))}
    </div>
  )
}
