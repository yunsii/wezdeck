// IM left rail: one chat row per workstation (worktree path). Sessions stay
// the detail route; opening a chat resolves which session to show. Pure +
// unit-tested — session-list.tsx only renders.
import { humanPrompt, needsYou } from './console-sessions'
import {
  isWorkstation,
  repoName,
  workstationLabel,
  worktreeKey,
} from './session-order'
import type { SessionCard } from './session-card'
import type { SpawnGroup, SpawnPending } from './session-spawn'

/** Row tone for preview colour / status LED. */
export type ChatTone = 'waiting' | 'running' | 'done' | 'idle' | 'error'

/** the repository a row shows: its label, else the checkout's name */
export const rowRepoLabel = (
  row: Pick<SessionCard, 'repo' | 'repo_label' | 'repo_root' | 'cwd' | 'id'>,
) =>
  repoName(row) ||
  row.repo_root?.split('/').filter(Boolean).at(-1) ||
  row.cwd.split('/').filter(Boolean).at(-1) ||
  row.id.slice(0, 8)

export function chatTone(
  focus: Pick<
    SessionCard,
    | 'status'
    | 'running_kind'
    | 'waiting_kind'
    | 'ts'
    | 'restart_pending'
    | 'turn_failed'
    | 'background'
  >,
  _now = Date.now(),
): ChatTone {
  if (focus.restart_pending) return 'idle'
  if (focus.status === 'done') return focus.turn_failed ? 'error' : 'done'
  if (needsYou(focus)) return 'waiting'
  if (focus.status === 'running') return 'running'
  // the turn is over and read, but a Monitor it started still runs
  if (focus.background?.length) return 'running'
  return 'idle'
}

/**
 * Last-line preview for the IM list: the message alone — the avatar's corner
 * dot already says running / waiting / done / failed, so a state word shows
 * only when there is nothing else to say. Labels are caller-supplied so this
 * stays free of React / lingui (unit-tested).
 */
export function chatPreview(
  focus: Pick<
    SessionCard,
    | 'status'
    | 'running_kind'
    | 'waiting_kind'
    | 'ts'
    | 'last_prompt'
    | 'last_reply'
    | 'restart_pending'
    | 'turn_failed'
    | 'activity'
    | 'background'
  >,
  labels: {
    waiting: string
    needsConfirm: string
    done?: string
    failed?: string
    working: string
    empty: string
    restarting?: string
  },
  _now = Date.now(),
): string {
  const prompt = humanPrompt(focus.last_prompt)
  // the dot shows idle while a restart is pending: the words say it
  if (focus.restart_pending) return labels.restarting ?? 'Restarting…'
  const tone = chatTone(focus, _now)
  if (tone === 'waiting') return prompt || labels.needsConfirm
  // what the agent is doing now, else what it was asked
  if (tone === 'running' && focus.status === 'running')
    return focus.activity?.text || prompt || labels.working
  const finishedText = focus.last_reply || prompt
  if (tone === 'error') return finishedText || (labels.failed ?? '')
  if (tone === 'done') return finishedText || (labels.done ?? '')
  return finishedText || labels.empty
}

/** Local filter for the list search box. Every session of a multi-session
 * worktree matches, not just the focus — "codex" finds the row even while
 * the focus preview shows grok. */
export function chatMatchesQuery(
  chat: SessionChat,
  query: string,
  preview: string,
): boolean {
  const q = query.trim().toLowerCase()
  if (!q) return true
  const hay = [
    chat.title,
    chat.purpose,
    chat.repoLabel,
    ...(chat.spawn?.repos ?? []),
    ...(chat.spawn?.pending.map((member) => member.title) ?? []),
    preview,
    ...chat.sessions.flatMap((row) => [
      row.title,
      row.agent,
      row.agent_profile,
      row.name,
      row.last_prompt,
      row.last_reply,
      row.draft,
    ]),
  ]
    .filter(Boolean)
    .join('\n')
    .toLowerCase()
  return hay.includes(q)
}

