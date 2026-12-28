// One row of the host's `sessions` answer (native remote_session.go
// sessionCard): a live or archived agent session with its pane and the
// repo / worktree it runs in. Split out of console-sessions.tsx, which sits
// at the file-size limit; it re-exports the type for its importers.
import type { BgTask } from './session-background'

export type SessionCard = {
  /** WezDeck session id (`s_…`) once hostRead mapped it; else the agent id */
  id: string
  /** the session's current chat: the agent's own session id */
  chat_id?: string
  wd_session?: string
  /** the agent runs an older program than the installed one; the host
   * resumes the session once idle (agent_upgrade_restart.go) */
  upgrade?: AgentUpgrade
  tags?: string[]
  follow_up?: string
  agent: string
  name: string
  /** Auto or /rename title from Claude aiTitle / Grok summary. */
  title?: string
  window: string
  cwd: string
  branch: string
  status: string
  turn_failed?: boolean
  waiting_kind?: string
  last_prompt: string
  /** Client-only preview from the current detail cache. */
  last_reply?: string
  draft?: string
  ts: number
  /** Source of the displayed timestamp. */
  time_source?: string
  /** stable ordering time: turn start while active, completion after done */
  order_at?: number
  /** Source of the ordering timestamp. */
  order_source?: string
  transcript: boolean
  desk_idle_s: number
  running_kind?: string
  restart_pending?: boolean
  background?: Array<BgTask>
  /** Repo family label (git main checkout basename). */
  repo?: string
  /** repo through WEZDECK_REPO_ALIASES, as on the desk (wezterm-config → wezdeck) */
  repo_label?: string
  /** Absolute path of the git main checkout when known. */
  repo_root?: string
  /** Absolute path of this worktree (grouping key with repo_root). */
  worktree?: string
  /** The workstation's one-line purpose (git branch description). */
  worktree_description?: string
  /** the checkout was deleted or moved (host checkout_gone.go) */
  checkout_gone?: boolean
  tmux_session?: string
  /** no tmux client currently shows this session */
  detached?: boolean
  tmux_pane?: string
  pane_index?: number
  /** primary | secondary when mounted in tmux; absent for future ticket agents. */
  pane_role?: string
  /** last visit to this worktree at the desk (ms, access ledger behind Alt+g) */
  visited?: number
  /** managed profile on the pane (claude_kimi, …); avatar corner badge */
  agent_profile?: string
  /** the gateway host it talks to when its profile does not say so (codex
   *  via config.toml; codex_backend.go); empty for the official endpoint */
  backend?: string
  /** set when this session is a top-level ticket Manager Session (deduped from 会话 list) */
  ticket_id?: string
  /** a running agent's newest step (remote_session_activity.go): the list's
   * 进行中 row shows it in place of the prompt */
  activity?: SessionActivity
  /** 收件箱 state (host session_inbox.go): in it until handled, snoozed, or
   * superseded by a new turn of yours */
  inbox?: SessionInbox
  /** the group a conversation was split into (session-spawn.ts) */
  spawn_group?: string
  /** 0 (absent) the leading session, then the tasks in plan order */
  spawn_order?: number
}

export type SessionInbox = {
  in: boolean
  unread?: boolean
  starred?: boolean
  /** a snooze came due: back, marked 到期 */
  due?: boolean
  /** snoozed until then (ms): out of the inbox meanwhile */
  snooze_until?: number
  event_at?: number
  /** when you last put it away (处理完 / 稍后): the 已处理 order */
  handled_at?: number
  /** 置底: below the rest of the live list, whatever happens, until undone */
  sunk?: boolean
}

export type SessionActivity = {
  role: 'assistant' | 'tool'
  /** one line; a tool call reads "<tool> <target>" as on the detail page */
  text: string
  tool?: string
  pending?: boolean
  ts?: string
}

export type AgentUpgrade = {
  running?: string
  installed?: string
  reason: string
  failed?: string
}
