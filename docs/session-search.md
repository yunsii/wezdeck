# Global session search

The session list's search entry and `/` / `Alt+/` open the same search sheet.
The phone uses a full-screen sheet; the desktop uses a wide dialog. With no
query it shows recent conversations. Search spans existing Git worktrees and
archived, automatically created checkouts that can be restored from their
retained branches. It is not limited to the current tmux server or repository.
The session list underneath does not reorder or filter.

The sheet holds still while you type: the desktop dialog has one height
(`min(85dvh, 46rem)`), the row under the box is always there, and the last
results stay until the next ones land (no skeleton between two letters). The
letters of an unfinished IME word do not search. A query typed again within
30 minutes shows its rows at once and refreshes under them.

With an empty box, 最近搜索 comes above the recent conversations: the last
eight searches of this device (localStorage; a keyword search counts once a
result was opened or Enter pressed), agent searches with how they stand.
Picking one repeats it, or shows the agent's answer; 清除 keeps only searches
still running.

## Scope

`session.search {q,offset,limit}` matches case-insensitive terms across the
session title, every recorded task title, bounded first/recent user requests,
agent/profile, repository/worktree and session ID. A term also matches a
repository by its other names — the ticket targets' `aliases` in
`~/.agent/tickets/config.yml`, so `pollo` finds `ai-video-collection`.
Every term must occur in one of those fields; title and task hits rank above
paths. When no conversation holds every term of a multi-word query, the
search falls back to the ones holding most of them (reply `partial: true`,
the sheet says 部分匹配; logged `session_catalog outcome=search partial=…`). Transcript message
bodies, tool output and attachments are not indexed. This is global metadata
search, not full-text conversation search.

Results are grouped per WezDeck session ([`session-identity.md`](./session-identity.md)):
one row per session, at its best-matching chat (that chat's title, task and
preview), with `session` and `chats` (how many of its chats matched). A
session counts as open when any of its chats runs; opening it lands on the
session's page instead of resuming an earlier chat into its pane. A closed
session resumes the matched chat.
The result row shows the title, when the conversation was last active, the
matching task, its state, repository, worktree and agent/profile. The state is
打开, 历史, or 更早的对话 (`earlier`: the session is open, but on a later chat).
Time and state are what tell a conversation from its 接力 copy, which carries
the same title and tasks. Opening a result fetches
`session.search.detail {key}` and presents that historical conversation's
complete recorded task timeline (or bounded recent requests when no title
history exists). A running result navigates to its existing page. An archived
result offers Resume for 30 days after Web archive while its transcript exists
and its original checkout is present or eligible for restoration. Resuming
clears the archive marker after the Agent is ready. `session.open {key}` returns a short job handle and
`session.open.job {job}` reports starting/done/failed. The job poll stays on
the same local/remote transport as the initiating write.

## Ask an agent (让 agent 找)

Keyword search needs a word that is in a field. When you only remember what
the work was ("pollo 那个升级 zod 的会话" — its title had since moved on to
an i18n bug), `Ctrl+Enter` (`⌘+Enter`) in the search box, or the
「让 agent 找」 row under it, asks an agent instead
(`session-search-store.ts`). `session.search.ask {q}` (a write: it
spends a model call) answers a job handle and `session.search.ask.job {job}`
reports `running` / `done` (`items`, each a search result plus `why`) /
`failed` (`error`).

It runs in the background: type another search, close the sheet, change page
or reload, and the page keeps following the job. If the sheet is closed when
it ends, a toast says so (查看 opens the answer); in the sheet, the row under
the box does. It is also in 最近搜索 (`/`, then `Tab`). Each job is a private
0600 file under `session-asks/` beside the catalog
(`session_search_ask_store.go`), shared by the relay and local host
processes, kept 7 days, at most 50. A search whose host process is gone
reads as failed.