export type SessionChat = {
  /** worktree path (primary checkout: repo_root / cwd); a session group
   *  spread over several checkouts: `group:<repo>:<name>` */
  key: string
  /** the checkouts the row holds: one, or a session group's members */
  worktrees: Array<string>
  title: string
  /** git branch description when the row is a workstation */
  purpose: string
  editable: boolean
  repoKey: string
  repoLabel: string
  /** sessions in this worktree (pane order kept for switcher) */
  sessions: Array<SessionCard>
  /** the session the row preview / open target uses */
  focus: SessionCard
  unread: number
  /** latest stable turn event among sessions in this worktree */
  activity: number
  /** a conversation's split group (docs/session-groups.md), by its own id:
   *  the members not started yet, and every repository it spans */
  spawn?: { id: string; pending: Array<SpawnPending>; repos: Array<string> }
}

export type ChatRepoGroup = {
  key: string
  label: string
  /** Absolute path of the git main checkout when known (for `repo.links`). */
  repoRoot?: string
  activity: number
  chats: Array<SessionChat>
}

/**
 * Where a row lives, on its bottom line (no repository sections): the
 * repository, plus the workstation's name when it has one, plus its session
 * group (the checkout's description: one agent per worktree, so a group is
 * several checkouts and only this label ties them together). A generated
 * session-<hex> checkout says nothing a person picked, so its name is left out.
 */
export function chatPlace(
  chat: Pick<
    SessionChat,
    'key' | 'worktrees' | 'repoLabel' | 'focus' | 'purpose' | 'spawn'
  >,
  /** false when the row's avatar already is the repository (repo-avatar) */
  withRepo = true,
) {
  const repos = chat.spawn?.repos ?? []
  const root = chat.focus.repo_root
  const base = chat.key.split('/').filter(Boolean).at(-1) ?? ''
  const station =
    !root ||
    chat.key === root ||
    chat.worktrees.length > 1 ||
    /^session-[0-9a-f]{16}$/.test(base)
      ? ''
      : workstationLabel(base)
  // one avatar cannot stand for several repositories: name them all
  const where =
    repos.length > 1
      ? repos.join(', ')
      : withRepo
        ? [chat.repoLabel, station].filter(Boolean).join('/')
        : station
  const group = chat.purpose.trim()
  return [where, group].filter(Boolean).join(' · ')
}

const chatTitle = (row: SessionCard, wtKey: string) => {
  const base = (row.worktree || row.cwd).split('/').filter(Boolean).at(-1) ?? ''
  if (!row.worktree || row.worktree === row.repo_root) {
    return repoName(row) || base || wtKey
  }
  return workstationLabel(base) || wtKey
}

/** which session a chat opens: terminal's primary pane → waiting → done → running → latest turn */
const orderAt = (row: SessionCard) => row.order_at ?? row.ts

export function resolveChatFocus(
  sessions: Array<SessionCard>,
): SessionCard | undefined {
  if (!sessions.length) return undefined
  const paneIndex = (row: SessionCard) =>
    row.pane_index ?? (row.tmux_pane ? 0 : Infinity)
  const byActivity = (a: SessionCard, b: SessionCard) =>
    orderAt(b) - orderAt(a) ||
    paneIndex(a) - paneIndex(b) ||
    a.id.localeCompare(b.id)
  const terminal = sessions
    .filter(
      (row) =>
        row.pane_role === 'primary' && !row.restart_pending && !row.detached,
    )
    .sort(byActivity)
  if (terminal[0]) return terminal[0]
  const waiting = sessions.filter(needsYou).sort(byActivity)
  if (waiting[0]) return waiting[0]
  const done = sessions.filter((row) => row.status === 'done').sort(byActivity)
  if (done[0]) return done[0]
  const running = sessions
    .filter((row) => row.status === 'running' && !row.restart_pending)
    .sort(byActivity)
  if (running[0]) return running[0]
  return [...sessions].sort(
    (a, b) =>
      Number(a.detached === true) - Number(b.detached === true) ||
      byActivity(a, b),
  )[0]
}

/**
 * Aggregate flat sessions into repo → chat rows in a fixed order (Discord
 * style): repos by name; rows by the host's `chat_order` (first seen in name
 * order, later ones last, then however they were dragged); panes in tmux
 * order. Status, turns and visits never reorder — a reload, another device
 * or a host restart paints the same list.
 */
