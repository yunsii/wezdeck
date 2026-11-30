# WezDeck CLI

`scripts/runtime/cli/wezdeck` is the user-facing POSIX command. It has no
`.sh` suffix and is on PATH through `wezdeck-env.env` (see
[`setup.md#repo-anchored-cli-surface`](./setup.md#repo-anchored-cli-surface)).
The Bash entrypoint dispatches commands; it does not own session state.
`native/wezdeck-wsl` currently implements the session command in Go, sharing
the catalog, tmux checks and worktree lock with the relay. Its historical
binary name describes the Windows/WSL bridge, not the public CLI. POSIX-local
use of `wezdeck` skips WSL-only snapshot restoration.

## Session Relay

`wezdeck session relay <session-id>` selects a live original Agent pane when
one exists. After a WSL restart it first runs the idempotent tmux snapshot
restore, so an already recovered conversation is attached as-is. If the
original pane is gone, it validates the transcript and registered Git
worktree, takes the shared worktree lock, and starts a fresh conversation via
`agent-launcher.sh`. The first prompt is a deterministic brief from the old
transcript; it points the new Agent to the source and asks it to verify the
current files before acting. In-flight tool execution cannot be recovered.

The source-to-successor mapping is private state under
`~/.local/state/wezdeck/session-relays.json` (`XDG_STATE_HOME` aware). A
provisional record is written as soon as the new pane exists so a repeated
invocation cannot start a second process. Once the new ID appears in
attention state, the record gains the successor ID; future calls attach or
reopen that successor. The tmux snapshot restorer leaves source IDs with a
relay record as shells, preventing an old snapshot from starting a competing
Agent. `session_cli` logs the outcome and duration without prompt content.

The Web session-info action copies a PowerShell command. It starts Ubuntu
through `wsl.exe`, loads the existing `wezdeck-env.env` PATH anchor, then
runs this CLI. The WSL distro name is currently the same `Ubuntu` default
used by the VS Code action; POSIX callers run `wezdeck` directly.
