# Session identity (design)

Status: **approved design, phase 1 in progress** (see [Rollout](#rollout)); [`remote-sessions.md`](./remote-sessions.md) describes the
current behavior.

## Problem

Every piece of Web state is keyed by the agent's own session id: the Claude
transcript uuid, Codex thread id, Grok / Agy id, or a temporary
`pending-<uuid>`. That id changes on `/new`, `/clear`, a failed resume,
`session.restart` and the `pending-*` → real handoff. Each change needs its
own translation: `cleared_to`, `ReplacedFrom`, `replaced_by`, `redirects` (with
three suppression reasons), pin and annotation carry, outbox rebind, deferred
`stale` marking, Web `useFollowReplacement` / `useFollowSessionRedirect`,
`transferPending`, `transferSessionOptimistic`. About 44 non-test files (Go
≈20, shell ≈9, Web ≈15) take part.

A missing translation makes devices disagree. On 2026-12-01 a pinned Claude
session cleared with `/new` stayed read-only on the page while its successor
appeared as a separate untitled row (stopgap `carryClearedSavedState`).
Titles, the session catalog, deferred messages, drafts, push tags, and
query caches still do not migrate at all.

## Terms

| Term (UI) | Meaning | Identity |
|---|---|---|
| Repository (仓库) | A Git repository WezDeck manages, such as `wezterm-config` (shown as wezdeck). | repo root path |
| Worktree (工作树) | One checkout of a repository: the primary tree or a linked `session-*` / named workstation. It is where sessions run and where code changes land. | checkout path |
| Agent pane | The tmux pane running an agent CLI in a worktree. A session is bound to one pane at a time. | tmux socket + session + pane id (reusable, not stable) |
| Agent | The CLI running in the pane: Claude, Codex, Grok, Agy, Kimi, and others. | profile / family |
| **Session (会话)** | One row in the Web list and the unit the user works with. It owns order, pin, tags, follow-up note, manual title, outbox, drafts, push tags, unread state and the URL. | its first chat's id (WezDeck-owned from then on) |
| **Chat (聊天)** | One agent conversation inside a session. `/new`, `/clear`, resume, restart, upgrade or switching agent ends the current chat and starts the next one in the same session. | the agent's own session id (Claude transcript uuid, Codex thread id, …, or `pending-<uuid>` until assigned) |

Relationships:

- A repository has one or more worktrees.
- A worktree has one or more sessions. One is the default; parallel agent
  panes in one worktree (grouped rows) each hold their own session. A
  recycled workstation starts new sessions on the same path.
- A session has one or more chats in time order. Exactly one is current,
  and the others are read-only history.
- A chat belongs to exactly one session and maps to exactly one agent
  session id.

Example: worktree `session-485527415c075e60` holds one session. Its first
chat `023a0e62` investigated the fe1 tmux selection. `/new` started a second
chat, `ed19c73e`. The Web row, URL and pin belong to the session and stay
the same across that `/new`.

In this document **session** always means the WezDeck session. The agent's own
id is called the **agent session id** or **chat id**. Today's code and
[`remote-sessions.md`](./remote-sessions.md) use "session" for the agent
session id; the rename happens as the phases land.

## Model

- **Session**: one Web row; by default one per worktree (its primary agent
  pane), with parallel sessions only when a worktree runs several agent panes
  (today's grouped rows). WezDeck names it after its first chat (the agent session id that started it; a random `s_…` only when that name is taken), so a single-chat session keeps the id, URL and draft key it always had. Ordering,
  pin, tags, follow-up note, manual title, outbox, deferred messages, drafts,
  push tags, unread state and the Web URL are all keyed by it.
- **Chat**: one agent conversation inside a session, identified by the agent
  session id. A session holds an ordered chain of chats, and exactly one of them
  is current (the one its pane runs).
- `/new`, `/clear`, `/resume`, a resume restart, an upgrade restart,
  switching the pane to another agent (Claude ↔ Codex ↔ Kimi …), and the
  `pending-*` → real handoff **append a chat** (or rename the pending one in
  place). They never create or replace a session. Earlier chats stay readable
  inside the session; the row and the URL do not move.
- A new **session** starts from the Web's 新会话 (`session.new`), ticket
  attach (`接管到 tmux`), or an agent first seen in a pane with no bound
  session (started at the terminal). It ends when it is archived
  (`session.delete`) or its pane is gone and it ages out of the archive.

### Binding rule

A chat joins the session bound to its pane: `(tmux socket, tmux session,
pane id)`, regardless of agent family. One relay function makes this decision
(`bindChat(agentID, pane, reason)`), and every hook-, restart- and
discovery-path calls it:

| Event | Result |
|---|---|
| New agent id in a bound pane | append chat; reason from the hook (`clear`, `resume`, `restart`, `upgrade`, `handoff`), or `switch` when the family changed |
| `pending-<uuid>` resolved to the real id | rename that chat in place |
| Agent id already in some session's chain (resume elsewhere, tmux server restart renumbered panes) | rebind that session to the new pane |
| Unbound pane | new session |

## Storage and API

- Host file `~/.local/state/wezdeck/sessions.json`, written under the
  existing `lockPrivateStateFile` (the relay and the local `serve` process
  both write today). The host does not use SQLite. Each record: `id`,
  `created_at`, `archived_at`, `repo` / `worktree`, `pane` binding,
  `chats[] {agent_id, family, started_at, reason, permission}` (the
  session's agent is the current chat's family; `permission` is the mode the
  chat first ran with, which every resume keeps —
  [workspaces.md](./workspaces.md#permission-profiles)), `pinned_at` (a pin from before 2026-12-03, read only to keep its session listed), `tags`, `follow_up`,
  `title` (manual only), `order_at`. Also an index from agent id to session
  id.
- `session-pins.json` and `session-annotations.json` fold into this file.
  `session-titles.json` stays keyed by agent id (auto titles describe a
  chat); the card shows the manual title, else the current chat's auto title.
- `sessions` cards are keyed by session id and also carry `chat` (current agent
  id) and `chats` (count). `session {id, chat?}` defaults to the current chat. An
  earlier chat is read-only history, and writes always go to the current chat.
- Outbox records gain `session` and keep their agent id, because that id is
  what confirmation matches against the transcript.
- Removed after migration: `redirects`, `replaced_by`, `ReplacedFrom` listing,
  carry and rebind helpers, and the Web follow hooks. `cleared_to` stays only
  as hook input to `bindChat`.

## Compatibility

Per [`compatibility-policy.md`](./compatibility-policy.md): an agent id
still resolves through the index. `/console/sessions/<agent-id>` (bookmarks,
push notifications and `复制引用` blocks already sent) answers with the
session id and the page replaces its URL. The reference block adds a
`wezdeck_session:` line. Retire agent-id URLs after 30 days without hits,
counted with a `session_legacy_id` log row.

## Migration

The migration runs once at relay start, when `sessions.json` is absent:

1. Build sessions from `attention.json` entries and `recent`, and follow
   `cleared_to` chains into one session per chain.
2. Add the pinned or annotated transcripts that have no pane as archived
   sessions.
3. Move pins and annotations, and rewrite outbox and deferred records to
   session ids.
4. Leave the old files in place. Rollback means running the previous
   binary, which still reads them. Writes made after the migration are lost
   on rollback, and the release note says so.

The Web clears its persisted query cache once, because of a cache key
version bump. Drafts under `wezdeck.draft.<agent-id>` are moved on first read
through the id index.

## Phase 2: automatic upgrade restart

Today 重启会话 (`fresh:false`, resume) is how a session picks up a new
agent version. 新进程 (`fresh:true`) exists to escape the name Claude
carries across `/clear`. That inherited name now counts as manual, and
会话信息 › 恢复自动标题 hands it back to auto-titling, so the button is no
longer needed for that.
**Both buttons are removed from the Web.** Codex `recover` (`can_recover`)
stays because it is a separate failure path.

- **Running version**: Claude uses the transcript's `version`, and Codex the
  rollout `session_meta.cli_version`. Grok and Agy record no per-session
  version, so for them it is the process start time compared with the
  binary's mtime.
- **Installed version**: Claude via `readlink -f $(command -v claude)` →
  `versions/<ver>`, Codex from its npm `package.json`, and Grok / Agy from
  the binary mtime. Cache per family for 10 minutes.
- **Policy**: a session is restarted only when it is idle. Idle means no turn
  running, no background task, no pending permission, no unsettled outbox
  record, and no desk keyboard activity in its tmux session for 10 minutes.
  At most one restart runs at a time, through the existing
  `session-restart.sh` resume path. A failure shows the error on the row and
  that session is skipped until the relay restarts; only three failures in a
  row across sessions hold the whole rollout for an hour.
- **Permission**: the resume uses the mode the conversation actually ran
  with — the transcript's last recorded mode (`auto` / Claude
  `bypassPermissions` → `full-access`), or a newer explicit Web switch — and
  corrects the chat's stored permission to match. The pane's launch record is
  only the fallback (2026-12-03..11: two auto Claude chats recorded
  `full-access` by the 2026-12-01 bug were relaunched full-access at every
  upgrade, stopped at the Bypass Permissions confirmation, and each failure
  held every other session for an hour). If resume yields a new agent id, `bindChat` appends it as
  a chat with reason `upgrade`.
- **Invisible to the list**: a background restart must not change a row's
  status or order. The killed agent's exit Stop can land after
  `session-restart.sh` clears `restart_pending` (2026-12-02: three idle Grok
  rows turned 完成 and jumped to the top, the Stop 0.4 s late). The restart
  therefore also records `restart_ts`, and `attention_state_upsert` drops a
  `done` for an idle or done entry within 60 s of it
  (`ATTENTION_RESTART_EXIT_MS`; runtime.log `ignored restart exit stop`).
  A real turn passes through running, which rebuilds the entry without
  `restart_ts`. Test: `tests/hook-units/test_attention_restart_exit_stop.sh`.
- **Signals**: an `agent_upgrade` log row (`family`, `from`, `to`,
  `outcome`, `ms`), a 可升级 tag on rows still behind, and a summary in
  会话信息.

## Non-goals

- Changing what `/new` or `/clear` means inside the agent.
- Several panes in one session, or one session across worktrees.
- Cross-host sessions (OpenClaw `session-bridge` keeps its own ids).

## Rejected alternatives

- **Keep agent ids and add the missing migrations.** This is the status quo.
  Every new transition or new per-session state adds another migration, and
  a missed one is a silent multi-device inconsistency, so this does not
  converge.
- **Pane id as the session id.** tmux reuses pane ids and renumbers them
  when the server restarts, and a respawned pane keeps its id across
  unrelated sessions. Panes therefore work as a binding hint, but they are
  not stable as an identity.
- **Worktree path as the session id.** One session per worktree is the
  default, but a worktree can run several agent panes in parallel (grouped
  rows), and a recycled workstation reuses its path for unrelated work. The
  worktree is where a session lives, not what identifies it.

## Failure modes

- **Wrong bind**: any agent started in a bound pane joins its session, by
  design (one worktree, one session). Work meant to be separate starts from
  `session.new` or ticket attach, which always create a session and bind it
  explicitly before the agent starts.
- **Lost file**: a corrupt `sessions.json` falls back to rebuilding from
  attention, the same as the migration path, and the relay logs
  `sessions_rebuilt`.
- **Concurrent writers**: the relay and `serve` already share the file lock.
  Any new writer must take the same lock.
- **Upgrade restart racing a user**: the idle check runs again right before
  the respawn, and Web send waits on `restart_pending` as it does today.

## Verification

- Go table tests for `bindChat` (each row of the binding table) and for the
  migration over a fixture built from the 2026-12-01 state.
- The release lifecycle smoke gains three checks: after `/new` the row and
  URL stay the same and the pin stays; two clients see the same order and
  pins; an earlier chat is readable.
- Exit criteria: no `redirects` or follow code left in Web and host, zero
  `session_legacy_id` hits for 30 days, and `agent_upgrade` rows present
  for each family after an upgrade.

## Search

[`session-search.md`](./session-search.md) indexes each transcript (chat) as
its own result today. In this model a result is a session: a term matching
any of its chats' titles, task titles or requests hits the session. Opening
it lists all its chats in time order, and Resume continues the latest chat.
The catalog keeps indexing per transcript; results group by the agent id →
session index.

## Rollout

| Step | State | What it does |
|---|---|---|
| 1. Store and binding, shadow | landed 2026-12-01 | `session_store.go` keeps `sessions.json` (`WEZDECK_SESSIONS_FILE`; beside `WEZDECK_ATTENTION_FILE` for a test stack), migrates once from attention, and binds every listed chat through `bindChat`. Cards carry `wd_session`; nothing on the Web reads it yet. |
| 2. API on session ids | landed 2026-12-01 | Every read and write RPC accepts `s_…` where it takes an agent id (`resolveWDSessionArgs` in `readRPC`, `runWriteAction` and detail): it means the session's current chat, or `chat` when that chat belongs to the session. Detail adds `wd_session` and `chats[] {id, agent, started_at, reason, current}`, and `{id: s_…, chat}` opens an earlier chat read-only. Pins, the unpin history marker (`kept`), tags and notes moved onto sessions; the legacy files were imported once (`legacy_imported`) and are left in place for a rollback. Cards still use agent ids, so the deployed Web sees the same list. Outbox and deferred records stay on agent ids (step 4). |
| 3a. Web on session ids | landed 2026-12-01 | `web/src/lib/session-ids.ts` maps agent ids to session ids in every `hostRead` reply that carries them (list rows keep `chat_id`, detail, outbox, `sent.list`, new / open / handoff jobs, `creating_jobs`, `redirects.to`); `focus.session_id` stays the agent id for 在终端中打开. Rows, URLs, drafts (moved once from a chat key) and optimistic state key on the session id; the session title carries `data-session-id` and `data-chat-id`. A legacy agent-id URL moves to its session URL; a write reply naming the session's next chat no longer navigates; a detail whose `chat_id` changed is reread whole. Host side: sessions are named after their first chat (store v2 renamed the v1 random ids once); the RPC boundary (`readRPC`, `remote.session`, `runWriteAction` via `callWithSession`) resolves a session id, and when its recorded chat is gone because the pane moved on before a list poll bound the next chat, binds the pane's live chat and retries once (`session_bind outcome=refreshed`). Internal callers pass the chat they mean and are never resolved. An earlier chat live again in its pane (/resume) becomes current (`outcome=resumed`; `current` in the store). A detail of the recorded chat answering `replaced_by` binds the replacement and retries instead of sending the page to an agent-id URL. The page that started a /new or fresh restart keeps its session URL through the 30 s pending grace while the next chat is not listed yet. CDP test files each start with an empty store (`tests/session-store.setup.ts`, `WEZDECK_TEST_SESSIONS`): fixtures reuse agent ids across files. |
| 3b. Chat picker | dropped 2026-12-01 | Earlier chats stay reachable through 恢复会话 (`/resume`) and search; `{id, chat}` remains in the API if a picker is ever wanted. |
| 4. Cleanup | landed 2026-12-01 | The list's `redirects` (host projection, `session_redirect_suppressed`, Web `useFollowSessionRedirect` / `isConsistentListRedirect`) are removed; `replaced_by` stays for legacy agent-id URLs. One session holds one running chat: a new chat whose target session's current chat still runs in another pane starts its own session, and chats chained before anything was known to run (first-run migration) are split (`session_bind outcome=split`). Deferred at the time: outbox / deferred records and per-chat search (rows 5 and 6). |
| 5. Outbox and deferred on sessions | landed 2026-12-01 | `sent.list` for a session spans all its chats (`sessionChatSet`). A bind that changes a session's current chat (appended, renamed, resumed) moves its open deferred messages onto that chat (`carryDeferredToChat`, `deferred_rebind`); a queued one becomes `waiting_review` (a message may depend on the earlier chat), a pending → real rename keeps status. Detail shows a session's earlier-chat items as its own, never stale. The Web maps `deferred[].session_id` too. |
| 6. Search per session | landed 2026-12-01 | `session.search` keeps one result per session (`groupSearchBySession`): its best-ranked chat, `session` and `chats`, open when any chat runs. The Web opens `item.session`; a resumed chat is matched by session id, fixing a 35 s false timeout when the job reply was already mapped to the session. |
| 7a. Upgrade detection, shadow | landed 2026-12-01 | `agent_upgrade.go`: a live card whose agent program was replaced after the process started carries `upgrade {running, installed, reason}` — `deleted` (the running exe was unlinked), `version` (Claude runs a `versions/<v>` other than `~/.local/bin/claude`; `WEZDECK_CLAUDE_BIN` overrides), `replaced` (program file newer than the process, e.g. Codex `@openai/codex/package.json`, Grok, Agy), `otel` (2026-12-02: the collector is up but the agent started without OTel — see [`agent-token-rate.md`](./agent-token-rate.md); restarted once per session). Checked at most every 30 s per pane; one `agent_upgrade outcome=detected` row per session and installed version. No restart yet. |
| 7b. Upgrade restart | landed 2026-12-01 | `agent_upgrade_restart.go` (active relay's background tasks; `WEZDECK_AGENT_UPGRADE=0` disables, the test stack sets it; `WEZDECK_AGENT_UPGRADE_INTERVAL_S`, default 60): each tick resumes (`session.restart` without `fresh`) the longest-idle behind session — status idle/done, no prompt, background task, pending startup, unsettled outbox or open deferred message, no activity and no desk typing for 10 min. One per tick; a failure shows as `upgrade.failed` on the row and skips that session; three failures in a row hold the rollout for an hour (2026-12-11). The resume keeps the transcript's permission (`WEZDECK_RESTART_KEEP_PERMISSION`, `session-restart.sh` logs `permission_source=relay`). Rows: `agent_upgrade outcome=restarted|restart_failed|disabled` with family, versions, `permission=<mode>/<transcript|switch|pane>`, ms, and on failure `streak` / `hold`. Fixes 2026-12-02: the restart keeps the permission the pane ran with (`@wezdeck_agent_permission_profile`, recorded by `agent-launcher.sh`; for older panes read from the Claude / Codex arguments) instead of the workspace map — a map `full-access` had turned auto Claude sessions into ones stopped at the Bypass Permissions confirmation, whose preselected "No, exit" the next Web send confirmed, closing the pane. A restart is watched for 15 s (`waitRestartSettled`): a closed pane or that dialog counts as `restart_failed`. Process start times come from `/proc/uptime` per read, not a boot time cached at relay start, which went stale after a WSL clock jump and restarted one fresh pane every minute as `replaced`. |
| 7c. Web without restart buttons | landed 2026-12-01 | 会话操作 keeps 新对话 (`/new`, Ctrl/⌘+N); 重启会话 / 新进程 and `Alt+R`, `Alt+F5`, `Ctrl/⌘+Shift+N` are gone (Codex `recover` stays). A row whose agent is behind shows 可升级 (versions in its tip), or 升级失败 with the error after a failed restart (`session-upgrade-tag`). Go tests write relay rows to a temp `WEZDECK_RELAY_LOG_DIR`, so fixture sessions no longer show up in the operator's relay.log. |

Signals: `session_store outcome=migrated|rebuilt|lock_failed|save_failed`
and one `session_bind` row per change (`outcome=created|appended|renamed|rebound`,
`session`, `chat`, `prev`, `family`, `reason`, `pane`). A poll that changes
nothing writes neither the file nor a row.

## Decisions

- Upgrade restart runs whenever a session is idle (the policy above); no
  time-of-day window (2026-12-01).
- Search results are grouped per session, every chat stays searchable
  (2026-12-01).
- Switching the pane to another agent appends a chat; one worktree, one
  session by default (2026-12-01).
