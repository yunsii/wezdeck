# Remote sessions (remote web console → agent sessions)

Web owns session, worktree and attention controls; terminal clients provide
panes and input without business shortcuts or a status bar. This doc records
`wezdeck-host relay` reads and writes. Transport and pairing are in
[`remote-access.md`](./remote-access.md); UI and recovery are in
[`web-pwa.md`](./web-pwa.md) and [`session-search.md`](./session-search.md).

Repository agent defaults and their API contract are in
[`workspaces.md#managing-defaults`](./workspaces.md#managing-defaults).

## Codex chat messages and titles

The relay drops Codex-injected instructions and environment context from the
chat transcript per content item, using the item source in the rollout. For
older rollouts it recognizes the legacy context wrappers. The browser sends the
transcript revision with its pagination cursor. A stale Codex cursor receives
a full page and replaces the cached messages because filtering shifts indexes.
The relay logs a `session_cursor` revision reset without the message text.

The session list, header and metadata use Codex's latest saved
`thread_name` from `~/.codex/session_index.jsonl`, including automatic names
and manual renames. The relay caches the index until its file changes and
logs refreshes without recording the titles.

### Background auto-titling (all agents)

Moved to [`session-titles.md`](session-titles.md): the background auto-titler,
title precedence (manual name > auto-title > native), 恢复自动标题 and the
`session_title_auto` log.

When a provider starts a new rollout in the same pane without leaving the
attention hook's `cleared_to` marker, the relay follows the handoff by
matching the archived session to the live session on that pane. A web page
holding the old URL is redirected to the new session instead of continuing to
show its persisted transcript. The reverse also follows: Grok `/resume`
(SessionStart source `load`) and Claude `/resume` (source `resume`) run the
same `pane-evict` path, overwrite an earlier `cleared_to` on that pane, and
leave a stub for any phantom id that only existed as someone's `cleared_to`,
so a web page still on the fresh session switches back to the resumed one.
A Web session URL itself never moves: rows and URLs use the WezDeck
session id, and `/new`, `/clear`, restarts and pending ids only change its
current chat ([`session-identity.md`](./session-identity.md)). `replaced_by`
now corrects a legacy agent-id URL to its session; the list no longer carries
`redirects`. Malformed pane-less `entries` are ignored and logged once per
signature as `attention_anomaly`.
If the host reports that a session has ended without a replacement, its
detail route returns to the sessions list using a history replacement.
The page breaks redirect cycles: once it has left a session id by following,
it will not auto-navigate back to it (`canFollowSession`; client trace
`session-follow` with `skipped=cycle`). A session id still pinned on another
live agent pane is listed there and is not redirected away (two windows on
one worktree). An idle empty splash that only appeared as that pane's
`cleared_to` target is omitted from the list when the prior id is still
listed with visible chat (resume landed on the home screen while the
previous conversation still runs elsewhere).

After a cross-agent fresh respawn, an archived entry or late active hook from
a different known agent family no longer resurrects that transcript on the
pane. A valid `cleared_to` still produces the blank replacement card; unknown
families fail open so an unrecognized agent is not hidden. The same-family
check uses the managed profile when wrappers hide the real process name
(`python3` for Grok, `bash` for Agy).

When a completed Codex turn is acknowledged and its pane no longer runs
Codex, its archived or stale active entry remains in the local-mode session list for three
minutes unless a new session has taken over the same pane. A restored Claude window whose agent exited to a shell keeps its matching transcript as a read-only row (window name and recorded cwd must match); a stale active Claude row on a shell is also read-only and cannot accept writes. In local mode,
the detail page can read its transcript while the entry is in the attention
archive. The page reports that Web sending is unavailable. A Codex TUI can
still be open in another pane because hooks from a shared app-server can
inherit its original pane environment. Agy remains visible after a turn ends
while its managed pane's bash launcher still has an `agy` child process;
`pane_current_command` alone reports `bash`. The Web session list is one unified full-bleed Telegram-style IM rail across mobile and desktop:
one flat row per single-session worktree (session title only, no inline worktree description) — a worktree running several agent sessions gets a
foldable header plus left-rail-guided stable sub-rows
(`web/src/features/session-chat-group.tsx`): own avatar, tone, preview,
unread and direct link, so two busy agents no longer take turns repainting
one shared focus row and every session stays reachable; the header folds
back into a full group chat row keeping focus avatar, preview, time and unread count, remembered per worktree
(`session-collapse.ts`, localStorage best-effort). Waiting and done sessions auto-sync incrementally into the persisted query cache in the background (`web/src/features/session-autosync.ts`, traced as `session-autosync`) so opening them needs no click-time wait. `Alt+j` / `Alt+k` / `Alt+l` jumps likewise target every session, not just
each worktree's focus. Browser-local unsent composer text appears as a 草稿
marker on the second line of each session row and collapsed group, while the
status preview remains visible. The list is one list, then 已处理 folded
under it, each newest first by a time set once per event (the newer of
`inbox.event_at` and `order_at`; `inbox.handled_at`), so polls and reloads do
not reshuffle it; the host's `chat_order` is no longer read
([`web-pwa.md`](./web-pwa.md)). During WSL boot restore, Web keeps the last loaded list until tmux restoration finishes. Opening a chat
and transcript output do not reorder rows. Pinning was removed on 2026-12-03 (the inbox sections took over; `session.pin` and the card's `pinned_at` are gone). A pin or the `kept` marker saved before that still keeps an archived transcript as an ordinary read-only list row; explicitly archiving it removes the row. Tags and notes live on the WezDeck session in `sessions.json` ([`session-identity.md`](./session-identity.md)) and show on its current chat; a temporary session ID carries them to the real ID, and a new process started from the Web console carries them to the new conversation. The previous transcript remains available through session history. A `/new`, `/clear` or fresh restart in the pane starts the next chat of the same session, so its tags and note stay. Only undelivered outbox records follow the replacement; delivered ones stay with the chat that received them. The initiating device follows the new conversation, which reports `restart_pending` while its managed launcher starts. User tags: `session.tags.update {id,tags}` writes up to eight short labels and `session.follow_up.update {id,follow_up}` writes a 500-character note. Both fields return in every `sessions` card; each write preserves the other field under the session store's file lock. Row menus and 会话信息 pick a session's tags: the editor offers every tag already on another session (most used first, filtered by what is typed; a known tag typed in any case keeps its spelling) and shows each in its colour. Tags are managed from the list title bar's 🏷 panel (`session-tag-filter.tsx`): a row filters by its tag; its pencil (right-click / long-press on the row too) opens 编辑标签, a step inside the sheet (back arrow / system back return to the list without writing): name and colour are a draft saved together by 完成 — colour one of seven or none, `session.tag_color.update {tag,color}` (`""` resets), kept in `sessions.json` `tag_colors` and returned as `tag_colors` in every `sessions` reply — then the rename; delete is the page's last row and asks in place (取消 / 删除); `session.tag.manage {tag,action:rename|delete,to}` on every session (a rename onto a tag a session has merges them; the colour moves with it). The edit page's 显示在收件箱 switch acts at once like every switch (not a draft: as one, a flip then back dropped it) — `session.tag.manage {tag,action:inbox,inbox}`, kept in `sessions.json` `inbox_tags` and returned as `inbox_tags` in every `sessions` reply (it moves with a rename, drops with a delete); idle sessions carrying such a tag — or a follow-up note — wait in 收件箱's 待跟进 group ([`web-pwa.md`](./web-pwa.md) Session views). Logged `session_tag_color` / `session_tag_manage` with colour or counts only, never tag text. The panel's 系统 group lists the host's 可升级 / 升级失败 markers (the card's `upgrade`): filter only, not user tags. Removing a chip and saving removes that tag. 会话信息 shows and edits the full note. List rows show the first two tags and the top bar filters by a tag; the browser remembers that selection. Tags and notes follow temporary IDs and fresh restarts. Tagged or noted transcripts remain as read-only list rows after the agent pane and attention archive expire; explicitly archiving removes the row. The relay records only count/length and outcome, never tag or note text. Rows carry known brand avatars (including
[Antigravity's official icon](https://antigravity.google/press)) or a generic
Bot glyph for unknown agents. Avatar corners are fixed: **top-left** = one
colored turn-status dot (running / waiting / done / explicit error; idle empty),
**top-right** = unavailable-profile warning (reason on hover), **bottom-right** = backend / profile badge (Kimi, gateway, …). Completed and idle sessions preview the
latest agent reply from the current detail cache; until it is available they
show the human prompt. Markdown replies become single-line plain text (format
markers and link URLs are omitted) for both chat rows and sub-rows. Running
and waiting sessions retain the request and
status prefix. The cache is already warmed on completion and list previews
subscribe to its updates without fetching transcripts on every list poll;
focusing a session opens its preview. A newly created idle
session with no human prompt is never called `Replying…` merely because its
timestamp falls inside the recent-turn grace period, and it cannot become the
chat's running focus ahead of a real recent turn; list time is clock-today /
yesterday / weekday / date; a top search filters by title, purpose, preview,
and agent across **all** of a worktree's sessions, not only the focus;
purpose on the row is read-only (edit in 会话信息 via
`worktree.describe`); pane index still orders sessions inside a worktree.

Each `sessions` card reports `ts` with `time_source` and `order_at` with
`order_source`. Display time comes from a transcript turn, transcript mtime,
attention state, or tmux `window_activity`; active turns order by their start,
completed turns by attention completion, and archived cards by their live
timestamp. A card with no transcript uses its attention timestamp; only one
without either timestamp falls back to tmux window activity. A tmux window
can contain several sessions, so its activity cannot establish that a given
session received a message. The relay writes
`event=session_order` to `relay.log` when ordering or source changes, when a
fallback display time changes, and on the first observed mtime/window fallback.
Ordinary transcript output with stable ordering is omitted. Rows include
previous and current values, both sources, attention timestamp, status, id,
and pane; they contain no message text. The first observation after a relay
restart has no previous value, so it cannot establish what changed before
that restart.

Chat focus keeps waiting, unread-done and running sessions ahead of idle ones.
Between ordinary idle sessions in one worktree, the card whose tmux session has
an attached client wins over a newer detached conversation, so the session on
the terminal is the one the row opens; activity time breaks ties within each
group. `sessions` computes each card's `detached` flag with one batched
`list-sessions` read per tmux socket. A detached waiting / running session is
still real work and is never hidden by an attached blank pane.

## Session RPCs

Source: agent-attention `attention.json` (active and 50 recent rows), plus live
tmux `@wezterm_agent_session_id` pins when an older row was evicted. Pin recovery
requires a live agent; duplicate pins prefer debug/profile then stable key; it logs `session_discovery` and omits local `focus` until
attention exists; detail and sending still work. `wezdeck-host relay` answers:

For tracked Codex sessions, detail polls check the pane command with the write guard.
When Codex exits, `session` returns `read_only: true` with the transcript and
clears the live prompt; the list also clears stale live status. Read-only list
and detail location use the transcript's recorded cwd, since the exited pane
may return to a shell in another directory. Pane coordinates stay available
for recovery. A session with its transcript and original pinned shell exposes
`can_recover`; a message sent to it resumes it (below; the Web has no 恢复
button since 2026-12-12), and `session.restart {id, recover:true}` stays for API callers. The relay waits for a settled Codex TUI and rejects startup exits.
It logs `session_recover` with outcome and duration; a lock screen fails recovery and Web sends. Recovery is not Codex-only: any agent family with a transcript and its pinned shell qualifies, resumed with the pane's own profile (a Kimi window stays Kimi); a disabled profile stays read-only unless its window carries the grouped-debug marker. Cold restore leaves conversations dormant (`@wezdeck_dormant=1`, [workspaces](workspaces.md#behavior)); detail then also returns `dormant: true` (and `dormant_reason` when auto dormancy slept it). **Opening a dormant session does not resume it**: the page shows its history, 「休眠中（原因）。发消息时自动启动」 and a working composer (an exited agent's pane reads 「agent 已经退出。发消息时自动启动」); reading a detail is not activity. **A message resumes it** (`resumeDormantForSend`; every send entry — Web composer, deferred release, local CLI / session bridge — goes through `send`): when the send guard refuses the pane and it is resumable — dormant, or its agent exited and it shows `can_recover` (`resumablePaneFor`) — or a recovery of it is in flight, the relay runs the same recovery, waits for the agent to be ready, then pastes; text never reaches the stand-in shell. 会话操作's 新对话 and 切换会话 stay available on a resumable session too (`canActOn`; 终端按键 and 切换 Agent stay off, they would reach the shell): 新对话 is a `/new` send, so it resumes and then starts the next chat; `session.switch` runs the same resume on its source first (`session_recover trigger=send via="switch"`), then switches as from a live pane — until 2026-12-13 both were greyed out on a dormant page. Recoveries of one session are serialized; a caller that waited for an in-flight recovery continues on the resumed agent (a plain second recovery of a running agent is still refused). A failed resume fails the send with `the dormant session could not be resumed: …` and keeps the message in the outbox as `failed`, where 已发送 shows and resends it. Recovery clears the markers. **Archiving a dormant session** closes its pane and reclaims its checkout like a live one (`sessionDeleteTarget`: the pane is marked dormant, still pinned to that id, and runs no agent; the send guard is skipped since no agent will read input); `session_delete … dormant=true`. A session that moved panes before sleeping is followed to its dormant shell (`followMovedPins` falls back to dormant pins), otherwise its row kept a recycled `%N` in another tmux session and archive failed with `the session no longer owns its pane` (2026-12-12). Over the relay link `session.delete` waits up to 90 s like `worktree.recycle|remove` (`writeTimeoutMs`): reclaiming the checkout took 15.6 s, past the 10 s RPC cap, and the page showed an error for an archive that had succeeded. The closing `session_delete` row carries `duration_ms` and one `<step>_ms` per step (`phaseTimer`): `target` (find pane, lock), `guard`, `safety`, `panes`, `snapshot` (git status / diff / delivery), `kill`, then on reclaim `recheck`, `release_wait` (≤ 2 s for processes to leave the checkout), `reclaim_check`, `git_remove` (`worktree-task reclaim`); `needs_confirmation` rows carry the steps reached. Rows: `session_recover trigger=send|restart outcome=…`, `send_resumed|send_resume_failed`, `outbox_record status=failed`; the reply carries `resumed: true`. **Auto dormancy under resource pressure** (`session_auto_dormant.go`, active relay, every minute). Pressure tiers from the resource sample: *critical* — inotify ≥ 95 %, oom-guard memory `crit`, or memory PSI some avg10 ≥ 40 %; *tight* — inotify ≥ 80 %, memory `warn`, memory PSI ≥ 10 %, or 5-min load at its `crit` line (load alone never makes it critical: idle agents use little CPU); otherwise *ok*, nothing sleeps. Tight only sleeps sessions idle ≥ 2 h, critical ≥ 10 min. Idle time counts real interaction only: the agent's own turns and output (attention ts / order), sent messages, resumes on send, desk typing — not Web views. Candidates are scored `idle hours × (1 + inotify instances + RSS MiB / 256)` over the pane's process tree, best first (a long-idle agy with 7 instances before a just-idle claude). After each sleep inotify is re-measured and the tick stops when the tier drops; when memory / PSI / load set the tier (sampled by oom-guard, not per sleep) a tick sleeps one; at most 8 per tick. Sleeping respawns the pane as the login shell, keeping pin and role, with `@wezdeck_dormant=1`, `@wezdeck_dormant_reason` (e.g. `tight: inotify 110/128`) and `@wezdeck_dormant_at`. **The old agent must really exit** (`pane_reap.go`): `respawn-pane -k` only sends SIGHUP, which agy ignores, and `primary-pane-wrapper.sh` cannot run its HUP trap while it waits on the agent — on 2026-12-12 six wrapper+agy pairs survived a sleep on deleted ptys, still holding 63 inotify instances. So the relay snapshots the pane's processes before replacing it (descendants of `pane_pid` plus every process in the session it leads; start times guard against pid reuse; never a name match), and after the respawn sends SIGTERM to what is left, waits 3 s, sends SIGKILL, waits 1 s and re-checks. A sleep counts only when nothing is left; otherwise the dormant markers are removed and the tick logs `auto_dormant outcome=failed` with the survivors. Web restart / upgrade restart (`session-restart.sh`) and handoff (`session-handoff.sh`) reap the replaced agent the same way (a script that resumed in place, same `pane_pid`, is left alone; a survivor there is logged, the restart still succeeds). This also ends background processes the old agent left in its session, as closing its terminal would. Rows: `pane_reap via=auto_dormant|session_restart|session_handoff outcome=clean|terminated|killed|failed|not_replaced snapshot= termed= killed= left=`. When the relay becomes active it sweeps once for orphans an older relay left: a `primary-pane-wrapper.sh` on a deleted pty whose `TMUX` / `TMUX_PANE` name a pane now marked dormant and running another session; it ends that session's processes (`pane_reap via=orphan_sweep outcome=reaped|failed`), or only logs them (`outcome=logged`) with `WEZDECK_ORPHAN_REAP=0`. Hard protections: a tmux client attached, status other than idle/done, a pending question, a running tool or background task, unsettled outbox / deferred messages, or a pane without a transcript or with a disabled profile. No idle-timer dormancy. Thresholds (env, read each tick): `WEZDECK_AUTO_DORMANT_INOTIFY_TIGHT_PCT` (80), `_INOTIFY_CRIT_PCT` (95), `_PSI_TIGHT` (10), `_PSI_CRIT` (40), `_TIGHT_IDLE_MIN` (120), `_CRITICAL_IDLE_MIN` (10). Rows: `auto_dormant outcome=dormant|failed|no_candidate|tier_dropped|disabled` with session, agent, `tier`, `reasons`, `idle_min`, `score`, `inotify`, `rss_mib`. The resource page's 自动休眠 tile shows the current tier and causes and the last 20 sleeps with tier, idle time and score (`host.resources` `auto_dormant`). Off switch: `WEZDECK_AUTO_DORMANT=0` in `~/.config/shell-env.d/wezdeck-remote.env`, then restart the relay; the test stack sets it. Once the agent runs, the Web
composer returns; the browser traces the change as `session-sync`. A live pane marked `@wezdeck_debug_unavailable=1` also enters `sessions` from its current session pin when a failed first turn left no attention entry; ordinary stale pins stay hidden, and `session_debug_pin` logs this recovery once per membership change.

| Action | Kind | What it does |
| --- | --- | --- |
| `habit.weekly {period, include_markdown?}` | read | cached development-habit summary for this week, last week or 14 days; the full Markdown is returned only when requested |
| `habit.schedule.status` / `habit.schedule.update` / `habit.refresh`; `schedule.list` / `schedule.control` | read / write | edit habit refresh times; list WSL systemd timers, user crontab and fe1 tasks. Approved writes control user timers and cron entries; system and fe1 tasks are read-only. See [reminders](./reminders.md#view). |
| `sessions` | read | live entries whose pane still exists (an entry whose recorded pane no longer carries its pin — tmux restarted and renumbered panes, the agent resumed elsewhere — follows the pane that does, `followMovedPins`, one `session_discovery` `outcome=moved` row per change; it used to vanish while its detail read the other pane's profile, 2026-12-12), plus archived ones (`recent[]`, status `idle`) whose pane still runs an agent (`claude`/`codex`/`grok`/`grok.real`, or `python3` when the session is Grok under `grok-focus-filter.py` — otherwise archived Grok vanishes from 会话 until the next message); newest session id per pane; newest conversation first: the newest turn's own timestamp in the transcript (Claude `~/.claude/projects/*/<id>.jsonl` user / assistant lines, Codex `~/.codex/sessions/*/*/*/rollout-*-<id>.jsonl` user/assistant message or task completion; read from the file tail, cached by size — `remote_activity.go`), Grok uses message and turn events from `~/.grok/sessions/*/<id>/updates.jsonl` rather than transcript mtime (which changes on resume); not the mtime for Claude, which touches idle transcripts (mtime only, same size) long after the last turn and kept floating idle sessions such as fe1 to the top; status ts / tmux `window_activity` only when no transcript is found. Each card also carries tree fields for the session list: `repo` / `repo_label` (the terminal's display name through `WEZDECK_REPO_ALIASES`, read from the repo's `wezterm-x/local/shared.env` since the relay runs without that env — `repo_alias.go`; wezterm-config → wezdeck, also for the main checkout's worktree row) / `repo_root` / `worktree` (git family + this checkout; soft-fail without git) and optional tmux mount `tmux_session` / `tmux_pane` / `pane_index` / `pane_role` (`primary` when index≤1, else `secondary`) so the UI groups by path and ticket agents can join the same tree later; after `/new` / `/clear` an archived entry marked `cleared_to` by the SessionStart clear hook (`agent-attention/turn-lib.sh` `attention_mark_cleared`; not the pane pin, which is also set at launch and goes stale after `/resume`) is listed as that new session — idle, empty, sendable before its first prompt creates an entry — and `session` on the old id answers `replaced_by`, which the page follows (`useFollowReplacement`) — also for a pinned or tagged session, whose read-only replay of the old chat yields to the chat that took the pane, so `callWithSession` binds the new chat at once instead of showing 只读 until the next list poll; a composer message that starts with a slash command (`/new`, `/compact …`, not a path) is not queued as a message; for Claude, `/new` / `/clear` followed by text asks first (`namedClear`, `session-commands.tsx`): Claude names the new session with that text, carries the name across every later `/clear` and stops generating titles — the stray 「都支持了，那 /resume…」 name came from such a send; Claude records commands as `<command-name>` + `<local-command-stdout>` lines, which become one `role:system`, `kind:slash` message (text = the command line, body = its output, ANSI stripped — `claude_command.go`; the page draws a quiet row, `chat-command.tsx`); for Claude sessions the composer's 命令 panel sends `/compact`, `/new`, `/context`, `/usage`, `/model <alias>` and opens 恢复会话, which `session.history {id}` (read, `session_history.go`) fills with the project's earlier conversations (the transcript dir, or the pane cwd in Claude's encoding for a session with none yet; title, first human message, last turn, `open` when a pane runs it — not offered) and which sends `/resume <id>`; a bare `/resume` typed in the composer opens it too; the SessionStart `resume` hook evicts / pins / marks `cleared_to` like `clear`, so the page follows; without a transcript the reply's `agent` comes from the pane's command; while the entry waits on a `permission_prompt` the reply carries `permission` — the newest tool call with no result (`permission.go`: tool, full unclipped `summary`, risk `flags` such as `bypass-sandbox` / `daemon`, full `body` up to 64 KiB for commands / diffs / file writes / plans or indented JSON args for other tools, and `truncated` if capped; timeline rows stay clipped while the pending call keeps `rawInput` only until settled) — which the page shows as a card (`session-permission.tsx`: full wrapping summary, risk badges, scrollable `ToolBody`, copy + full-view Sheet, and full captured terminal disclosure) answering only with keys that hold whatever the dialog offers: 1 (or Enter for Agy) and Esc (No / keep planning); while Claude's composer under the dialog holds text (「Send or clear your message to answer」) the host refuses every key but Esc / Ctrl+C and returns that text (`composerBlocksAnswer`, `remote_writes.go`): a key would be typed into it instead — three taps once piled up as `111` and every answer timed out as 主机未确认 (2026-12-12) — and the page says so in words (`writeErrorText`); the middle options vary by tool and mode and stay at the terminal; agents without it keep the generic key strip; 我的 › 交互调试 (`/console/me/interactions`, a 我的 page: list beside / before the selected one, `#<id>` links to one) renders every such interaction from sample data with its source and keys, taps going to a log only; `visited` is when you last visited that worktree at the terminal (ms, from `access-ledger.json` — the `Alt+g` / `Alt+x` visit clock, `WEZDECK_ACCESS_LEDGER` overrides; `session_visits.go`): the web console keeps it as navigation history but orders chats by `order_at`; `title` is the agent display name when known (Claude: the newest `custom-title` — a `/rename`, which Claude re-appends every turn — else the last `ai-title`; Claude also carries the custom title across `/clear` / `/new` as the new transcript's first line and then stops generating titles; that inherited name is still the user's manual name and holds — auto-titling stays off — until 会话信息 › 恢复自动标题 releases it ([`session-titles.md`](session-titles.md)); Grok `summary.json` `generated_title`, including after TUI `/rename`); untitled cards (a new session before Claude names it, or one whose inherited title was dropped) show a muted 未命名会话 / Untitled session in the list, header, switcher and 恢复会话 — never the directory (the tree already groups by it) or the tmux window name (the main checkout's window is always `primary`). A message sent while Claude is mid-turn is stored as an `attachment` (`queued_command`, `origin.kind=human`) and shown as a user line; auto-continuations are not. Task notifications (`commandMode: task-notification` attachments while busy; a user line with `origin.kind: task-notification` when idle — the same notification queued and delivered shows once) show in the thread where they arrived as the terminal prints them — a quiet `role:system`, `kind:task` row, text = the `<summary>` (`Monitor event: "…"`, `Monitor "…" stream ended`, `Background command "…" completed (exit code 0)`), body = the `<event>` lines (`chat-command.tsx` `TaskEventRow`; 交互调试 › 后台任务通知). Titles and event lines wrap at arbitrary token boundaries inside a `minmax(0,1fr)` track, so a long hash or command cannot widen the phone thread — and also land on the call that started the task (`trackTask` / `taskNotification`, `agent_claude.go`): a Monitor's events become its result (newest 40) and it stays pending until its stream ends; a background Bash gets its end summary — the call's own result must start with `Monitor started (task …` / `Command running in background with ID: …` (a command merely quoting such a line is no task). A subagent's hand-back (since Claude Code's hand-back protocol the Agent `tool_result` is only a pointer) shows as that Agent call's result: `toolUseResult.handbackReport.text` for a foreground agent, the `peer` queued_command body (matched by `origin.from` = the call's `agentId`) for a background one (`agent_claude.go`). Tool calls carry `pending` until their result arrives, and `background` when the call asked for `run_in_background`; while a Claude session's newest call is a pending foreground `Bash` / `Agent` / `Task`, that call's own row offers 转到后台 pinned to its top-right, the command text flowing around it (an invisible same-size float reserves the corner, so later lines run the full width — `ToolRow`, `BackgroundSpace`, `canBackground` in `chat-tools.tsx`; `Disclosure` `aside`; 交互调试 › 转到后台 shows a short and a long command), which sends `C-b` (Claude Code's move-to-background key; `send-keys` bypasses tmux's `C-b` prefix, so one press — at the terminal it takes two); the click answers at once: the pill turns 已转到后台 (✓, not clickable again; `session-controls` `action=to-background` trace) until the call's result removes it, and a send the host did not take restores it (the write runner toasts why) — `foregroundCall` in `chat-thread.tsx`; the key panel keeps only Enter / Esc / Ctrl+C. Each `background` task carries what started it (`bg_detail.go`): the call's `tool`, `label` (description, else command), `command`, `started` and `at` (its message index — 跳到发起的调用) from the transcript (`trackTask`), and `tail`, the last 4 lines of `/tmp/claude-*/*/<session>/tasks/<id>.output` — else the same file under the project's other session dirs, since `/clear` rotates the id but the output stays under the one the process started with — (ANSI stripped, a `\r` progress bar keeps its last state); the header lists them as label · elapsed · newest output line, a row opening to the command and output (`session-background.tsx`; 交互调试 › 后台任务) — the hook's summary alone was `task:<id>`. The page's status under the composer (`session-statusbar.tsx`; 交互调试 › 底部状态栏 / git 改动频繁变化), two pill lines of essentials, one row each: the **agent line** — the model (`claude-opus-5-5` → Opus 5.5, in the agent's colour; the session list keeps the agent name) the execution mode, and the background tasks by kind, `shell N` / `monitor N`, each opening its list upward over the thread (opening it moves nothing), then effort and Fast — static settings come after the live count, which used to fold behind a phone's +N (2026-12-11); the **checkout line** — branch, git changes (a fixed-width tag: every segment always, zeros dimmed, two digits each, so churning counts move nothing) and `linked N` (`worktrees` but the main checkout, `git worktree list`, 30 s cache; a popover upward). The branch truncates first, the rest folds behind +N opening upward. context and account limits follow the background tasks in the agent row. The header shows alerts at 75% and above while their tags are folded; the agent row also shows the session's execution mode (`mode`, e.g. `Auto`, `Auto off`, `Accept edits`, `Plan`, `Full access` — Claude from its transcript `permissionMode`, Agy from in-session `<USER_SETTINGS_CHANGE>` → live CLI args `--dangerously-skip-permissions`/`--mode` → `~/.gemini/antigravity-cli/settings.json` `agentMode` → `default`) and 会话信息 lists it under State; `repo_label` the relay also sends is not shown on the web; WakaTime is in the top banner. The `session` reply also carries `git` (`git_status.go`): the pane cwd's working-tree status — staged / unstaged / untracked file counts (untracked per file), `upstream`, `ahead` / `behind` — from one `git status --porcelain=v2 --branch --untracked-files=all` cached 5 s per directory with an 800 ms cap (`git_status` log row when ≥300 ms or timed out); the header shows it beside the branch — the header and the list row share one tag line (`TagLine`, `session-tags.tsx`: one line first — a long branch (`.session-tag-fill`) truncates beside the others, which keep their size, and drops to a line of its own only when less than ~7rem is left; a truncated tag shows its whole text in a tip (tap / hover, a portalled popover — nothing in the line moves; none in list rows: the row is a link); the header keeps at most two lines (`maxLines`), the rest behind +N whose panel floats over the page with every tag whole, so the header's height never changes; 会话信息 renders the same tags without a limit; neutral tags on a translucent fill that reads the same on the deck and on a surface; 交互调试 › 会话标签) — as `+S ~U ?T ↑A ↓B` (nothing to commit: 「✓ 已同步」 in green with an upstream, 「✓ 无改动」 without one — a lone ✓ was too small to read), the same Git counts used by the Web status; tapping the tag (a button: Enter / Space, Esc closes) opens 「Git 状态」 as a full-window dialog (`Sheet` `fullscreen` `panes`, 2026-12-10: it was a right-edge drawer, whose slide read too big once it filled the window; now it rises in place like the 工单 diff), which reads `session.git {id}` (read, `session_git.go`, on open only, each git call capped at 1.5 s, a `session_git` log row per read; paths unquoted, `core.quotePath=false`, so a non-ASCII name reads as itself): branch → upstream and the counts in one sentence over one list (the 变更 / 提交 tabs folded into it 2026-12-10; it fills the drawer and scrolls inside): first the uncommitted files by state (conflict / staged / modified / untracked, at most 200), each state a folder tree (`git-file-tree.tsx`, VS Code's tree view: folders first then files by name, a single-folder chain one row such as `web/src/features`, a file row naming the file only; a folder row folds on tap or ← / →, kept across a phone's steps, traced `git-panel` `fold`), each file a button opening its diff (VS Code's source control: wide, the list sits left of the picked row's pane — the first file, else the first commit, until one is picked; ↑ ↓ / j k walk the visible rows, folders included, and a file or commit focused shows; on a phone a tapped row opens its pane as the dialog's next step, ‹ / the system back / Esc return a step). The diff is `session.git.diff {id, path, state}` (read, `session_git_diff.go`, when shown): staged `git diff --cached`, modified `git diff`, conflict `git diff HEAD` (plain hunks with the markers), untracked the file as all added; only a path the status lists in that state right now (and not a secret path) is read, so it never opens a file outside the changes; redacted and clipped (2000 lines / 256 KiB) like `collab.diff`, binary or special files say so; drawn as a file card (`GitFileCard`, `session-git-diff.tsx`: a head row — status, path, +/− — over `chat-diff.tsx`'s `ToolBody`), the same card a commit lists per file, so the two read alike; a `session_git_diff` log row (`state`, `outcome`, bytes, `+` / `-`, ms) and a `git-diff` trace (`state`, `add`, `del`, `binary`, `truncated`, `wide`) per read — then the commits: not pushed (`@{u}..HEAD`, accent) and not pulled (`HEAD..@{u}`, waiting colour; 20 each) first, then the 10 recent ones — each commit on two lines (the subject wrapping whole, up to three lines, then sha · author · time), a button opening the commit the same way a file opens its diff, beside a chevron that unfolds the commit's files as a folder tree under it, GitLens-style (→ / ← on the row too; each file opens its diff in that commit — `GitCommitFilePane`, the commit's sha · subject over the same file card — from the commit's one read, no request of its own; unfolded commits kept across a phone's steps, traced `git-panel` `expand`) (2026-12-10: wide beside the list, the first listed until one is picked, ↑ ↓ move; a phone step titled 提交 <sha>) — `session.git.commit {id, sha}` (read, `session_git_commit.go`; a short hex sha only, never a ref or flag): the whole message (redacted, 4000 chars), a file count with +/− and the files as a tree — one file picked, one diff shown, never every file's hunks at once (a phone's file opened there is one step deeper and steps back to the commit); the read carries each file (A / D / M, +/−, hunks; a merge against its first parent, `--diff-merges=first-parent`; at most 100 files, one 2000-line / 256 KiB budget across them, redacted, secret paths and binaries without hunks), drawn by `session-git-commit.tsx`, a `session_git_commit` log row and a `git-commit` trace (`files`, `add`, `del`, `truncated`, `wide`); a commit never changes, so its read is cached for the page's life; with nothing to commit the list starts at the commits (`session-git.tsx`; 交互调试 › git 状态面板). It also carries `reference` (`remote_reference.go`): a block for another agent — `[wezdeck 会话] <title>（<agent>）`, `session_id`, `transcript` path, `cwd` (+ branch), `tmux: -S <socket> -t <pane>（会话 …）` — which the web console's 复制引用 copies so an agent can read the conversation or drive the pane; a codex card carries `backend`, the gateway host its provider points at (the rollout's `session_meta.model_provider` looked up in `~/.codex/config.toml`'s `[model_providers.<id>] base_url`, re-read when the file changes; ids are case-sensitive, a built-in provider or an `openai.com` / `chatgpt.com` host is empty; only the host leaves the host, never keys — `codex_backend.go`) |
| `session {id, limit \| since \| before}` | read | which messages (`session_window.go`, reply `span` + `start`): `{limit}` the last N (default 60; first open, older pages), `{since: n}` from message n on — the poll (1 s while the agent works, 2.5 s idle), and at once on a push: each read registers its transcript with the process that answered it (`session_watch.go`), whose 100 ms stat loop over the registered files — and a 250 ms one over attention.json — sends `{t:"session.changed", data:{id}}` over the relay's client links (`id` `""` = a status change, any session) or `{"t":"session"}` on the local entry's `/events`; only the id travels, the page reads the change itself (`web/src/lib/session-push.ts`, `usePushedReads`), and a session no page asked about for 30 s drops out. Measured on the test stack (`session-push.cdp.test.ts`): an appended line shows in 20–110 ms, against 0.6–1.8 s on the idle poll; for Claude a running turn's reply also shows before its transcript line, which Claude Code writes only once the message is complete (25 short lines: the first waited 2 s): its `MessageDisplay` hook (`scripts/claude-hooks/message-stream.sh`, plain sh, ~3 ms; installed by `scripts/dev/agent-hooks.sh install --provider claude`) keeps each ~100 ms batch of completed lines in `~/.local/state/wezdeck/claude-stream/<session_id>.jsonl` (the index-0 batch starts the file over; `WEZDECK_CLAUDE_STREAM_DIR` overrides), the watcher watches that file too, and the reply carries `streaming {id, text}` — the newest message's lines — while the entry is running (a complete reply also for up to 10 s after: the Stop hook marks the turn done ~0.8 s before Claude writes its transcript line, and dropping it there made the bubble ink in again from the start), the file was written during this turn and the turn's newest assistant text does not start with them (`claude_stream.go`); the page draws it as the next message, where the transcript line will land, so the same bubble keeps inking in when it does instead of showing twice (`chat-streaming-reply.ts` `useDrawnThread`; the reveal holds on it until the line arrives) — the bubble shows 60–110 ms after a batch (`session-push.cdp`); it starts earlier at a tool call still pending within the 40 before n so its result lands — and `{before: s, limit}` the page before index s (加载更早). The page keeps one cache entry per session and merges by index (`web/src/lib/session-cache.ts`), so an idle poll is ~2 KB instead of the whole page (100–500 KB), and only the newest 300 messages per session go to IndexedDB. Below: the transcript (Claude, Grok, Codex or Agy format, same locations; Agy unwraps `<USER_REQUEST>`, surfaces `PLANNER_RESPONSE.thinking` as collapsible `role:system, kind:thought` rows, maps PascalCase tool args like `Path`/`StartLine`/`EndLine`, `CommandLine`/`toolSummary`, `Target`/`Replacement`, `Content`, `steps` into summaries/diffs/previews, pairs trailing `GENERIC` outputs back to their `tool_calls` in FIFO order, and surfaces a `permission` card (with parsed `options[]` including `Always allow` prefix rules and exact cursor-relative key sequences) when a pending tool call coincides with an Agy TUI confirmation prompt on screen — escalating status to `waiting` / `permission_prompt` across `sessions` (list, unread badge, `Alt+j`), `session`, and `meta`; every parsed interaction card (permission approval, Ask, plan review, generic keys) shares `prompt-action-state.tsx` for immediate `sending` → `waiting` loading feedback until the host poll settles or a write fails) parsed **incrementally** (only bytes appended since the last read; cached per file) into user / assistant text and tool calls with details — each row names what the call acts on (file, command, query; for Claude `Skill` / `TaskStop` / `SendMessage` the skill, task or recipient — `toolSummary`, so nothing needs a tap to identify), edits (any tool whose input has old/new strings) as a `-`/`+` diff — for Claude replaced, once the call returned, by the applied patch as unified hunks with line numbers (`toolUseResult.structuredPatch`, `tool_patch.go`, ≤160 lines; the web console numbers and syntax-colours them, `chat-diff.tsx` + `lib/highlight.ts`: shiki, JS regex engine, grammar per file extension loaded on first open), whole-file writes as a preview, question tools (Claude `AskUserQuestion`, Grok `ask_user_question`, Agy `ask_question`) as every question with its options, descriptions and option previews (`askToolBody`), commands in full (judged by input shape, so the three agents' tools count alike), plus each call's result matched by `tool_use_id` (clipped); returns the last `limit` (default 60) with `total` and `start` for paging; Claude context compaction (`type:system`, `subtype:compact_boundary`) becomes a `role:system`, `kind:compact` marker (`text` = `auto`/`manual`, `body` = the summary the agent continues from — the `isCompactSummary` user line is never shown as something the human typed), and for Claude the reply also carries `subagents` (`agent_subagents.go`: each Agent-tool / forked-skill subagent from `<session>/subagents/agent-<id>.meta.json` + `.jsonl` — name or description, type, background, `running`, or `stale` after 30 min of silence without finishing (kept 2 h), tool-call count, latest tool, start and last-activity time; running first, each group in launch order (sorted by last activity the rows swapped on every tool call), at most 8; finished ones are not listed — like Claude Code's own panel a subagent leaves when done, its report being the Agent call's result), which the session page shows above the composer (`session-subagents.tsx`); the reply adds `compacted_at` (index of the latest marker) and `compactions`: the web console draws a divider, pages 加载更早 back to the marker and goes further only on 查看压缩前的记录 (pre-compaction history stays in the file but is no longer the agent's context); 会话信息 shows 本页已加载 N / M and the compaction count; and `usage` (model, context = last reply's full input vs the model's `max_input_tokens` from `~/.claude/cache/model-catalog`, turns, output, cache-read share; one reply spanning several lines counts once); also the last 60 screen lines (`capture-pane`). While the entry is running or waiting the reply adds `turn_started` (ms, when the turn began — attention, "Turn progress" below) and `turn_output` (the turn's output tokens: each reply's usage, once per message id, written at or after `turn_started` — `turn_output.go`; lags the TUI by one reply), and `compact_started` while a context compaction runs (`running_kind=compacting`, from Claude's PreCompact hook — the transcript has no trace of it until it is done). The web console ticks the elapsed time itself on its working line (running light, one shape whether or not a tool call is out): 运行中… 4m 39s · ↓ 19.1k tokens, or 正在压缩上下文… 36s in amber. Nothing is read off the screen for this: the TUI's status line format is not a contract. For Grok, when `updates.jsonl` has an unanswered `ask_user_question`, also `elicitation.questions[]` (label/description; Claude options also carry `preview`, ≤4000 chars, shown under the option since the TUI draws it on the right) so the web console can render tappable options instead of guessing 1/2/3; `plan.awaiting_approval` + `plan.excerpt` (sibling `plan.md`, Markdown on the phone) only when `exit_plan_mode` review is open — not while plan mode is merely Active writing the file — so the web matches the TUI approval bar (`a`/`s`/`q`); Grok Ask / `plan.awaiting_approval` clear on `tool_call_update` settled statuses **or** a later `turn_completed` (Ctrl+C writes `stop_reason=cancelled` without `status=completed`), and `plan_mode.json` `awaiting_plan_approval=false` wins over a stale open `exit_plan_mode`; both `elicitation` and `plan.awaiting_approval` are emitted only while attention `status=waiting` (same gate as Claude `permission`) — after abort the page must not keep the card or Working… |
| `session.image` | read | transcript image original chunks (`remote_image.go`) |
| `session.file {id, path, line_start?, line_end?, raw?, offset?}` | read | inspect a text, Markdown, code or image file referenced by the session (`session_file.go`; images `session_file_image.go`: an SVG comes back as its redacted text, a PNG / JPEG / GIF / WebP up to 4 MB as `kind: image` with no content, its bytes then read with `raw: true` from `offset` in 48 KB chunks like `session.image`, each chunk resolved and checked again; the viewer draws either with `<img>`, so an SVG's scripts never run, and offers an SVG's source — `host-file-image.tsx`): allows regular UTF-8 files under the session's live cwd / git repo root, its own Agy brain dir (`~/.gemini/antigravity-cli/brain/<id>`), its own Grok session dir, or `~/.claude/plans/*.md`, and failing those any checkout (primary or linked worktree) of a repository in `repos` — never one rooted at `$HOME` or above (checked after `EvalSymlinks`; `~/` expands to home; refusing secret-like filenames and binaries, redacting API tokens / PEM keys, capped at 256 KiB; logs `session_file` with `scope=session|known_repo`). In `chat-markdown.tsx`, `rehypeHostFileLinks` rewrites valid `file://` links — and inline code that is exactly one `/abs` or `~/` file path, optional `:12` / `:12-20` / `#L12-L20` (`parseInlinePath`: a `/…` path needs an extension or a `/home/`, `/Users/`, `/root/` prefix so routes like `/api/v1/x` stay plain; a path with `…` / `...` is a placeholder and stays plain; fenced code untouched) — to `#wd-file:...` before sanitize/harden so clicks open the fullscreen `FileViewerSheet` (`host-file-sheet.tsx`, `Sheet fullscreen` with sticky top bar and full-height loading skeleton: `variant="document"` Markdown with heading hierarchy, Shiki fenced blocks via `doc-code-block.tsx`, responsive tables, sticky desktop TOC rail, fit-to-width Mermaid diagrams via `normalizeMermaidSvg` + optional `1:1` scroll, and nested file navigation; or Shiki-highlighted code scrolled to `#L10-L20`, plus quote-to-composer reply). Agy `write_file`/`edit_file` calls with `ArtifactMetadata.UserFacing=true` also emit a `role:system, kind:artifact` card (`agent_agy.go`, `ArtifactCard`, and `SessionDocumentsSection` in 会话信息) |
| `collab.run.chat {run, ticket?, limit?, since?, before?}` | read | parse any headless ticket run (child, Mode 3, research, verify) into `chatMessage[]` (`collab_chat.go`, logs `collab_run_chat`): prefers native CLI transcript via `findTranscript(session_id)`, falls back to `_data/<id>/runs/<run>.stream.jsonl` (Claude stream-json and Codex `--json`) and `.final.txt`, windowed via `sessionWindow`. Rendered inline in `TicketReading` with `ChatThread` (`ticket-run-chat.tsx`) |
| `collab.diff {id, child?}` | read | bounded, secret-redacted net git diff (`collab_diff.go`, logs `collab_diff`) across parent integration worktrees or child/single ticket worktrees vs `base_sha` (max 80 files, 240 lines/file, 512 KiB total). Opened from `TicketHeader` (`d` shortcut) in fullscreen `TicketDiffSheet` (`ticket-diff.tsx`, reusing `chat-diff.tsx` `ToolBody`, with per-file review notes bundled back to the ticket manager or worker). Ticket list (`tickets-view.tsx` / `ticket-list-groups.ts` / `ticket-keys.tsx`) defaults to 4 segments (`待处理 open` / `调研 research` / `已完结 ended` / `全部 all`; legacy stored `active`/`mine` fall back to `open`), groups `open` into 3 urgency tiers (`需你处理` / `执行中` / `待接手`) plus a collapsed >14-day stale strip, keeps `failed` actionable under `open`, ignores stale `running` on `closed`/`rejected` rows, folds `child` rows under `parent`, and hides internal draft research from top level. `ticket.close {id}` (write, `remote_writes.go`, in `TicketInfo`) runs `ticket close --id` with inline confirmation to archive non-terminal tickets |
| `collab.manager.chat {id, limit?, since?, before?}` / `ticket.manager.{start,park,send}` | read / write | top-level repo-neutral Ticket Manager Session (`skills/agent-collab/lib/manager.py`, workspace `~/.agent/tickets/workspaces/<id>/` with charter `AGENTS.md`, tmux `wezterm_collab_tickets`, `dead_ends.py` failure ledger injected into retries). `collab.manager.chat` reads live or parked history without archive expiry; `ticket.manager.send` auto-wakes parked managers; `sessions` cards carry `ticket_id` so Web «会话» deduplicates manager sessions while «工单» renders `TicketManagerPanel` (`ticket-manager-panel.tsx`), conversational/structured `NewTicketSheet` (`ticket-new.tsx`), per-child backend overrides on `ProposalCard` (`ticket-proposals.tsx` → `reply.backends` → `split.py --backends`), and `TicketDeliveryCard` (`ticket-delivery-card.tsx`) for integration verification & delivery confirmation |
| `session.skills {id}` | read | the skills the session's agent was actually given, for the composer's 能力 chip and `/` completion (`session_skills.go`; on demand — the `session` poll only carries `skills_rev`, count + names hash, and the page reads again when it changes). Never a directory scan (plugin and built-in skills are not on disk; each agent scans different roots): Claude — the transcript's `attachment.type=skill_listing` lines (initial replaces, a delta appends; names from the structured `names`, descriptions cut from `content` by `- name:` at a line start, empty if that text format changes; custom commands count, Claude merged them into skills); Codex — the rollout's developer message holding `### Available skills` (`- name: description (file: rN/…)`, `rN` roots expanded); Grok — `grok --cwd <dir> inspect --json` (cached 2 min per directory); Agy — scans `.agents/skills` (cwd + repo root), `~/.agents/skills`, `~/.gemini/config/skills`, and `~/.gemini/antigravity-cli/builtin/skills` `SKILL.md` frontmatter in precedence order (trigger `/`, plus Agy's built-in slash commands). Each entry gets `origin`: `wezdeck` (a platform row of `skills/manifest.tsv`) / `project` / `user` / `plugin` (`a:b`) / `builtin`; the reply adds `trigger` (`/`, Codex `$`). A `session_skills` log row per read (agent, n, ms). The web console (`session-skills.tsx`, `composer-complete.tsx`, matching in `skill-complete.ts`): 能力 N above the composer opens a sheet grouped by origin with search, a tap drafts `/name `; typing the trigger at the start or after a space opens the completion — Claude's own CLI commands (`/compact`, `/model` … not skills, listed in no transcript) first, then skills; ↑ ↓, Tab / Enter pick, Esc dismisses that token; 交互调试 › 能力与 / 补全 |
| `send {id,text,attachments}` | write | paste into the session's own TUI (`load-buffer` + `paste-buffer -p`, then Enter); refused, as is `key`, while the pane shows Claude's Bypass Permissions confirmation (`startup_blocker.go`, log `startup_blocker outcome=refused`): its preselected "No, exit" would take Enter and close the pane; new-session readiness fails on it too; `attachments` are uploaded file names, appended as a `[网页附件]` block of host paths (images numbered 图片1, 图片2 …). For Codex `/new`, select the current Git worktree in its chooser before acknowledging the write; the chooser text is matched across narrow-pane line breaks. Retrying after a selector timeout resumes an already open chooser without pasting `/new` into it; if the chooser is missing or stays open, report an error and log `selector_failed`. For Agy and Codex `/new` (same process; both allocate a real session id after the first prompt), unpin typed resume, archive any live row on that pane, and mark `cleared_to` a temporary `pending-<uuid>` id (returned as `session_id` and logged as `session_new_conv`). The web console switches to the blank session immediately and follows `pending-<uuid>` → real id on the first prompt while transferring queued bubbles (`transferPending`). Terminal `Ctrl+n` (`agent-ctrl-n.sh`) also uses the Codex chooser helper; `agent-session-resolve.sh` ignores `pending-*` / cleared rows so F5 never resurrects the discarded conversation |
| `upload {upload,seq,total,mime,data}` | write | one base64 chunk (≤ 64 KB decoded) of a web console attachment; the last chunk stores the file and answers its `name` |
| `key {id,key,interrupt?,steps?}` | write | Send an allowlisted terminal key. `steps` (instead of `key`): a whole answer to the agent's question tool (Claude `AskUserQuestion`, Grok `ask_user_question`, Agy `ask_question`) — the question card is a local form for every agent (picks, your own words in the agent's own-words row, a note on a Claude preview pick) and Submit compiles it into one key plan (`web/src/features/ask-keys.ts` `buildAskSteps`, per agent, after Orca's `buildAskAnswerKeys`); the host plays `{key}` and `{text}` (pasted, no Enter; line breaks become spaces, ≤2000 chars) 150 ms apart, ≤40 steps, only while the session is waiting, with keys checked against the session agent's dialog (Claude 1–5, Enter, Tab, Right, n; Grok 1–9, z, Enter, Escape, Right; Agy 1–9, Enter, Right — `agent_ask_answer.go`, log `pane_write action="ask_answer"`). The rules are TUI facts that move between CLI versions (Claude: a multi-select paste ticks its row and Enter unticks it, a note on preview row 1 needs focus moved away and back; Grok: z opens the answer field, Escape leaves it keeping the text; Agy: Escape on an earlier multi-select list drops typed text, so the card offers your own words there only on the last question): `web/tests/fixtures/ask-scenarios.json` pins them, the unit test checks the compiler against it, and `scripts/dev/ask-replay.py [--agent claude|grok|agy]` replays every scenario on the live CLIs (`claude --model haiku` with hooks off, `grok.real`, `agy -i`) — run it after an agent CLI upgrade. The Web Interrupt action sends `C-c` with `interrupt:true`. For Agy, Codex and Grok, the host checks for a new cancellation notice and returns whether the turn stopped. A confirmed interrupt clears a stale running state for that turn and appears as Turn interrupted above the composer. The next turn supersedes the marker. The relay logs confirmation and latency under `session_interrupt`. |
| `session.restart {id, fresh?, permission?}` | write | host upgrade restart (`fresh:false`), terminal/legacy `fresh:true`, and in-session permission switching from the Web status bar's mode pill (`permission:"auto"|"full-access"`, saving that repository's override for the current agent in `agent-profiles/<id>.json` `repo_permissions`, updating `sessions.json` `chat.Permission` + `PermissionAt`, and respawning the pane to resume the same conversation under the new mode); `session_restart.go` runs `scripts/runtime/session-restart.sh --pane <pane> --agent <agent> [--fresh] [--permission auto|full-access]` with `TMUX` set to the session's socket (`WEZDECK_SESSION_RESTART_CMD` overrides, the test stack records calls), under the same guards as `key` (listed session, live pane, desk-input hold). The script selects that pane, pins the tracked agent profile on a primary pane, then runs `tmux-reset refresh-current-window` (resume, keeping or overriding the pane's permission profile via `WEZDECK_PANE_PERMISSION_PROFILE`, including secondary panes; the completed log row carries `permission=`, and a `--permission` respawn resets any stale `running`/`waiting` entry to `idle`) or `agent-ctrl-n.sh --fresh` (`AGENT_CTRL_N_PRINT_OUTCOME=1` makes it print its outcome; the hotkey path stays silent) — only that pane is respawned. A successful restart marks an existing live attention entry (with a non-empty `tmux_pane`, never creating a pane-less shell) `restart_pending` before respawn and clears it once a non-fresh respawn completes, so the Web list/detail says 重启中 during the gap before SessionStart/pane-evict; then for `--fresh` the old entry is archived and marked `cleared_to` the new id, so the page immediately follows. A fresh Claude start is named up front: a UUID in the pane option `@wezdeck_fresh_session_id`, read once by `agent-resume.sh` into `claude --session-id`; Codex and Grok use a temporary `pending-<uuid>` id until their first prompt creates the real one. Logs: `session_restart` in relay.log, `web session restart invoked/completed` (outcome, duration) in runtime.log. `session.history {id}` reads verified same-worktree history (Claude profile directory, Codex rollout cwd, Grok encoded cwd, Agy same-pane recent), returning bounded first/recent user task excerpts or existing auto-title task history for a compact, distinguishable picker; `session.switch {id,target}` opens an already-running target or resumes archived history in a detached sibling pane. Once the target is ready, it closes an idle source pane so switching does not add a live session to the group; a running or waiting source stays open. A just-cleared blank Codex source is reused in place. Codex startup watches for delayed lock screens; failed starts remove the new pane or restore the blank source. Both the Windows Runtime allowlist and WSL local bridge dispatch accept this write. `session_switch` logs outcome and duration. |
| `session.handoff {id,to,note?,mode?}` | write | 会话操作 › 切换智能体 — one form (2026-12-10; it was mode cards, agent buttons, then a confirm repeating the modes): pick the agent (radio, first preselected), 接力 (brief + optional 补充说明) or 空白开始 (`mode:"switch"`, `--empty`: no brief, no first message), one button that names both (接力给 Grok / 空白切换到 Grok). It replaces this pane with `to` (`claude`/`codex`/`grok`), stick `@wezterm_window_agent_profile` so later F5 keeps it, cold-respawn via `scripts/runtime/session-handoff.sh`, paste a deterministic continuation brief from the source transcript (no recycle, no transcript migrate). Answers `{job}` (job carries `brief` + `session_id` when known); poll `session.handoff.job`. The page seeds a queued bubble from `brief` before the transcript poll. Same profile is refused (use 新开会话); `claude_kimi` / `claude_sub2api` may hand off to OAuth `claude` even though they share the Claude agent family. |
| `session.handoff.job {job}` | read | handoff job stage: starting → sending → done / failed; carries `from_id`, `to_agent`, `pane`, `worktree`, optional `session_id` (Claude targets) |
| `reply {id,text,continue}` | write | `ticket reply` with `TICKET_TRIGGER_SOURCE=mobile`. With `proposal` + `verdict` (`approve` / `reject`, `text` = the reason) it answers a fan-out split proposal instead: `ticket fanout approve --run` (children created, scheduler started) / `fanout reject` (`replyArgv`, `remote_writes.go`) — riding on `reply` keeps the Runtime's C# write allowlist unchanged. The ticket page shows pending `proposals` from `api show` as cards (`ticket-proposals.tsx`: four parts — 要解决什么 / 现状核对 (missing · partial · done with evidence) / 打算怎么做 (each child's `effect`, repo / scope / order) / 确认后会发生什么 (the computed `outcome`: workers, parallel, minutes, memory (no money), branch, no push, risks) — with contract and `assumed` under 技术细节, 确认并开始 / 驳回… with a required reason, Ctrl+Enter sends, Esc backs out) in place of the free-text reply box |
| `attach {id}` | write | `ticket attach --id` (skills/agent-collab/lib/attach.py): the ticket's agent conversation opens in a new window of the target repo's tmux session through `agent-launcher.sh` with `WEZDECK_RESUME_SESSION_ID`, and an open ticket is session-claimed so headless runs stop writing to it — the web console's 接管到 tmux |
| `sent.list {scope?, session?, repo_key?, status?, limit?, before?}` | read | host-persisted outbox of web-sent messages (`remote_outbox.go`, `~/.local/state/wezdeck/sent-messages.json`, 0600, flock + atomic rename, capped at 500 records / 30 days, `WEZDECK_SENT_MESSAGES` overrides): every non-command `send` and `session.new` initial prompt is recorded before `pasteToPane` with `client_op` dedup, raw text + bare attachment names, and reconciled against the session's transcript on `session` polls (`outbox` carries unsettled `pasting` / `pending` / `unconfirmed` / `failed` rows so queued/lost bubbles survive reloads and device switches; `pruneUploads` preserves pinned attachments). Logs `outbox_record` / `outbox_rebind` / `outbox_reconcile` / `outbox_action` (never message text). Web UI: `SentHistorySheet` (fixed-height scroll body + `keepPreviousData` across session/repo/all tabs, `←`/`→` tab switch, `h` or Composer `＋` › 已发送记录, `↑` in empty composer recalls latest, `转工单` turns any record or failed bubble into a ticket with 0-reupload screenshots) + `OutboxNotice` + `MessageComposer` / `MessagePayloadView` |
| `sent.action {op, id}` | write | `dismiss` / `confirm` / `delete` one host outbox record |
| `repos` | read | repositories a remote web console may create a session in: main checkouts of visited worktrees (access ledger) and of running sessions, newest visit first (`session_new.go`) |
| `repo.look.set {repo, text, color, icon, icon_mime?, icon_data?}` | write | 我的 › 仓库 › 头像 (`repo_look_write.go`): saves text (≤ 8) / `#rrggbb` colour into `wezterm-x/local/repos.json` under the checkout's name; `icon` `keep` / `auto` (drop the configured icon) / `text` (`"icon": "none"`: the name even where the repo ships an icon) / `upload` (base64 PNG / JPEG / SVG / WebP ≤ 2 MiB, must decode, kept 0600 in `~/.config/wezdeck/repo-icons/`); an empty entry is removed; `repos` rows carry `look` (with `icon_source` config / repo / text) |
| `repo.icon {hash}` | read | `{mime, data}` (base64) of a repository avatar icon named by a `sessions` reply's `repo_looks` (label → `{icon, text, color}`; `repo_look.go`): `wezterm-x/local/repos.json` first, else an icon the repo ships (maskable manifest icon, apple-touch, app icon, favicon.svg / logo; in the root, the usual web dirs, or any tracked app dir up to four levels down); PNG / JPEG shrink to 96 px, SVG / WebP pass under 64 KiB; looks cached 5 min per repo and by the config's mtime; log category `repo_look` (`source=config|repo:<path>|none`) |
| `repo.links {repo?, cwd?, refresh?}` | read | external links of a known repository / live checkout resolved by the host's `vscode-links` CLI (`repo_links.go`, same `VSCODE_LINKS_BIN` → `native/vscode-links/bin/vscode-links` → `PATH` order as `Ctrl+k l`, cached 60 s per checkout unless `refresh:true`, 4 s cap, http(s) URLs only, `repo_links` log row per read); opened from a session row's menu (仓库外链), the global banner's worktree-capacity warning, 会话信息 or key `l` (`repo-links.tsx`; 交互调试 › 仓库外链) |
| `agent.profiles` | read | registered profile ids, configured/model state, effective system `default`, `machine_default`, `system_override`, provider defaults (Claude JSON, Codex/Grok TOML, gateway env) and masked gateway key suffixes; never returns raw credentials or command strings (`agent_profiles.go`). For `claude_kimi`, also returns Claude Code `/status` parity fields from `kimi.env` (`base_url`, `effort_level`, `auto_compact_window`, per-tier / sub-agent model ids). `{quota: true}` (我的 › 智能体 only) adds each profile's `quota` — sources in [`workspaces.md#agent-list-and-quota`](workspaces.md#agent-list-and-quota) (`agent_quota.go`). `session.new` accepts an optional `agent_profile`; omission follows the repository or system default. |
| `agent.profile.configure {token, model}` | write | replace the Kimi profile's private `kimi.env` (mode 600, atomic rename) with the Kimi Code defaults (`https://api.kimi.ai/coding/`, `ANTHROPIC_API_KEY`, effort `high`, compact/max-context `262144` or `1048576` when the model id contains `[1m]`); one model across all Claude tiers; response and logs omit the key (`agent_profiles.go`) |
| `agent.profile.model {profile, model}` | write | set or clear a managed model override for Claude, Claude gateway, Codex, Grok or Agy; each profile has a private scalar file under `~/.config/wezdeck/agent-models/`, read by `agent-launcher.sh` on the next launch (`agent_profiles.go`) |
| `session.new.trust {job, confirm:true}` | write | after Agy's trust screen is observed in a newly created pane, a separately signed user action confirms only that pane's still-visible prompt; the first message is sent after the screen clears (`session_new.go`) |
| `session.new {repo, name, description, prompt}` | write | 新会话 by direction (`session_new.go`, `session_new_ready.go`; web UI is message-first with a place layer for repo/direction and a third layer for a new name + purpose): `name` an existing direction (as `workstations` lists it) with an idle slot → that slot is reused, `reuse-workstation --no-attach <slot>` (job `mode` `reuse`; a slot a running job is reusing is skipped); all its slots busy → one more parallel slot (`parallel`); else a new workstation (`new`) — both through `open-task-window --no-attach --description <description> -- <name>` in `repo` with `WEZDECK_FORCE_FRESH_SESSION=1` forwarded into the pane (so brand-new worktrees boot blank instead of `resume --last`; must be one of `repos`; name one line ≤ 60 with at least one ASCII letter or digit — it becomes the directory and `dev/<name>` branch; description one line ≤ 120, stored as the branch description; message 1–8000), then waits until the pane clears `agent-launcher.sh`'s `Loading …` banner and paints a settled TUI (or trust prompt) before pasting the first message. If the prompt stays unsubmitted in the bottom composer line, the host nudges `Enter` (`session_new_nudge`, never re-pasting text); if no attention session id registers in time, the job fails honestly (and stays visible in `creating_jobs` for 10 min from completion, while `done` jobs keep a 30 s grace from completion rather than start). Every `session.new` / grouped-start run emits one phase-timed `session_new` / `session_group_new` row (`worktree_ms`, `ready_ms`, `ready_reason`, `banner_seen`, `trust_ms`, `paste_ms`, `wait_id_ms`, `nudges`, `total_ms`, `pane`, `session_id`) plus `pane_write` in `relay.log`. Answers `{job}` at once — git fetch + agent start outlast an RPC. The message is required: a session is listed only from its first prompt's attention entry. `WEZDECK_SESSION_NEW_CMD` replaces open-task-window (test stack stand-in) |
| `workstations {repo}` | read | the repo's workstations grouped by direction (`workstations.go`): `{name, description, idle, visited, slots: [{path, name, branch, head, description, state, reason, visited}]}`, newest visit first; per-slot `description` is the value edited by `worktree.describe`, and `head` protects a later management write against stale selection. `state` is idle / running / waiting (attention) or dirty / undelivered / detached (`worktree-task idle`, no fetch — a just-merged tip may still read undelivered, the safe side; the reuse fetches and checks again) |
| `session.new {repo, new_group:true, prompt, agent_profile?}` | write | 新会话 shows the repository field first, followed by the problem to solve. The browser remembers the last repository; omitted agent follows the repository or system default. A new single session needs no name. The host allocates a fresh `session-<id>` worktree. Before creating it, the host counts all linked checkouts in that repository and refuses creation at `WEZDECK_REPO_WORKTREE_LIMIT` (default 64; primary excluded); the `sessions` reply warns earlier through `repo_capacity` (see [`workspaces.md`](workspaces.md)). The existing explicit-direction request remains available to older clients. |
| `session.new {anchor_session_id, prompt, agent_profile?, group_name?, debug_unavailable?}` | write | 在此组新建会话 keeps the group, not the directory (one agent session per worktree): the host cuts a new generated `session-*` checkout from the anchor's current commit (`session_group_checkout.go`), opens a fresh agent there in a detached sibling tmux window, then sends the first prompt through the existing creation job. Explicit selection of a disabled profile sends `debug_unavailable:true`: only this grouped launch bypasses its startup block, keeping the global disabled setting and showing its failure for diagnosis. Ordinary new sessions still reject disabled profiles. The source agent keeps running. When adding the first sibling, the Web form suggests a name from the source session and accepts an override. The host saves it as the new checkout's branch description, which is what makes it a member (a group = sessions whose checkouts share that description). |
| `session.delete {id, confirm:true, keep_worktree?, discard_worktree?, expected_head?, expected_status?}` | write | Archives a conversation from its row menu or 会话信息. A saved read-only history with no pane is removed from the list without touching another session in its worktree. For a live session, the first confirmation checks an eligible Web-generated `session-*` checkout before archiving: clean and delivered → archive, close its Agent pane and remove the checkout automatically; dirty, undelivered or unverified → return `needs_confirmation`, leaving the session open. A readable checkout includes path, reason, HEAD and a digest of tracked and untracked content; an unreadable one allows only keeping it. The second confirmation chooses `keep_worktree:true` (archive and retain) or `discard_worktree:true` with the reviewed HEAD/digest (recheck, archive and force-remove). A changed checkout refuses the discard before archiving; a change after pane close leaves the checkout and reports why. Other live sessions, panes or processes and unverified checkouts cannot be forced away. Older unmarked checkouts qualify only with the exact generated `session-<16 hex>` path and matching branch. The retained branch and transcript allow 30-day search and original-path restoration; the daily sweep still checks retained generated checkouts after 30 archived days. Named workstations are exempt. |
| `session.new.job {job}` | read | that job: `stage` creating → starting → waiting_trust → sending → done, or failed with `error`; `worktree`, `branch`, `repo_label`, `agent_profile`, `prompt`, `group_name`, `anchor_session_id`, `created_at` (kept an hour); active/recent-failed jobs also appear under `creating_jobs` on `sessions` |
| `worktree.describe {worktree, text}` | write | Edit a workstation purpose from the worktree detail or a session group. Save or Enter applies it; empty text clears it. Known primary checkouts use the current branch description. Linked workstations use `worktree-task describe`. Ticket and OpenClaw worktrees keep their own naming rules. The relay clears its description cache after a save. |
| `worktree.recycle {worktree, expected_head, confirm}` | write | After an explicit Web confirmation, recheck the selected managed workstation, HEAD, agent activity, fresh default branch, clean status and delivery. Then run `worktree-task recycle --require-delivered --no-clean-files --keep-temp-branches --fresh-agent -y`; this resets to the default tip and restarts its idle agent. Dirty, undelivered, stale or busy workstations are refused. |
| `worktree.remove {worktree, expected_head, confirm}` | write | Apply the same guards, then use the existing empty-worktree removal path, which refuses any process using the checkout. The worktree disappears; its branch and conversation history remain. Primary, ticket and OpenClaw worktrees are excluded. |
| `ticket.targets {session?}` | read | the ticket config's targets `[{key, path}]` (`$TICKETS_ROOT/config.yml`, the subset the CLI parses) plus optional `session_target` resolving the session's checkout/worktree to its configured target key |
| `ticket.draft {to, text, attachments?, session?, include_context?}` | write | single-shot host AI structuring (`ticket_draft.go` → `scripts/runtime/ticket-draft.sh` → `adversarial-review/lib/provider.sh`) returning `{title, summary, observed, assumed, suggested_to, provider}` for editable preview before creating / running a ticket |
| `ticket.new {mode?, from?, to, text?, attachments?, title?, summary?, observed?, assumed?, origin_session?, include_context?, run?}` | write | 新工单: supports single-repo (`from` defaults to `web`) and cross-repo tickets plus rich image attachments copied into `_data/<id>/attachments/` (served by `upload.get {name, ticket}` past 30-day upload pruning). `mode:"quick"` creates immediately (0-wait, preserves `## Original request` verbatim) and enriches `title`/`summary`/`observed`/`assumed` asynchronously via `ticket enrich`; `run:true` starts `ticket run --phase auto` in its own transient unit (`systemd-run --user --unit wezdeck-ticket-<id>`, `WEZDECK_TICKET_RUN_CMD` overrides) (`ticket_new.go`, `ticket_draft.go`) |
| `session.inbox {id \| ids (≤200), op, until?}` | write | 收件箱 state (`session_inbox.go`): `read`, `archive` (处理完; also clears snooze and star), `snooze` (`until` ms, future, ≤ 90 days; `0` cancels), `star`, `unstar`; `archive` with `recycle:true` on one id answers `recycle {pending, at} \| {reason}` and removes a clean, delivered generated checkout 10 s later via `session.delete` with `only_if_removable` (`session_inbox_recycle.go`, log `session_recycle`); `keep` cancels it. Stored in `sessions.json`, so every device and a reload agree |
| `clear {id}` | write | mark a session read — Ctrl+X in `Alt+/`: `attention-jump.sh --forget <id> --only-if-ts <ts>` archives the live entry into `recent[]` and nudges the counters; only a listed session, and only while its entry still has the ts just read (a fresh question is never swallowed). A relay with `WEZDECK_ATTENTION_FILE` clears there (`WEZDECK_ATTENTION_STATE_PATH`), never in the live state (`remote_clear.go`). The web console: a row's right-click / long-press menu → 标为已读 (beside 新一轮 and 复制引用), or the button in 会话信息 |
| `device.register` | read-ish | records a remote web console's public key as pending |