The host (`session_search_ask.go`) hands the newest
400 search candidates to one read-only, single-shot agent via
`scripts/runtime/session-search-ask.sh` → `provider.sh`: per conversation
its date, repository, worktree, title, last eight tasks and a request
excerpt, plus the repository aliases. Claude goes first on a light model
(`WEZDECK_SESSION_ASK_MODEL_CLAUDE`, default `claude-haiku-5-5`; about 6 s
over ~56 KB on 2026-12-24), then the providers the auto-title settings
enable. It returns up to eight `{n, why}` picks; numbers it invents or
repeats are dropped, and picks fold to one row per WezDeck session. The same
question (case and spacing aside) within 24 hours reuses the answer (10
minutes when it found nothing); the answer says how old it is, and 重新找
(`fresh: true`) asks again. The file keeps the picks, and the rows are
rebuilt from the current catalog, so titles and open state are today's; at
most two run at once; the agent gets 120 s. Transcript
bodies are not read — the same metadata as keyword search, matched by
meaning. Logged `session_search_ask` (`outcome`, `q_chars`, `age_ms`,
`candidates`, `matches`, `provider`, `ms`, `error`; never the question), traced
`session-search-ask` (`stage` = `start` \| `done` \| `failed` \| `error` \|
`pick` \| `reused` \| `resume` \| `notify`, `ms`, `n`, `candidates`,
`provider`, `rank`). Picking from 最近搜索 traces
`session-search-recent` (`kind`). The test stack swaps in
`WEZDECK_SESSION_ASK_CMD` (no model call).

## Index

`native/wezdeck-host/session_catalog.go` maintains a private, atomic 0600
JSON snapshot under `~/.local/state/wezdeck/session-catalog.json`. An
explicit `WEZDECK_SESSION_CATALOG_FILE` overrides the path; a test stack
with `WEZDECK_ATTENTION_FILE` stores its catalog beside that fixture.
The first search starts an asynchronous refresh and returns `indexing`; a
new relay process can serve a recent persisted snapshot immediately.
After 30 seconds the next search starts another refresh. Unchanged
transcripts reuse the prior indexed record by path, size, mtime and that
session's title revision. Search queries scan the short in-memory records,
not the transcript files; only what matched is checked on disk, and archived
checkouts are checked per repository (`archiveProbe`), not per conversation.

Claude roots stay separate for base, sub2api and Kimi. Codex reads the
rollout's structured cwd/source and excludes `source.subagent` records.
Grok decodes the cwd encoded in its session directory. Agy brain directories
do not carry cwd: only pane-verified mappings and previously indexed records
are admitted; older unowned Agy transcripts are not guessed into a worktree.
For an archived `session-*` checkout, the archive marker and Git branch's
auto-created timestamp can recover its repository and original path even if
the checkout was removed before a catalog snapshot. The catalog can be rebuilt
from original transcripts, archive markers and attention state.

## Recovery Guards

The browser sends an index key, never a filesystem path. Before opening a
historical result the host rechecks the transcript ID and agent/profile
root, the archive expiry (legacy closed markers remain unavailable) and agent
availability. An existing directory must be registered as the same Git
worktree. A missing directory is restorable only when a recent archive marker,
the retained branch and transcript match its original path, and either the
auto-created timestamp or the exact legacy generated path identifies it.
Restoration checks the repository's linked-worktree limit, refuses an occupied
path, then runs `git worktree add` before starting the Agent. If the ID already owns a
live agent pane, open that page instead of starting another process.
If an old tmux role tag disagrees with the running agent, a matching real
process family and pane profile still identify that live conversation.
Otherwise the host holds the worktree lock and starts the established
`agent-launcher.sh` with a typed resume ID: a sibling tmux window when the
worktree has a live pane, or a detached managed tmux session when it has
none. Codex startup is watched for delayed conversation-lock screens.
The preview (`session.search.detail`) and `session.open` apply the same
session rule as the result row: when a later chat of the session runs (after
`/clear`), they open its page. The preview of such an earlier Claude chat
(`can_fork`) offers 接力到新会话 first (like 接力, but with the full
conversation instead of a brief): `session.open {key, fork: true}`
(`session_fork.go`) copies the whole transcript under a new id (not
`--fork-session`: that keeps only what follows the last compaction, and
nothing until the first message), its title and task history into
a new session with its own `session-*` checkout, cut from the original
worktree's HEAD without uncommitted changes. The running conversation and the
original transcript stay as they are; a failed start removes the new
checkout. Logged `session_fork`. Another session's agent in the same worktree
still refuses the launch (`agent-worktree-guard.sh`); that message is in the
error the sheet shows and in the `session_open` log.
Failure closes only the newly created pane; it never resets a worktree.

`session_catalog` logs refresh count/duration, save failures and slow query
sizes. `session_checkout_restore` logs the restored path. `session_open` logs
result, profile, pane and startup latency. None of these
category logs query text or transcript content. Tests cover cross-worktree
task matches, profile isolation, subagent exclusion, restorable/closed worktrees,
private index persistence, bridge action routing and no-anchor recovery.
