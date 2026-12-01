# Global session search

The session list's search entry and `/` / `Alt+/` open the same search sheet.
The phone uses a full-screen sheet; the desktop uses a wide dialog. With no
query it shows recent conversations. Search spans existing Git worktrees and
archived, automatically created checkouts that can be restored from their
retained branches. It is not limited to the current tmux server or repository.
The session list underneath does not reorder or filter.

## Scope

`session.search {q,offset,limit}` matches case-insensitive terms across the
session title, every recorded task title, bounded first/recent user requests,
agent/profile, repository/worktree and session ID. Every term must occur in
one of those fields; title and task hits rank above paths. Transcript message
bodies, tool output and attachments are not indexed. This is global metadata
search, not full-text conversation search.

Results are grouped per WezDeck session ([`session-identity.md`](./session-identity.md)):
one row per session, at its best-matching chat (that chat's title, task and
preview), with `session` and `chats` (how many of its chats matched). A
session counts as open when any of its chats runs; opening it lands on the
session's page instead of resuming an earlier chat into its pane. A closed
session resumes the matched chat.
The result row shows the matching task, title, agent/profile, repository,
worktree and open/history state. Opening a result fetches
`session.search.detail {key}` and presents that historical conversation's
complete recorded task timeline (or bounded recent requests when no title
history exists). A running result navigates to its existing page. An archived
result offers Resume for 30 days after Web archive while its transcript exists
and its original checkout is present or eligible for restoration. Resuming
clears the archive marker after the Agent is ready. `session.open {key}` returns a short job handle and
`session.open.job {job}` reports starting/done/failed. The job poll stays on
the same local/remote transport as the initiating write.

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
not the transcript files.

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
Failure closes only the newly created pane; it never resets a worktree.

`session_catalog` logs refresh count/duration, save failures and slow query
sizes. `session_checkout_restore` logs the restored path. `session_open` logs
result, profile, pane and startup latency. None of these
category logs query text or transcript content. Tests cover cross-worktree
task matches, profile isolation, subagent exclusion, restorable/closed worktrees,
private index persistence, bridge action routing and no-anchor recovery.