Guards on every write (`remote_writes.go`; signatures `remote_device_keys.go`): one writer — a tmux-hosted
session only ever receives a paste into its own TUI, never a second process
resuming the same session id; free text anytime, also mid-turn, for every
hosted agent: Claude Code queues it and schedules it itself, Grok queues a
follow-up that runs after the turn (`[ui].follow_up_behavior`, default
`queue`; it holds while background tasks / subagents block the turn), Codex
(0.166) steers the active turn with it; background tasks
(`running_kind=background`) are listed from `bg.tasks` on the web console; never
while a confirmation is pending; nothing while there was input at the
desk in the last 10 s (`client_activity` of the attached tmux clients: keys,
mouse, focus; it was 30 s, which blocked the web console for half a minute after
merely answering a prompt at the terminal) — the error says `retry in Ns` and the
web console counts down and resends by itself (up to 3 rounds); the
pane gets a 4 s `网页端发来一条消息` notice.

## Turn progress

The web console's working line (运行中… 4m 39s · ↓ 19.1k tokens / 正在压缩上下文… 36s) follows host status, not the TUI screen or deferred queue. Pending bubbles bridge only the first 15 s before host status arrives; then the host and bounded optimistic overlay own the turn state.

A user prompt after a confirmed interrupt (Claude, Codex, Grok, Agy) starts
a new turn even if the Stop hook was missed. The hook compares the pane's
interrupt marker with the previous turn under the attention state lock, so
later prompts queued in the new turn keep its start time. Agy has no
`UserPromptSubmit`, so its `PreInvocation` counts as the prompt signal, and
the Agy adapter's fresh-running fast path does not skip it while the marker
still names the current turn (before this, Agy showed 已中断 with no running
line until the next fully idle Stop).

