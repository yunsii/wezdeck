# WezDeck CLI

`scripts/runtime/cli/wezdeck` is the user-facing POSIX command. It has no
`.sh` suffix and is on PATH through `wezdeck-env.env` (see
[`setup.md#repo-anchored-cli-surface`](./setup.md#repo-anchored-cli-surface)).
The Bash entrypoint dispatches commands; it does not own session state.
`native/wezdeck-host` implements session commands in Go, sharing the catalog,
tmux checks and worktree lock with the relay. The same binary also handles
the Windows Runtime bridge, the outbound relay, diagnostics and token-rate
collection. Its name describes the POSIX host role; `wezdeck` remains the
public CLI. POSIX-local use skips WSL-only snapshot restoration.

The first release after the rename saves the active relay unit's executable
for rollback before switching both systemd slots to `wezdeck-host`. The old
generated binary directory remains ignored until that migration has landed;
it is not a supported command entry point.

```mermaid
flowchart LR
  PS["PowerShell<br/>wsl.exe"] --> CLI["wezdeck<br/>Bash command dispatcher"]
  POSIX["POSIX shell"] --> CLI
  CLI -->|"session relay"| HOST["wezdeck-host<br/>Go host"]
  CLI -->|"ticket"| TICKET["agent-collab<br/>run.sh"]
  WIN["Windows Runtime"] -->|"attach · bridge socket"| HOST
  HOST -->|"outbound relay"| CLOUD["HostRelay"]
  HOST -->|"session catalog · worktree lock"| STATE[("local state")]
  HOST -->|"select or create"| TMUX["tmux session and pane"]
  TMUX -->|"start Agent"| LAUNCH["agent-launcher.sh"]
```

## Session Relay

`wezdeck session relay <session-id>` selects a live original Agent pane when
one exists. A WezDeck session id (the Web row and URL, named after its first
chat) first resolves to the chat its pane runs now, as Web `o` does, so a
session past `/new` attaches its pane instead of relaying its first chat
(`session_cli action=resolve`). After a WSL restart it first runs the idempotent tmux snapshot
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

Inside tmux the command switches the current client to the pane. Elsewhere
(the copied PowerShell command) it opens the pane in the selected terminal
app, the same way Web `o` does: `wezdeck-terminal --describe-launch` gives the
command, the app starts detached and the command returns (`session_cli
action=open`). If the app cannot start, or with `--here`, it attaches the
terminal that ran the command.

The Web session-info action copies a PowerShell command that reaches the
same pane as Web `o`: `wsl.exe -d <distro>` loads the existing
`wezdeck-env.env` PATH anchor, then runs this CLI. The host reports its distro
as `wsl_distro` in the session detail (`WSL_DISTRO_NAME`, or `wslpath -w /`
under systemd); the VS Code action uses the same name. Without it the command
omits `-d` and WSL picks its default distro. POSIX callers run `wezdeck`
directly.

## Session groups

`wezdeck session spawn --plan FILE` previews a split of the current
conversation into parallel sessions; `--confirm CODE` starts it. `wezdeck
session group [GROUP_ID]` shows how the members stand. See
[`session-groups.md`](./session-groups.md).

## Secrets

`wezdeck secret ls|show|set|gen|unset|import|run` keeps tokens out of every
agent's environment and gives them to one command; see
[`secrets.md`](./secrets.md).

## Ticket CLI

`wezdeck ticket <command> [args...]` dispatches directly to
`skills/agent-collab/run.sh` so external callers (for example `fe1` triage and
cross-repo handoff) depend only on the public `wezdeck` binary on `PATH` rather
than internal skill paths. Ticket subcommands (`research`, `create`, `fanout`,
`api`, …) and their JSON contracts are documented in [`collab.md`](./collab.md).

## Monkey CLI

`wezdeck monkey server|pair|task|events|cmd|doctor` runs
`scripts/runtime/monkey/cli.mjs` (Node, no install step). It drives task
scripts in the everyday browser through a Tampermonkey loader and reads their
event log; see [`monkey-dev.md`](./monkey-dev.md).