export function buildChatGroups(
  rows: Array<SessionCard>,
  /** `chat_order` on the sessions reply: repo key → row keys (dragged / first seen) */
  chatOrder: Record<string, Array<string>> = {},
  /** split groups' members that are not sessions yet */
  spawnGroups: Array<SpawnGroup> = [],
): Array<ChatRepoGroup> {
  const repos = new Map<
    string,
    {
      label: string
      repoRoot?: string
      trees: Map<string, Array<SessionCard>>
    }
  >()
  for (const row of rows) {
    // Top-level ticket Manager Sessions live under 工单, not duplicated in 会话.
    if (row.ticket_id) continue
    const repoKey = row.repo_root || row.repo || row.cwd || row.id
    const repoLabel = rowRepoLabel(row)
    const wtKey = worktreeKey(row)
    let repo = repos.get(repoKey)
    if (!repo) {
      repo = { label: repoLabel, repoRoot: row.repo_root, trees: new Map() }
      repos.set(repoKey, repo)
    } else if (!repo.repoRoot && row.repo_root) {
      repo.repoRoot = row.repo_root
    }
    let list = repo.trees.get(wtKey)
    if (!list) {
      list = []
      repo.trees.set(wtKey, list)
    }
    list.push(row)
  }

  const paneIndex = (row: SessionCard) =>
    row.pane_index ?? (row.tmux_pane ? 0 : Infinity)

  const spawned = takeSpawnGroups(repos, spawnGroups)
  const groups: Array<ChatRepoGroup> = []
  for (const [repoKey, repo] of repos) {
    const chats: Array<SessionChat> = []
    for (const [wtKey, { sessions, worktrees, spawn }] of [
      ...joinSessionGroups(repoKey, repo.trees),
      ...(spawned.get(repoKey) ?? []),
    ]) {
      const ordered = [...sessions].sort(
        (a, b) =>
          (spawn ? spawnOrder(a) - spawnOrder(b) : 0) ||
          paneIndex(a) - paneIndex(b) ||
          a.id.localeCompare(b.id),
      )
      const focus = resolveChatFocus(ordered)
      if (!focus) continue
      const unread = ordered.filter(needsYou).length
      const activity = Math.max(...ordered.map(orderAt))
      chats.push({
        key: wtKey,
        worktrees,
        title: chatTitle(focus, wtKey),
        purpose:
          ordered.find((row) => row.worktree_description)
            ?.worktree_description ?? '',
        editable: isWorkstation(focus),
        repoKey,
        repoLabel: repo.label,
        sessions: ordered,
        focus,
        unread,
        activity,
        spawn,
      })
    }
    if (!chats.length) continue // its rows all moved to a group elsewhere
    // fixed: the host's order (seeded by name, new rows last, dragged by
    // hand); rows it has not answered for yet: the main checkout first, then
    // workstations by name. Status and turns never move a row.
    const saved = new Map(
      (chatOrder[repoKey] ?? []).map((key, index) => [key, index]),
    )
    // a session group ranks where its first-saved member did
    const rank = (chat: SessionChat) =>
      Math.min(
        saved.size,
        ...chat.worktrees.map((key) => saved.get(key) ?? saved.size),
      )
    const primary = (chat: SessionChat) => (chat.key === repo.repoRoot ? 0 : 1)
    chats.sort(
      (a, b) =>
        rank(a) - rank(b) ||
        primary(a) - primary(b) ||
        a.title.localeCompare(b.title) ||
        a.key.localeCompare(b.key),
    )
    groups.push({
      key: repoKey,
      label: repo.label,
      repoRoot: repo.repoRoot,
      activity: Math.max(0, ...chats.map((c) => c.activity)),
      chats,
    })
  }
  return groups.sort(
    (a, b) => a.label.localeCompare(b.label) || a.key.localeCompare(b.key),
  )
}

type JoinedRow = {
  sessions: Array<SessionCard>
  worktrees: Array<string>
  spawn?: SessionChat['spawn']
}