- Attention fields (`scripts/runtime/agent-attention/turn-lib.sh`, hooks in `docs/agent-attention.md`): `turn_started` (ms) is set while an entry is `running` or `waiting`: the first `running` after `done`, after a background-only stretch (`running_kind=background`) or with no entry starts the turn now; later `running` / `waiting` upserts of the same turn (queued prompts, permission prompts) keep it; `done` drops it. `transition_to_running` keeps it from `waiting` and starts it from `done` / no entry; the background → turn-running promote starts it.
- `PreCompact → compacting` with `trigger: auto` on a **done** entry (Claude compacting a finished session on its own while idle) writes nothing: the session is not working again, so it never shows 进行中 (until 2026-12-10 it did). Otherwise it upserts `status=running`, `running_kind=compacting`, `compact_started` (ms) and `compact_from` (the status before: `running` for an auto compaction mid-turn, `done` / empty for a manual `/compact`); from `done` it also keeps the done's `ts` / `reason` as `compact_done`. `turn_started` follows the rule above (kept mid-turn).
- `SessionStart compact → compacted` goes back by `compact_from`: `running` / `waiting` → `running` (the turn goes on), `done` → the same done (`ts` / `reason` from `compact_done`, so no new unread or 已完成 push), empty → removed. A compaction that began **bg-running** (an idle compaction while a background shell runs: no turn, so no `Stop` follows) also keeps the tasks as `compact_bg` and comes back through the `Stop` background gate: still-open tasks return to `running_kind=background` with their `bg.tasks` (the header's background list), finished ones end in `done`. Before 2026-12-02 it came back as a plain turn, hiding the shell until the next `Stop`. Without a matching `compacting` it is a no-op. A tool call (`resolved`) while `running_kind=compacting` also ends it, keeping `turn_started`, in case the tool call comes before SessionStart.
- The relay passes `turn_started` / `compact_started` through and adds `turn_output` from the transcript ("session" above) plus `token_rate` (effective `tok/s`, optional pure decode `tok/s` and `ttft_ms`: OTel `status.json` primary via `wezdeck-host otel`, transcript step-window fallback via `turn_output.go` — see [`agent-token-rate.md`](./agent-token-rate.md)). The working line shows `… · 88.6 tok/s` when known (`~88.6 tok/s` when only the transcript fallback has it), and 会话信息 lists the full breakdown under Usage. Terminal badges treat `compacting` as plain running.

Sandbox test: `tests/hook-units/test_compaction_turn.sh` (in `scripts/dev/test-lua-units.sh`).

In the 会话 list a running row's second line is the agent's newest step, not
its prompt: the `sessions` reply carries `activity` (`role` assistant | tool,
one-line `text`, `tool`, `pending`) for running, writable sessions only
(`remote_session_activity.go`, the tail of the parsed transcript shared with
the detail page; a command's leading `cd … &&` is dropped, a path under the session's worktree reads relative to it and one under home from `~`, and a short first line ending in a colon — 「结果：」 — gives way to the line after it). Until the turn has
a step the prompt stands. The web rolls a changed step in (`session-activity-line.tsx`:
old and new line stand in one column that moves up a line as a whole, so
they never overlap or drift apart — two separately animated lines did, read as
a jolt; transform only, swapped at once under reduced motion); the reel opts out of its row's `AnimatePresence initial={false}` (rows on screen at the list's first render kept it for good and the reel started at its end, so the real list never rolled — only the demo did, 2026-12-03; `session-push.cdp` measures the slide frame by frame); a tool call reads as on the detail page, its name quiet.
交互调试 › 会话行状态 cycles a sample every 2 s. A first read of a long
transcript costs tens of ms (9 MB: 66 ms), then it is incremental.

## Local reads and writes

A browser on the host itself reads and writes sessions without pairing, like
tickets: the loopback entry ([`wezdeck-host local`](./architecture.md#posix-host)) answers
`GET /api/v1/remote/<action>?args=<json object>` (health capability
`remote.read`; `internal/localhttp/server.go`, fixed allowlist, args ≤ 4 KB)
through `dispatch` `remote.<action>`, which runs the relay's own read set
(`readRPC` in `relay.go`): `sessions`, `session`, `upload.get`, `sent.list`,
`repos`, `repo.links`, `ticket.targets`, `session.new.job`, `session.image`, `session.file`. Writes go the
same way as `POST /api/v1/remote/<action>` with a JSON object body
(capability `remote.write`; `send`, `key`, `reply`, `attach`, `upload`,
`sent.action`, `clear`, `session.new`, `ticket.draft`, `ticket.new`) into `runWrite`
(`remote_write.go`) — the very function the relay calls after
`verifyWrite`, so every guard inside the actions applies — with no device
key: the entry listens on loopback and answers only a loopback `Host`
(`127.0.0.1` / `localhost` / `[::1]` on its port; anything else 421 — a DNS
rebinding page sends no Origin on its same-origin GETs), 403 to an origin
outside its allowlist, and takes writes only with an `Origin` that is
allowlisted **and not loopback**: the production console writes, a local dev
server (`localhost:35790`, dedicated port away from common `3000`/`3001`) only
reads (`writeOriginAllowed`).
415 to a non-JSON body (a form post cannot write), 413/400 past the size cap
before the body is read (`256 KB` for `/api/v1/remote/*`, `64 KB` for
`/api/v1/actions/*`). HTTP `/api/v1/actions/*` enforces the same
`writeOriginAllowed` + JSON guards, exposes only `sessions/focus`,
`sessions/focus_window` and `vscode/focus_or_open`, rejects `code_command`, and
forwards to the Windows Runtime through the desktop adapter, which checks the
Origin again (clipboard, Chrome control, and window close remain
named-pipe-only for WezTerm). Writes run with an 85 s timeout (the page waits
80 s), so a slow `ticket.new` is not reported failed and retried into a
duplicate.
On the host, 会话信息 offers 在终端中打开 (key `o`): `POST
/api/v1/actions/sessions/focus` (capability `sessions.focus`). Runtime resolves
the live or archived `focus` row (`sessionFocus`) and starts the minimal
terminal client for its tmux pane; stale targets fall back to the legacy jump.
`session.new` avoids making such sessions: `open-task-window` run outside
tmux joins the repo's attached `wezterm_<workspace>_<label>_<hash>` session
(`provider_attached_family_session`, `tmux-agent.sh`) before falling back
to a detached `worktree_task_*` one. The 快捷键 list shows `o` only on this
computer. Over the remote link it is not offered. Trail: client trace
`session-focus`, then the entry's `desktop action` row (WSL `runtime.log`) and
the Runtime's dispatch and any fallback warning.

The Web shortcut opens an existing pane. Launcher errors reach the Web console, and
closing the terminal leaves tmux running. Terminal selection and rollback:
[`setup.md#on-demand-terminal-client`](./setup.md#on-demand-terminal-client).

Each write leaves `event=write via=local device=local` in `relay.log`
(`hostlog.Logf`). The web's `hostRead` / `hostWrite` try the local entry first
and fall back to the remote link
(`?remote=1` forces it); on the host 写入权限 reads 本机，已启用. Device
registration stays relay-only. Below it (`me-devices.tsx`) the host shows
two lists. 本机来源: every browser or script that used the entry since it
started, one row per Origin + User-Agent with last seen, requests, writes
that passed the checks (a refused one is not counted) and open `/events`
sockets — `GET /api/v1/clients` (capability `clients.read`,
`internal/localhttp/clients.go`, in memory, at most 50, the longest unseen
dropped); this browser is marked. 远程设备: the device store, read action
`devices`, with 批准 / 撤销 as writes `device.approve` / `device.revoke`
(撤销 takes a second tap). All three are local only: the bridge answers
`remote.devices` / `remote.device.*` (`remote_devices.go`: id, state, name,
info, added, last seen, never the public key; approve / revoke take the
store lock like `install-remote-relay.sh` and log `event=device_approve` /
`device_revoke via=local`), `readRPC` and the relay do not, so a paired
web console can neither list nor change the others. The relay re-reads the store
on every read and write, so a revoke cuts the device at once.

## Turn line

The foot of the thread is one row whose text changes (`chat-turn.tsx`): 运行中… with the elapsed time (and tokens) while the host says running;
the same at once after a send, timed from the send, before the host's next poll (optimistic) and while the prompt is in the transcript but
the hook has not flipped to running yet (≤ 2 min); 用时 36s · 13:42 完成 once the turn is over, from its prompt to its last line (the entry's
last change when the transcript has no times, Grok); nothing while a question waits on you. A turn that ends with background tasks still
running (`running_kind=background`, the reply's `background`) adds 「· 后台 N 个仍在运行 ›」 to its 完成 line, opening the same list as the
status bar's `shell N` (`turn-background`; 交互调试 › 后台任务) — 完成 alone read as "nothing runs" while the session stayed 运行中; an
overlay trigger (`aria-haspopup`) is not a call toggle to `chat-scroll.ts`, so opening it keeps the thread pinned (no 回到最新).
It used to appear only after the host said running and vanish at the end, so the thread jumped twice per turn.

## Read on the web (收件箱)

The 收件箱 is the host's record: each `sessions.json` entry carries `inbox`
(`session_inbox.go`; the write is `session.inbox` above), so every device and
a reload agree. A waiting / done / failed event puts a session in until 处理完,
a newer turn, or a snooze; a due snooze or a star keeps it in. A read or handled
`done` turn is reported as `idle` (judged by the event's own time, not the
transcript's: codex writes its last line a few ms after the done hook). The card's `inbox` also carries `event_at` and
`handled_at` (the later of 处理完 and 稍后): the list's sort times. An agent's own exit is no event: grok's exit hook writes `status=done reason=shutdown` when a sleep or restart kills it, which on 2026-12-12 put two slept sessions on top as unread; `agentShutdown` keeps it out of the inbox and `order_at`, the list shows it idle, and a stored `event_at` equal to that stamp is dropped. Card `ts` is the transcript's own newest turn (agy included, `transcript_turn`), so a sleep never moves it. A session on screen for 1.5 s sends `op:"read"`
(`useInboxRead`, `session-inbox.ts`); the agent's attention entry is left
alone (the old seen-ack via `clear` was removed on 2026-12-09). Signals:
`event=write action="session.inbox"` in `relay.log`, `session-inbox` in the
client trace.

Every shell child that writes attention state (clear, delete, restart,
handoff, switch) gets `WEZDECK_ATTENTION_STATE_PATH` = the file the host
reads (`attention.ScriptEnv`). The shell's own lookup goes through Windows
interop, which the systemd host services lack: once its 24 h path cache
expired it fell back to the WSL-local file, `--only-if-ts` never matched, and
every clear answered ok while the entry stayed `done` (2026-12-03). The
script now prints `forget=removed|skipped|failed`; the host answers a skip
as `skipped` and a missing outcome as an error, never as ok.

## Deferred Session Messages

Host queue storage, turn gating, actions, retry and diagnostics:
[`deferred-session-messages.md`](./deferred-session-messages.md).

## Attachments

Composer keys (`session-composer.tsx`): with a mouse and keyboard Enter
sends and Shift+Enter breaks the line; on a touch screen (`(hover: none) and
(pointer: coarse)`) Enter is a new line and the send button sends — a touch
keyboard has no Shift+Enter. Ctrl/⌘+Enter sends on both; an IME's Enter
(`isComposing`) only picks the candidate. Space anywhere else on the page
focuses the composer (`composer-keys.ts`). A new session with no messages yet
shows an empty state from structured data (`session-empty.tsx`): which agent
is ready, then its model and effort, directory, branch and session id from
the reply's session meta — a Grok's model and effort from its `summary.json`
(`grokSummaryModel`), since the transcript names a model only once a reply
exists. The pane's screen (blank rows folded) is only the fallback when the
agent itself is unknown: the raw screen of a fullscreen TUI was a status
line, forty blank rows and an input box. It still lands at the bottom
(`chat-scroll.ts` counts the loaded detail).

Reporting a problem from the web console (the toolbar above the composer,
`session-composer.tsx`): add up to 5 images with 图片 or by pasting a
screenshot into the focused input (text copied alongside an image still
pastes as text)
(thumbnails sit in the same row; the toolbar shows only on an approved device). Images are shrunk in the
browser (long edge ≤ 1600 px, JPEG 0.82, `lib/upload.ts`); every file goes up
as signed `upload` chunks of 36 KB (small enough for one DataChannel
message). If the relay changes mid-upload and loses its in-memory chunks,
the browser starts the whole upload again with a new ID; then `send` names
the stored files and the host appends

```
[网页附件]
- 图片1: ~/.local/state/wezdeck/remote-uploads/img-<ts>-<id>.jpg
- 图片2: …
```

so the agent can open them. Images are numbered in the order sent, and
each pick (or paste) leaves `[图片N]` at the caret, so the text says which
picture is which ("把 [图片1] 的按钮改成 [图片2] 那样"); removing an image
drops its token and renumbers the rest (`composer-images.ts`,
`composer-tokens.ts`). The picked files are kept with the draft, per
session, in IndexedDB (`wezdeck-draft-images`; the text is in
localStorage), so a reload brings back the pictures its `[图片N]` refer to. Thumbnails carry their 图片N, in the composer (a
tap on the number puts the token at the caret again, `composer-picked.tsx`)
and on the sent message, where each `[图片N]` in the text is a chip that
opens that picture (`chat-attachments.tsx`). In the composer a token is
one unit: Backspace / Delete next to it removes all of it, ← / → step over
it (`tokenKey`); the image stays (its × removes both). Not Claude Code's own `[Image #N]`: that numbering
runs per conversation at the terminal, and the same spelling could be read as
one of its pasted images; `图片N` is per message, mapped by the list
above. Host side (`remote_upload.go`): types limited to
JPEG / PNG / WebP / GIF / JSON and checked by magic bytes (JSON must parse),
8 MB per file, 6 attachments per message, `send` only resolves bare names
inside the uploads dir (`WEZDECK_REMOTE_UPLOADS` overrides it), half-done
uploads expire after 10 min, files older than 30 days are pruned on every
finished upload; one `event=upload` relay log row per stored file.

Viewing them (`features/image-viewer.tsx`): a composer thumbnail opens the
local pick full screen; in the conversation a `[网页附件]` (or older `[手机附件]`) image renders as a
thumbnail and opens the original. The sending page reuses the uploaded image bytes. The read
action `upload.get {name, offset}` (`remote_upload_get.go`, bare `img-*`
names inside the uploads dir only) answers `{mime, size, offset, data}`
chunks of 48 KB that the web console reassembles into a blob (`lib/upload-image.ts`,
cached per page, with small upload originals also cached in the browser for seven days), and the web console makes the thumbnail itself (createImageBitmap
+ canvas → a ≤720 px JPEG data URL, kept in the persisted query cache). The
host decodes nothing — a small PNG declaring a huge size cost it gigabytes,
and it had no webp decoder; a `thumb` field from an older page is ignored. The viewer fits the screen, its size button toggles actual size
(scroll to pan), tap / Esc / × close, ← / → step through a message's
images; the blurred thumbnail stands in until the original arrives. A
thumbnail that fails while the link is still coming up retries with backoff;
Only the host's "no longer on the host" shows 已过期, other failures show 重试
(tap reloads). Images embedded base64 in a Claude transcript — pasted at the
desk (`[Image #1]` + image block) or returned by a tool (Read of a .png,
browser screenshots) — become refs on the message (`images`:
`<line byte offset>.<nth image in that line>`, `agent_claude.go`) and are
read with `session.image {id, ref, offset}` (`remote_image.go`),
which re-reads that one line and answers like `upload.get`; tool images load
only once the call is opened.

## Repo tickets & quick AI capture

Repository follow-ups live directly in the `agent-collab` ticket store
(`~/.agent/tickets/`, replacing the legacy SQLite `todos` table). On the web
console, the session header's `Repo tickets` button (shortcut `t`,
`session-tickets.tsx`) lists open tickets targeting the current session's
repository (`ticket.targets {session}` resolves linked worktrees to their
target key), lets the user jump to a ticket or drop its reference + screenshots
into the composer (`MessageComposer`), and embeds `QuickTicketForm` at the
bottom — defaulting `to` to the current repo with 1-tap switching to any other
configured target repo. Free-text + pasted screenshots create immediately
(`mode:"quick"`, `## Original request` preserved verbatim, attachments copied to
`_data/<id>/attachments/`) while `ticket-draft.sh` structures title/assumptions
in the background; checking `Run now` or clicking `AI preview` runs `ticket.draft`
first for review. Sent records (`SentHistorySheet`) and failed/unconfirmed
bubbles (`PendingBubbles`) also offer 1-tap `To ticket` with zero re-upload.

## Diagnostics on demand

Use the diagnostic ID (`op_id`) to join browser `web-write` traces to
`event=write` and `event=pane_write` in `relay.log`. The pane row records
the target, tmux step, and elapsed time; `action=key` rows also name the key
(`key="Escape"`, `key="1"`, …) so a dialog a client dismissed is told apart
from one that closed on its own. On failure it includes a bounded
snapshot of attached client flags taken after the error.
At `stage=submit` the paste succeeded and Enter failed. The composer keeps
the draft and skips automatic retry. Check the terminal input before a
manual retry. At `stage=dispatched` tmux accepted the command, and the
outbox still waits for transcript confirmation.

After a send is acknowledged, the web console keeps its local message bubble
while the latest empty outbox comes from a detail request started before that
acknowledgment. A newer empty outbox can clear stale bubbles after a restart.
The `chat-render` trace records the number of visible pending bubbles. An idle agent with no matching transcript line leaves a pasted message unconfirmed because Agy can retain it in its input; the unconfirmed bubble and sent-history row require a second confirmation after checking terminal input, while a definite paste failure keeps direct retry.

No 诊断 button: the host pulls what it needs. `wezdeck-host diag [--wait 15]
[--reason TEXT] [--steps JSON | --steps-file F]` asks the running relay over
its control socket (`~/.local/state/wezdeck/relay.sock`, 0600;
`WEZDECK_RELAY_CONTROL` overrides; the active relay listens there again within 5 s if the path vanishes — `relay.log` `control_restored`) to push `{t:"diag.request"}` to every
web console seen in the last 3 min (DataChannel when open, else the DO by cid;
`relay_diag.go`). With `--steps` the web console first drives its own UI
(`lib/host-diag.ts`: `navigate` in-app paths, `back`, `click` by `text` or
`selector`, `scroll`, `wait`, `query` — read only: `selector` + `attrs` → up to ten elements' attributes, box and text, to check a fix on the person's own device and session — `watch` — read only: `then` (one other step, e.g. a `click` or `back`; `navigate` takes `replace: true` like the detail's own session switch) runs while every animation frame for `ms` (≤5 s) records what the rows matching `selector` show — last-opened mark, own fill, leaving copy, veil, the sliding block, the page transition, running animations — under `samples`, one line per change (steps alone are ~700 ms apart; built 2026-12-11 to catch a phone's row switch) — `reload` — run after the snapshot is sent, the
page reloads onto the newest deploy; `--reload` appends it, so after a
release `wezdeck-host diag --reload` puts every connected web console on the new
build — toast 即将刷新到新版本 · `<--reason>` first, then while a text field
with text has focus the reload waits for it to blur (≤ 1 min, `host-reload`
trace), and the new page says 已更新到新版本 once with the same reason
(`wezdeck.updated-from` / `wezdeck.updated-reason`, `pwa-boot.tsx`) (a build
older than this step ignores it: get it there once through 我的 › 应用 ›
检查更新 and the toast's 刷新); never a control inside a form or under
`[data-write]` — send, reply, take over, keys, options, rename), recording
each step's frames (count, fps, longest gap, gaps > 50 ms). The host's own browser (local mode: reads and writes through the local entry, no relay link) cannot be pushed to by the relay: while shown it polls `diag.pending` every 10 s (local entry → bridge `remote.diag.pending` → the relay's control socket `GET /diag/pending`, which also makes it a target for requests from then on; a page that polled in the last 15 s is counted like a relay client), and at once when the local entry nudges it — the entry long-polls the relay's `GET /diag/wait` (a request counter) and sends `{"t":"diag"}` on each open `/events` socket (`local_diag_watch.go`; `runtime.log` rows `diag nudge` / `diag watch lost|restored`, category `local_http`) and hands its chunks back through `diag.submit` (`POST /diag/submit`), so `diag` reaches the page the person is looking at on the desktop too. Each CLI answer carries its gist (`diagGist`): `build` vs `deployed` (`/build.json`; `current` false = the page has not reloaded onto the fix yet — do not ask for a retest), `page` and the step results without frames. It answers with
the snapshot as `diag.submit` chunks — accepted only for a live request id —
stored as `diagnostics-<ts>-<id>-<client>.json` in the uploads dir; the CLI
prints the paths. The web console toast always carries `--reason` when set
(已读取这个页面的诊断信息 · … / 调试中：… · … / 即将刷新到新版本 · …; client
trace `host-diag` / `host-reload`); relay log rows `diag_request` /
`diag_received` / `diag_done`.

The snapshot (`lib/client-trace.ts`) holds build id, page path (no hash: it
can carry the pairing token), user agent, standalone mode, screen / viewport
/ `visualViewport` / safe-area sizes, the scroller, link mode / path / RTT,
history index / length, View Transitions support, the session page's state
(`chat`: loaded window `start` / `shown` / `total` and `loadedUsers`, the
newest 15 user messages it holds), `renderedChat` — what is actually drawn,
read from the DOM (`chat-thread.tsx` marks each item `data-msg` = transcript
index + `data-role`, and the reveal cursor): `reveal` / `end`, every drawn
user index, the last 40 items with a 40-char snippet, pending bubbles — so a
"message missing on the web console" splits into never loaded (not in
`loadedUsers`) vs loaded but not drawn (not in `renderedChat.users`), checked
against the host transcript without asking the human to look;
the host's step results, and the last 300 page events (viewport, focus,
`chat-pin`, visibility, link changes, errors, `nav` / `nav-collapse`,
`nav-frames` for every page change, `longtask` ≥ 80 ms where supported). No
tokens, no message text.

## Account limits

The composer status bar shows 5-hour and 7-day account limits from the CLI's
own statusLine snapshot — no credentials or extra API calls:

- **Claude Code**: pipes `rate_limits.five_hour` / `seven_day` (`used_percentage`,
  `resets_at`) and `context_window` to its statusLine command on every refresh,
  which hands it in the background to `scripts/runtime/claude-statusline-tap.sh`:

  ```bash
  printf '%s' "$input" | bash "${WEZDECK_REPO:-$HOME/github/wezterm-config}/scripts/runtime/claude-statusline-tap.sh" >/dev/null 2>&1 &
  ```

  Snapshots land atomically at `~/.local/state/wezdeck/claude-status/<session_id>.json`
  (30-day prune; `WEZDECK_CLAUDE_STATUS_DIR` overrides).
- **Antigravity CLI (`agy`)**: `~/.gemini/antigravity-cli/settings.json` points
  `statusLine.command` at `bash /home/yuns/github/wezterm-config/scripts/runtime/agy-statusline.sh`,
  which renders model, mode, context %, and active quota group (`gemini-*` or
  `3p-*`) while tapping `scripts/runtime/agy-statusline-tap.sh` to
  `~/.local/state/wezdeck/agy-status/` (`<session_id>.json` plus `_account.json`
  so quotas arrive even before the first turn assigns a `conversation_id`;
  `WEZDECK_AGY_STATUS_DIR` overrides). `remote_limits.go` maps `remaining_fraction`
  → `used_percentage` and ignores epoch-0 `reset_in_seconds <= 0` windows.

Both adapters implement `limitsReader` (`remote_limits.go`): limits are
account-wide, so the newest snapshot (< 7 days) answers `account`, and a
session's own `context_window_size` overrides the model catalog (1M variants).
The status bar also shows effort and active Fast mode from Claude snapshots
(`effort.level`, `fast_mode`) or Codex rollouts. Grok reports effort via `summary.json`.

## Agent adapters and the session contract

Everything that differs between agent CLIs stays on the host, behind one
interface (`native/wezdeck-host/agent_adapter.go`); the relay, the transport
and the web page only see the shared contract. Each agent is one file —
`agent_claude.go`, `agent_grok.go`, `agent_codex.go`, `agent_agy.go` — implementing:

| Method | Does |
|---|---|
| `Name()` | agent id the web console sees (`claude` / `grok` / `codex` / `agy`) |
| `Locate(home, id)` | the session's transcript path, or `""` |
| `Feed(t, line)` | one transcript line → shared messages / usage |
| `Title(path)` | agent-generated or `/rename`'d title |
| `ToolKind(name, input)` | the shared kind of a tool call (below) |
| `Capabilities()` | declared features with no code here (usage source, account limits, mid-turn input, titles) |

Agy uses `~/.gemini/antigravity-cli/brain/<conversationId>/.system_generated/logs/transcript_full.jsonl` for user/assistant text, tool-call summaries and token usage. Its JSONL has no tool-result IDs, so the web console does not invent paired results; the Agy TUI remains the source for detailed tool output and permission prompts.

Optional parts, called through their interface (never `if agent == …`):
`askReader.PendingAsk(path, screen)` (the unanswered Ask),
`planReader` (`PendingPlan(path)`: plan state beside the thread;
`PlanTool()`: the tool whose permission prompt approves a plan, Claude's
`ExitPlanMode`), and `limitsReader` (`AccountLimits(model)` /
`ContextSize(sessionID)`). `ask_options` / `plan_review` / `account_limits`
are derived from them (`capabilitiesOf`), so 会话信息 cannot say 否 for a
feature that works.

A new agent is one more file plus an entry in `agentAdapters`.

**Contract** (the `session` reply; `v: 1`). Messages: `role` (`user` /
`assistant` / `tool`), `text`, `ts`; tool calls add `tool` (the agent's own
name, for display), **`kind`**, `body`, `result`, `file` / `added` /
`removed` (counted from the input's shape) and `pending`. Session: `usage`
(context, limit, output, cache), `account` (Claude limits), `elicitation`
(Ask questions) and the plan-review flag, `reference`, and
**`capabilities`**, and `meta` (`remote_meta.go`: everything the host
knows, grouped `session` / `location` / `transcript` / `state` as
`{name, rows: [{key, value}]}`, empty values left out — the web console's
会话信息 sheet):

| Field | Meaning | claude / grok / codex / agy |
|---|---|---|
| `ask_options` | structured questions with tappable options (derived: `askReader`); a question whose option carries a `preview` gets `has_preview`, because Claude then draws its side-by-side layout where a digit only moves the cursor; the card is a local form and how each layout is answered lives in one compiler (`ask-keys.ts` `buildAskSteps`, see `key` `steps` above) | ✓ / ✓ / – / ✓ |
| `plan_review` | a plan waiting for approve / revise / exit (derived: `planReader`) | ✓ / ✓ / – / – |
| `usage` | where context / spend comes from | `transcript` / `none` / `token_count` / `transcript` |
| `account_limits` | 5 h / 7 d limits from the status line (derived: `limitsReader`) | ✓ / – / – / ✓ |
| `mid_turn_input` | what a message sent mid-turn does | `queue` / `queue` / `steer` / `queue` |
| `title` | the agent names sessions, honours `/rename` | ✓ / ✓ / ✓ / ✓ |

For a Grok prompt with multiple questions, a single-choice digit confirms the
current question. For multiple choice, digits toggle options and Enter confirms
the current question. The Web card follows the terminal's question counter
when the host can read it.

Tool `kind`: `command`, `read`, `edit`, `write`, `search`, `task`, `todo`,
`web`, `ask`, `other` — from each adapter's name table, falling back to the
input's shape (edit pairs → edit, whole content → write, a command →
command, a file path → read), so an unknown tool still lands sensibly. The
web console's run digest (files changed, commands run, files read) counts kinds,
not names — Grok's `run_terminal_command` / `search_replace` / `read_file`
used to fall through a Claude-name filter and showed only a call count.

Versioning: changes are additive (new fields, new kind or capability
values); pages ignore what they do not know and fall back when a field is
missing (the digest maps Claude names when `kind` is absent). A change of
meaning bumps `v`. Writes are still per-agent keys today; the next step is
intents (`answer`, `approve`, `interrupt`) that each adapter turns into its
agent's keys, so the page never encodes an agent's key sequence.