const treeName = (sessions: Array<SessionCard>) =>
  sessions
    .find((row) => row.worktree_description)
    ?.worktree_description?.trim() ?? ''

/** plan order; a session added to the group later comes last */
const spawnOrder = (row: SessionCard) =>
  row.spawn_group ? (row.spawn_order ?? 0) : Infinity

/**
 * A split group is its own id, whatever repositories its members run in:
 * their checkouts leave their repositories' rows and join into one. A
 * checkout added to it by hand (在此组新建会话) carries only the group's name,
 * so it follows a member of the same repository. A group down to one checkout
 * with nothing pending is that checkout's own row.
 */
function takeSpawnGroups(
  repos: Map<string, { trees: Map<string, Array<SessionCard>> }>,
  spawnGroups: Array<SpawnGroup>,
) {
  type Member = { repoKey: string; wtKey: string; rows: Array<SessionCard> }
  const members = new Map<string, Array<Member>>()
  for (const [repoKey, { trees }] of repos) {
    const named = new Map<string, string>()
    const idOf = (rows: Array<SessionCard>) =>
      rows.find((row) => row.spawn_group)?.spawn_group
    for (const rows of trees.values()) {
      const id = idOf(rows)
      if (id && treeName(rows)) named.set(treeName(rows), id)
    }
    for (const [wtKey, rows] of trees) {
      const id = idOf(rows) ?? named.get(treeName(rows))
      if (!id) continue
      members.set(id, [...(members.get(id) ?? []), { repoKey, wtKey, rows }])
    }
  }
  const out = new Map<string, Array<[string, JoinedRow]>>()
  for (const [id, list] of members) {
    const pending = spawnGroups.find((group) => group.id === id)?.pending ?? []
    if (list.length < 2 && !pending.length) continue
    // any repository will do, as long as every poll picks the same one
    list.sort((a, b) => a.wtKey.localeCompare(b.wtKey))
    for (const member of list)
      repos.get(member.repoKey)?.trees.delete(member.wtKey)
    const sessions = list.flatMap((member) => member.rows)
    const labels = [
      ...sessions.map(rowRepoLabel),
      ...pending.map((member) => member.repo_label),
    ]
    const home = list[0].repoKey
    out.set(home, [
      ...(out.get(home) ?? []),
      [
        `group:${id}`,
        {
          sessions,
          worktrees: list.map((member) => member.wtKey),
          spawn: {
            id,
            pending,
            repos: [...new Set(labels)].sort((a, b) => a.localeCompare(b)),
          },
        },
      ],
    ])
  }
  return out
}

/**
 * One agent per worktree: a session group is the checkouts whose branch
 * description matches, so they join into one row here (a group header with a
 * sub-row per session). A description held by one checkout is just its
 * purpose and keeps the worktree's own row.
 */
function joinSessionGroups(
  repoKey: string,
  trees: Map<string, Array<SessionCard>>,
) {
  const holders = new Map<string, number>()
  for (const sessions of trees.values()) {
    const name = treeName(sessions)
    if (name) holders.set(name, (holders.get(name) ?? 0) + 1)
  }
  const joined = new Map<string, JoinedRow>()
  for (const [wtKey, sessions] of trees) {
    const name = treeName(sessions)
    const key =
      name && (holders.get(name) ?? 0) > 1 ? `group:${repoKey}:${name}` : wtKey
    const entry = joined.get(key) ?? { sessions: [], worktrees: [] }
    entry.sessions.push(...sessions)
    entry.worktrees.push(wtKey)
    joined.set(key, entry)
  }
  return joined
}

/** flat chat order as the list paints them (j / k, default pick) */
export function flattenChats(groups: Array<ChatRepoGroup>): Array<SessionChat> {
  return groups.flatMap((repo) => repo.chats)
}

/** tab badge: how many chats actually wait on your input */
export function unreadChatCount(rows: Array<SessionCard>): number {
  const keys = new Set<string>()
  for (const row of rows) {
    if (row.ticket_id) continue
    if (needsYou(row)) keys.add(worktreeKey(row))
  }
  return keys.size
}
