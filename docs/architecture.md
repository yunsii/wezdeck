# Architecture

Use this doc when you need ownership boundaries, entry points, or runtime design constraints.

## Source Of Truth

- This repository is the source of truth.
- Windows runtime files are generated from this repo by `skills/wezdeck-runtime-ops/scripts/sync-runtime.sh` (repo-local workflow under `skills/wezdeck-runtime-ops/` — not a Claude Code Skill; run the script with Bash).
- Live targets:
  - Windows-side (consumed by `wezterm.exe`): `%USERPROFILE%\.wezterm.lua`, `%USERPROFILE%\.wezterm-x\...`, `%USERPROFILE%\.wezterm-native\...`.
  - WSL-side (consumed by WSL-resident agents — Claude Code, Codex CLI, etc.): `$HOME/.wezterm-x/agent-tools.env`. This is the host-effects discovery marker; schema and contract live in [`setup.md#agent-toolsenv-schema`](./setup.md#agent-toolsenv-schema).

## Terms

One vocabulary for docs, UI text and code (2026-11-24; the architecture
page's 概念 list, `web/src/features/architecture/copy.ts` `CONCEPTS`, shows
the same):

| Term                     | Meaning                                                                                                                                                 |
| ------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Host** (主机)          | The computer the agents run on (Windows + WSL): terminal, local services (Runtime, relay, bridge), tmux sessions.                                       |
| **Terminal** (终端)      | An on-demand WezTerm or Windows Terminal client attached to tmux on the host, where you type directly. Older text: "desk", 桌面, 电脑前.                |
| **Web console** (网页端) | The WezDeck web app in a browser. Two independent axes ↓                                                                                                |
| — by the way in          | **local** (本机网页端): on the host, loopback Runtime, nothing to pair · **remote** (远程网页端): anywhere else, through the relay, paired and approved |
| — by form factor         | **desktop** (桌面端): ≥ 768 px, keyboard + mouse, split views, shortcuts · **mobile** (移动端): narrow, touch, bottom tabs, pushed detail, sheets       |
| **Device** (设备)        | A remote web console with an approved device key.                                                                                                       |

A phone is a remote console on mobile; the host's browser a local console on
desktop; another computer a remote console on desktop. In code, "phone" is
the mobile form factor (`useIsWidePhoneFirst`, `(pointer: coarse)`); the
remote console is "client" (relay `clientChan`, diagnostics `client` /
`clients`, to-do source `web` — migrated 2026-11-24). Attachments sent from the web
console arrive as `[网页附件]`. The docs use these terms throughout
(2026-11-24); "phone" stays where it means an actual handset — OpenClaw
on Android, the retired Happy / Tailscale phone shell, mobile networks,
measurements on a real phone — and `docs/presentations/` keeps its dated
wording.

## Interaction Layers

The Windows/WSL daily path is Web console → Runtime or relay → tmux. WezTerm or Windows Terminal attaches to a pane on demand. WezTerm's configuration is a minimal GUI shell for window layout, theme and terminal rendering; Web owns sessions, workspaces, actions and Agent status.

### Nested structure

```
WezTerm process
  └─ OS window
     └─ Workspace  (default / work / config / ...)
        └─ Tab
           └─ WezTerm pane
              └─ tmux  (inside a managed project tab)
                 └─ tmux session  (one per repo family)
                    └─ tmux window  (one per linked git worktree)
                       └─ tmux pane  (left agent / right shell layout)
```

### Semantic mapping in this repo

- **WezTerm tab** = a terminal tab. Web owns the project / repo-family session grouping.
- **tmux window** = one git worktree inside that repo family. Web creates or selects these windows; see [`workspaces.md`](./workspaces.md).
- **tmux pane** = a terminal pane. New worktree windows start with one Agent pane; users can split manually.
- **WezTerm pane** outside tmux only appears in the `default` workspace or while a managed tab is still bootstrapping.

### Ownership rule

- Cross-session and workspace navigation lives in Web. WezTerm does not install custom keybindings; its native tab/window controls and tmux remain available for terminal use.
- `tmux.conf` owns copy-mode, mouse handling, pane lifecycle and focus signals. It disables its status bar and adds no business keybindings; tmux's native prefix remains available for manual pane operations.
- Web actions are the supported control path for sessions, worktrees and Agent attention. WezTerm and Windows Terminal supply window rendering and attach to the selected tmux pane.
- Agent attention state remains a shared Web/relay signal: provider adapters under `scripts/runtime/agent-attention/adapters/` normalize Claude / Codex hook payloads and `scripts/runtime/agent-attention/emit.sh` writes `attention.json`. Web and relay consume it; tmux only supplies lifecycle and focus signals. Full pipeline: [`agent-attention.md`](./agent-attention.md).

### Naming guidance for code and docs

- "Window" is ambiguous. Use **WezTerm OS window**, **tmux window**, or **workspace** — never bare "window" in a sentence that crosses layers.
- "Pane" is also overloaded. Use **WezTerm pane** vs **tmux pane** when the layer matters.
- "Tab" is unambiguous — it only exists in WezTerm.

## Session & Interop Overview

This section is the single map for two cross-cutting concerns that otherwise span four docs: **session management** (how a repo becomes a WezTerm tab, a tmux session, a worktree window, and an agent pane, with its attention state) and **interop** (how OpenClaw's `session-bridge` reads and — under gates — nudges those host sessions, and how identities reach Feishu). Depth lives in the linked docs; this is the orientation layer.

```mermaid
flowchart TB
  subgraph SM["Session management · this repo"]
    direction TB
    WS["Workspace<br/>default / work / config / opensource"]
    TAB["WezTerm tab<br/>= one repo family"]
    SESS["tmux session<br/>= repo family (reused)"]
    WIN["tmux window<br/>= git worktree<br/>primary / workstation &lt;name&gt;"]
    PANE["tmux panes<br/>left agent · right shell"]
    AGENT["agent CLI pane<br/>claude / codex (-resume)<br/>via agent-launcher.sh"]
    ATT[("attention.json<br/>running / waiting / done")]
    WCLI["wezdeck CLI<br/>POSIX command"]
    HOST["wezdeck-host<br/>Go host"]
    WS --> TAB --> SESS --> WIN --> PANE --> AGENT
    WCLI --> HOST -->|"session relay"| SESS
    AGENT -->|"lifecycle hooks"| ATT
    ATT -->|"relay read"| BADGE["Web session badges<br/>and navigation"]
  end

  subgraph SB["Interop · OpenClaw session-bridge"]
    direction TB
    CLI["session-bridge CLI<br/>SessionCard · panic · audit"]
    RHOST["read host view<br/>host-ls / host-status / host-capture"]
    RCLAW["read claw truth<br/>claw-ls / claw-show / claw-tail"]
    POKE["poke → agent turn<br/>identity: agent-poke"]
    KEYS["host-send-keys (write)<br/>lease + allowlist + no-panic"]
    CLI --> RHOST
    CLI --> RCLAW
    CLI --> POKE
    CLI --> KEYS
  end

  subgraph FS["Feishu · OpenClaw Main"]
    direction TB
    MAIN["Main-Grok orchestration<br/>H* human track / C* claw track"]
    BOT["bot-send<br/>identity: bot"]
    SAY["say-as-me<br/>identity: user (lark-cli)"]
  end

  AGENT -. "host TUI (Claude/Codex/Grok)<br/>observed as tmux panes" .-> RHOST
  ATT -. "inferred.attention" .-> RHOST
  RHOST --> KEYS
  POKE --> MAIN
  CLI --> BOT
  CLI --> SAY
  KEYS === SW{{"single-writer boundary:<br/>poke / host-send-keys nudge only,<br/>never grant write-code rights"}}
  POKE === SW
```

### Session management

The nesting and ownership rules are in [_Interaction Layers_](#interaction-layers) above; the lifecycle detail is in [`workspaces.md`](./workspaces.md). Key facts this repo commits to:

- **Naming / reuse.** A repo family attaches to one tmux session reused across its linked worktrees. Each worktree is one tmux window with one Agent pane by default; a user may split it manually.
- **Worktree sessions.** Web 新会话 or `worktree-task` creates linked worktrees under `.worktrees/<repo>/<name>` on `dev/<name>`, opens a tmux window and launches the Agent. Web manages navigation and reclaim; tmux stays the execution layer.
- **Agent pane lifecycle.** Every agent-CLI launch terminates at `scripts/runtime/agent-launcher.sh <profile>` (the single env-loading + boot-cue site). Managed resume prefers a **typed session id** (from `WEZDECK_RESUME_SESSION_ID`, same-pane option, cwd-keyed durable pin, `attention.json` gated by `tmux_window_name`, or the window pin `@wezterm_primary_agent_session_id`) via `claude|grok --resume <id>` / `codex resume <id>` / `agy --conversation <id>`; only when no usable id is found does it fall back to cwd-scoped `claude|grok|agy --continue` / `codex resume --last`, then to a fresh CLI on a brand-new worktree. `primary-pane-wrapper.sh` execs the login shell after the agent exits so the pane survives agent death. See [_Startup Invariants_](#startup-invariants).
- **Attention state.** Provider hooks → `agent-attention/emit.sh` → `attention.json` (`running` / `waiting` / `done`, keyed by session id or `pane:<N>`) → relay/Web badges and keyboard navigation. The interop layer reads the same state file. Full pipeline: [`agent-attention.md`](./agent-attention.md).

### Interop (host TUI ↔ session-bridge ↔ Feishu)

The host TUI agents (`claude` / `codex`, plus `grok` when run natively) live inside the tmux panes above. OpenClaw's **Session Adapter Kit** (`openclaw/scripts/session-bridge.sh`) is a **narrow adapter, not a second session store or a second TUI** — full contract in [`session-bridge.md`](../openclaw/docs/session-bridge.md); agent-track architecture in [`agent-architecture.md`](../openclaw/docs/agent-architecture.md). **How humans / tickets / OpenClaw pick an execution channel** (TUI · ACP · Ticket-headless · review) is platform knowledge in [`agent-scheduling.md`](./agent-scheduling.md) — not under `openclaw/docs/`.

- **Read wide.** Host side projects live tmux panes into `SessionCard[]` (`host-ls` / `host-status` / `host-capture`), degrading gracefully when tmux is unreachable; `host-status` folds this repo's `attention.json` into `inferred.attention`. Claw side wraps `openclaw sessions*` (`claw-ls` / `claw-show` / `claw-tail`).
- **Write narrow, three identities (never mixed).** `agent-poke` (`poke` runs one agent turn), `bot` (`bot-send`, dry-run unless `--confirm`), `user` (`say-as-me` via lark-cli). `host-send-keys` into a host pane requires **lease + allowlist + no active panic**, refuses `C-c/C-z/C-d`, and every write is audited.
- **Panic freeze.** `session-bridge panic on` denies every write path (poke, lease mint, host-send-keys) and does not auto re-arm.
- **Single-writer boundary.** `poke` / `host-send-keys` only push _interaction_ into a session; they never grant the right to write code to the same cwd in parallel. On a C2 handoff, Main still stops typing. This is the L0 single-writer rule surfacing at the interop edge.

### Status: built / convention / not built

| Area    | Component                                                                                                  | State                                                                                            |
| ------- | ---------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------ |
| Session | WezTerm ⊃ tmux nesting, repo-family session reuse, agent pane resume + survival                            | **Built**                                                                                        |
| Session | Workstations (one per direction, purpose in the branch description, Web create/reclaim, recycle per round) | **Built**                                                                                        |
| Session | Attention pipeline (hooks → `attention.json` → badges + `Alt+j`/`k`/`l`/`/`)                               | **Built**                                                                                        |
| Interop | Read (host + claw), `poke`, `panic`, `audit` (P1)                                                          | **Built**                                                                                        |
| Interop | `lease` + `host-send-keys` + `bot-send` + attention inference + audit receipt (P2)                         | **Built**                                                                                        |
| Interop | `say-as-me` (P3, lark-cli user identity)                                                                   | **Built**, default `--dry-run` — **convention**: `--confirm` to actually send                    |
| Interop | Single-writer boundary (nudge ≠ write-code rights; Main stops on C2)                                       | **Convention** (not machine-enforced)                                                            |
| Host    | POSIX local entry for the Web console (`wezdeck-host local`: sessions, tickets, diagnostics)               | **Built** — see [_Posix Host_](#posix-host)                                                      |
| Host    | `posix-local` native WezDeck Runtime (focus/open, clipboard, reuse policy)                                 | **Not built** — Windows-only today; see [_Posix Host_](#posix-host)                              |
| Interop | Feishu as a second full TUI / a CRDT session store                                                         | **Not built — explicit non-goal** ([`session-bridge.md`](../openclaw/docs/session-bridge.md) §0) |

## Entry Points

### Local CLI

`scripts/runtime/cli/wezdeck` is the public POSIX command. It dispatches to
`native/wezdeck-host`, the Go host shared by local session commands, the
Windows Runtime bridge and the remote relay. Session relay, state ownership
and the process-mode diagram are specified in [`cli.md`](./cli.md).

### wezdeck-host packages

`native/wezdeck-host` keeps the session logic in `package main` and moves out
only what stands on its own (split 2026-12-03, by a file-level dependency
graph; every move was rename-only):

| Package (`internal/…`) | What |
| --- | --- |
| `hostlog` | `relay.log` rows (`Logf`, `ErrText`) and their rotation |
| `strutil`, `tmux`, `wezrepo` | `Clip` / `MapString`…, `tmux.Command`, `wezrepo.Root` |
| `attention` | the `attention.json` model: `Entry`, `Recent`, `File`, `Read`, `SessionIDPattern` |
| `otelcol`, `habit`, `collab`, `contact`, `localhttp` | self-contained features: OTLP collector, habit report + scheduled tasks, `ticket api`, contact suggestions, the loopback entry |

The session logic (`liveSessions`, `listSessions`, the session store, pane
snapshots, autotitle, tickets) stays in `main` on purpose: it shares global
caches and locks, its parts depend on each other for real, and it is the
code most sessions edit at once — a package split there is a redesign, not a
move, and buys nothing a user sees. Split further only when (1) a file nears
the 900-line hard budget: split it into files within `main` by
responsibility (as `relay_diag.go` → `relay_control.go`), or (2) a rewrite of
one area (e.g. the session store) is under way anyway: draw its package
boundary then. A move must also update every path outside Go — `web/tests`
`// covers:` headers, `architecture.unit.test.ts`, `tests/hook-units`, docs —
and run `go vet ./...` on a freshly fetched `origin/master` right before
landing: a parallel session's new file may still use an old name.

- `wezterm.lua`: top-level WezTerm config; default path is the minimal GUI shell in `wezterm-x/lua/minimal_ui.lua`
- `wezterm-x/lua/minimal_ui.lua`: theme, window layout, terminal defaults and the default tmux program; it deliberately installs no custom keybindings, Agent status or workspace controls
- `wezterm-x/workspaces.lua`: retained workspace definitions for host-side tooling; no WezTerm workspace renderer loads them
- `wezterm-x/lua/logger.lua`: WezTerm-side structured diagnostics helper
- Agent-attention pipeline (`scripts/runtime/agent-attention/{emit.sh,adapters/*.sh}`, `scripts/runtime/attention-{state-lib,jump}.sh`, `native/wezdeck-host/push_watcher.go`, and the Web session views): see [`agent-attention.md`](./agent-attention.md) for the per-file ownership.
- `wezterm-x/local/`: gitignored machine-local overrides copied by the sync skill when present
- `config/worktree-task.env`: tracked repo profile for host-side `worktree-task` and Agent launch/resume commands; the synced copy remains available to `constants.lua`, but the minimal WezTerm GUI does not manage Agent profiles.
- `skills/wezdeck-runtime-ops/`: runtime sync workflow, prompt rendering, and prompt regression scripts
- `scripts/runtime/worktree/`: linked worktree task runtime — `worktree-task` CLI, `open-task-window` for host automation, core libraries under `lib/`, and built-in providers under `providers/`.
- `scripts/runtime/open-project-session.sh`: tmux bootstrap for managed project tabs
- `scripts/runtime/primary-pane-wrapper.sh`: traps INT/HUP/TERM around the managed agent and execs the login shell on exit so the primary pane survives agent death
- `scripts/runtime/run-managed-command.sh`: managed startup command launcher
- `scripts/runtime/agent-clipboard.sh`: repo-local WSL wrapper that writes text or image files to the Windows clipboard through the WezDeck Runtime
- `scripts/runtime/runtime-log-lib.sh`: shared runtime logging helper
- `wezterm-x/scripts/`: thin runtime bootstrap and install scripts plus remaining cross-platform shell helpers copied by the sync skill
- `native/wezdeck-runtime/windows/src/Runtime/`: Windows `wezdeck-runtime.exe` server project
- `native/wezdeck-runtime/windows/src/RuntimeCli/`: Windows `wezdeck-runtime-cli.exe` console client project
- `native/wezdeck-runtime/windows/src/Shared/`: shared Windows wezdeck-runtime protocol, transport, and support models
- `native/wezdeck-runtime/windows/scripts/`: Windows wezdeck-runtime release packaging scripts used by GitHub Actions
- `tmux.conf`: tmux layout and status rendering
- `agent-profiles/`: hosted source for versioned user-level agent profiles; not the project-level instruction source for this repo

## Skill Sources And Install Surfaces

There are two repository-owned skill classes:

- **Platform skills** live under `skills/<name>/` and are listed explicitly
  in `scripts/dev/link-platform-skills.sh`. That script is the only installer;
  it links the same source tree to `~/.agents/skills/<name>`, optionally
  `~/.claude/skills/<name>`, `openclaw/workspace/skills/<name>`, and the
  repository's `skills/<name>` discovery path. `human-run` belongs to this
  class.
- **Repo-local skills** live as real directories under `skills/<name>/` and are
  not installed to user-level skill directories. `wezdeck-runtime-ops` is
  repo-local because it operates this checkout's runtime and configuration;
  agents invoke its scripts by repository path.

`skills/<name>` is therefore not an ownership signal by itself: platform
entries there are symlinks, while repo-local entries are real directories.
Upstream agent skills installed with `npx skills` are a third surface:
the body in `.agents/skills/<name>/`, a `.claude/skills/<name>` symlink
for Claude Code, and `skills-lock.json`, outside this manifest. Grok
reads `.agents/skills/` directly
([`skill-sources.md`](./skill-sources.md#upstream-agent-skills)).
Do not add a repo-local skill to `link-platform-skills.sh` just to make it
discoverable. Add a platform skill to that installer only when its source,
user-level installation, and in-repo discovery should all move together.

Platform skill scripts must resolve their physical source path with
`readlink -f` before walking to the repository root. A user-level symlink such
as `~/.agents/skills/human-run` otherwise makes a relative `../../..` lookup
land under the user's home instead of the checkout.

## Startup Invariants

- Managed project tabs bootstrap through `scripts/runtime/open-project-session.sh`.
- Linked task worktree windows bootstrap through the built-in tmux provider under `scripts/runtime/worktree/providers/tmux-agent.sh`.
- That provider runs the agent command in an interactive login shell (`$SHELL -ilc`) with `DISABLE_AUTO_UPDATE=true`: a login rc must never wait for a key there — oh-my-zsh's update `[Y/n]` held an agy pane nobody saw until the Web session timed out (2026-12-05). A due update is not skipped but run detached instead (`scripts/runtime/omz-auto-upgrade.sh`: oh-my-zsh's own `tools/upgrade.sh`, lock and stamp; logged `category=shell_rc`), so interactive shells never ask either. If an agent still does not come up, the Web error ends with the pane's last line (`the pane shows: …`).
- `agent-launcher.sh` waits up to `WEZDECK_AGENT_BIN_WAIT_S` (default 75 s) for a missing agent command before it fails: a global `npm install -g @openai/codex` removes the old command link for ~45 s, and a Web session created then died at once (2026-12-24). The pane shows an extra `Loading <agent>: command missing, waiting …` line, still banner-shaped so the host's ready check does not paste into the launcher; a recovery logs `agent binary appeared after wait` (`waited_s`), a give-up `agent launcher failed reason=agent_not_found waited_s=…`. When a Web agent pane exits non-zero, `pane-exit-keep.sh` keeps its exit status and last message line in `~/.local/state/wezdeck/pane-exits/<pane>.txt` (also in the `web agent pane closed on exit` row as `exit_note`) before closing it, and the Web error reads `the agent pane closed while starting (exit 127): <that line>` (`pane_exit_note.go`).
- The built-in task-worktree tmux provider derives repo-family session reuse and task-window ownership from live git context, not from stored tmux metadata.
- `open-project-session.sh` launches managed commands inside an interactive login shell so the environment matches the right-side shell pane.
- The managed command runs under `primary-pane-wrapper.sh`, which traps INT/HUP/TERM and execs the user's login shell after the agent returns. Logs each transition under `category=primary_pane` so pane deaths can be diagnosed post-mortem.
- `run-managed-command.sh` is a thin wrapper that logs and execs the command.
- Managed launcher profiles live in `wezterm-x/lua/constants.lua` and resolve to concrete startup commands before tmux session creation.
- Every agent-CLI launch path — workspace first-open, Web session creation, managed restart and cold-spawn — terminates at `scripts/runtime/agent-launcher.sh <profile>`. This is the single managed environment-loading and boot-cue site. Shell resume argv uses `scripts/runtime/worktree/lib/resume-command.sh::resolve_managed_primary_command`; do not invoke Agent CLIs directly from tmux create or respawn sites.
- One agent session per worktree: `agent-launcher.sh`, the typed `claude` / `codex` functions (`wezdeck-codex.env`) and `grok-with-focus-filter.sh` run `scripts/runtime/agent-worktree-guard.sh` first. Another pane already running an agent in the same checkout refuses the launch (exit 3, message in the pane, `category=agent_worktree` log); a relaunch in the same pane, commands that start no session (`claude -p`, `codex exec`, `… update`) and `WEZDECK_ALLOW_SHARED_WORKTREE=1` pass. The pane is marked `@wezdeck_agent_tree` until the agent exits. Test: `scripts/dev/test-agent-worktree-guard.sh`.
- Managed Codex passes the pane-bound ID to `codex resume`, or uses `codex resume --last` when the pane has no ID. Codex owns its writer locks. Resume errors stay visible in the original pane.
- Typed (pane-bound) resume resolution lives in `scripts/runtime/agent-session-resolve.sh`, shared by `agent-resume.sh` (Claude / Grok), the Codex branch of `agent-launcher.sh`, F5 in `tmux-reset/window.sh`, and secondary recreate in `tmux_worktree_ensure_window_panes`. Resolution order: `WEZDECK_RESUME_SESSION_ID` → pane option `@wezterm_agent_session_id` (same pane after F5) → durable pin file `~/.local/state/wezterm-runtime/state/agent-session-pins.json` keyed by `(worktree cwd, primary|secondary)` → `attention.json` live/recent for `(socket, session, pane)` **only when** `tmux_window_name` matches the current window (pane ids recycle inside one tmux server; a bare pane match can otherwise steal another worktree's conversation) → window option `@wezterm_primary_agent_session_id` (**primary slot only**). `WEZDECK_FORCE_FRESH_SESSION=1` (set by `tmux-reset refresh-current-window --fresh-agent`, used by `worktree-task recycle --fresh-agent`) short-circuits that chain and starts a blank agent without typed id or cwd continue. When nothing usable remains, callers fall through to cwd-scoped CLI continue (`claude --continue` / `codex resume --last` / `grok --continue`) — the agent CLI's native project/cwd isolation. Claude transcripts under `~/.claude/projects/` are also age-swept by upstream `cleanupPeriodDays` (default 30); before typed `--resume`, `agent-resume.sh` requires a non-empty `.jsonl` via `agent_session_claude_transcript_exists` and otherwise forgets the stale id (`typed_skip_missing_transcript`) so F5 does not land in a shell — see [Claude transcript retention](#claude-transcript-retention-upstream). Hooks (`emit.sh`) write the durable pin on every status upsert with a real session id. `Ctrl+n` `/new` (via `agent-ctrl-n.sh`) **retargets** the pane onto the new conversation (`agent_session_unpin_pane` + same-pane attention eviction, then best-effort pin of the new Grok session id / Claude `/clear` payload id) so F5 typed-resumes the _current_ session rather than the discarded one; later hook upserts keep the pin aligned. Secondary pane **state** is agent vs shell (current process). Exit to shell (`pane-died`, or `primary-pane-wrapper` Ctrl+C/fallback — the common managed path, which does not fire `pane-died`) calls `agent_session_release_secondary_on_exit` and drops secondary typed-resume sources; primary pins stay so F5 remains the bring-back path there. F5 on **primary** injects the id into the managed resume command; F5 on **secondary** typed-resumes only while still in agent state (`typed_secondary`), otherwise stays shell and clears leftovers (`secondary_shell`). After `tmux kill-server`, reopening a managed window recreates the secondary from the durable pin when one still exists. Logs: `resume_mode=typed|typed_secondary|secondary_shell|continue_fallback` on the F5 `workspace` row; `secondary agent exit released typed resume` / `restoring secondary agent from durable pin` under `workspace` / `worktree`.

### Claude transcript retention (upstream)

Claude Code writes each conversation to
`~/.claude/projects/<encoded-cwd>/<session-id>.jsonl` and runs a **silent
startup sweep** that deletes local session data older than
`cleanupPeriodDays` in `~/.claude/settings.json` (**default 30**, minimum 1;
`0` is rejected). Official:
[settings-reference · cleanupPeriodDays](https://code.claude.com/docs/en/settings-reference),
[claude-directory · Cleaned up automatically](https://code.claude.com/docs/en/claude-directory).
Raise the value (e.g. `365` / `3650`) to keep history longer; org managed
settings win. `/clear` does **not** delete the old file — only the sweep (or
manual delete / `claude project purge`) does. After the sweep, a durable
typed pin or a leftover `.jsonl.wakatime` sidecar can still name the id while
the transcript is gone. WezDeck therefore treats a missing non-empty `.jsonl`
as “no usable typed id” (`agent_session_claude_transcript_exists` /
`typed_skip_missing_transcript`) and falls through to `--continue` / fresh
instead of `exec --resume` → `primary-pane-wrapper` login shell. Operator
grep: `typed_skip_missing_transcript` · `resume_mode=continue` ·
`resume_fallback_fresh` in `runtime.log`.

- The primary pane wrapper also runs the same script with `--cleanup-only` after a managed Codex command returns or is terminated. This removes the writer marker after startup failures such as a malformed F5 command, so a wrapper error cannot leave the conversation falsely locked. The exit path does not terminate other resume process groups.
- Claude auth profiles: `claude` (OAuth/team), `claude-sub2api`, and `claude-kimi` (Anthropic-compatible gateways). Profile selection is `MANAGED_AGENT_PROFILE` in `wezterm-x/local/shared.env`; gateway secrets live in dedicated files under `~/.config/claude-profiles/` and are loaded only by their launcher branch — never via `shell-env.d` auto-glob. Full setup: [`setup.md#claude-auth-profiles`](./setup.md#claude-auth-profiles).
- User-level secrets live under `~/.config/shell-env.d/*.env` (mode 600, dir mode 700). `runtime_env_load_managed` always globs this directory in lex order. Interactive zsh does too, once `~/.zshrc` contains the `wezdeck:shell-env.d` snippet from [`setup.md#interactive-zsh-shell-envd`](./setup.md#interactive-zsh-shell-envd) — that line is a one-time install, not something the loader writes. After it is present, adding a secret means dropping a file there. Load order (later wins): (1) `wezterm-x/local/shared.env` for repo-machine config (e.g. `WAKATIME_API_KEY`, `MANAGED_AGENT_PROFILE`); (2) `shell-env.d/*.env` for user secrets.
- The tmux session is the stable execution layer. New worktree windows start with one managed Agent pane. Web-created Agent panes close on exit; manual shell panes remain independent.
- One-shot task prompts belong only to the newly created task worktree window; they must not overwrite the repo-family session's stored default startup command.

## Windows Host

- In `hybrid-wsl`, WezTerm Lua is only responsible for request generation, helper bootstrap, and request-side diagnostics.
- Session focus targets, raw attention snapshots and WSL log tails are resolved by `wezdeck-host` through the bridge. Windows Runtime launches the selected terminal, merges host diagnostics and enforces the loopback HTTP trust boundary; it no longer parses `attention.json` or starts `wsl.exe` just to tail a log.
- `%LOCALAPPDATA%\wezterm-runtime\` is the Windows runtime state root. It keeps `logs/`, `state/`, `cache/`, and `bin/` in one place.
- `%LOCALAPPDATA%\wezterm-runtime\bin\wezdeck-runtime.exe` is the active Windows host control plane.
- **WezDeck Runtime API** is the loopback read model for the Web Console. The helper listens on `http://127.0.0.1:35791` when the HTTP surface is enabled, while Named Pipe remains the synchronous compatibility transport for WezTerm and shell callers.
- **One helper per instance, not per machine.** The instance is the state root three levels above `-StatePath` (`<root>\state\helper\state.env`). Live (`%LOCALAPPDATA%\wezterm-runtime`) owns `\\.\pipe\wezdeck-runtime-v1`, HTTP `35791` and mutex `Local\WezDeckRuntime`; any other root — the sync canary at `…\wezterm-runtime\canary` — gets `wezdeck-runtime-v1-<leaf>`, port `35792`, mutex `Local\WezDeckRuntime-<pipe>`, its own `manager-config.json` and state files, with WSL heal and Chrome auto-start off. Rule lives in `ensure-wezdeck-runtime.ps1` `Get-ManagerPaths`, mirrored by Lua `defaults.default_windows_runtime_helper_ipc_endpoint` (test: `tests/lua-units/test_helper_ipc_endpoint.lua`) and C# `Program.SingleInstanceMutexName`. `Stop-StaleProcesses` only kills helpers whose command line carries this instance's `--config`, so the canary never evicts the live helper. The binary in `bin\` is shared.
- `%LOCALAPPDATA%\wezterm-runtime\bin\wezdeck-runtime-cli.exe` is the thin console IPC client that WezTerm Lua, tmux-side scripts, and smoke tests invoke when they need a request or response.
- Repo-local high-level wrappers (`scripts/runtime/agent-clipboard.sh` and friends) and the `$HOME/.wezterm-x/agent-tools.env` discovery marker are documented in [`setup.md#repo-local-runtime-wrappers`](./setup.md#repo-local-runtime-wrappers) (schema: [`setup.md#agent-toolsenv-schema`](./setup.md#agent-toolsenv-schema)); agent-facing automation should prefer those wrappers over raw `wezdeck-runtime-cli.exe` IPC. The marker lives on the WSL home, not under `%USERPROFILE%\.wezterm-x\`, because the wrappers it advertises are bash scripts only callable from WSL.
- Human-only script handoff is a three-layer contract: user-level profile doctrine (`agent-profiles` → `reporting.md`), mandatory platform skill `human-run` (`skills/human-run/`), and wezdeck CLI `wd-run` / `x` (store + CAS + retention). Details: [`agent-run.md`](./agent-run.md).
- `%USERPROFILE%\.wezterm-native\wezdeck-runtime\windows\` is the published source tree that sync installs from; `%LOCALAPPDATA%\wezterm-runtime\bin\` is the stable installed binary location that the runtime actually launches.
- `native/wezdeck-runtime/windows/release-manifest.json` is the version-pinned release fallback declaration. When Windows `dotnet` is available, the installer publishes from the synced native source tree; otherwise it downloads and verifies the manifest-selected GitHub release asset before replacing `%LOCALAPPDATA%\wezterm-runtime\bin\`. Cutting a release / updating the manifest / side-loading: [`wezdeck-runtime-release.md`](./wezdeck-runtime-release.md).
- `wezterm-x/scripts/` is intentionally thin on Windows. It keeps the helper installer, launcher, and bootstrap pieces, but the old Windows request handlers and worker-plugin chain are no longer part of the active design.
- The `vscode` / `focus_or_open` helper request takes an optional `file` field alongside `requested_dir`. The window is still resolved and reused by `distro + folder` (so all files of a repo share one window); when `file` is present the helper reveals it on top — launches append `--file-uri`, and the reuse-existing-window path issues a follow-up `--reuse-window --file-uri`. The WSL entry points are `open-current-dir-in-vscode.sh --file <abs>` and the agent-facing `open-file-in-vscode.sh <file>` wrapper (used to auto-open a generated proposal for review).

### Communication Overview

Three independent channels cross the WSL ⇄ Windows boundary; everything else in the codebase is a layer on top of these three:

1. **Named-pipe IPC** for synchronous requests (`Alt+v` / `Alt+b` / `Ctrl+v` etc.). WSL bash spawns `wezdeck-runtime-cli.exe`, which talks to `wezdeck-runtime.exe` over `\\.\pipe\wezdeck-runtime-v1` and gets a typed response back. Latency budget: ~50-150 ms.
2. **OSC 1337 escape codes** for async nudges (attention ticks, IME-state pushes). The agent CLI or hook script writes the OSC byte sequence to its tty; tmux DCS-wraps it; `wezterm.exe` consumes it and re-renders within one frame. Latency: under one paint frame (~16 ms).
3. **Shared NTFS state files under `/mnt/c`** for poll-style reads where both sides need the data at their own cadence. WSL processes write (hooks, jump scripts), Windows processes read on every tick (Lua status update, helper liveness watcher). Cross-FS routing rule lives in [`performance.md`](./performance.md).
4. **WSL Unix socket** for synchronous reads of Linux-owned data. `wezdeck-runtime.exe` keeps one `wsl.exe -d <distro> --user <user> -- wezdeck-host attach` process. That process connects to `~/.local/state/wezterm-runtime/wsl.sock`. Frames are a 4-byte little-endian length plus one JSON object, the same `version` / `trace_id` / `domain` / `action` / `payload` envelope as the named pipe, answered with `ok` / `status` / `decision_path` / `result`. The socket file is only the kernel endpoint's name; frames stay in pipe and socket buffers and are not written to disk. Linux writes (jump to a pane, open VS Code, clipboard) stay on channel 1. The socket does not embed Lua inside .NET and does not accept a shell string.

**Design rule for channel (3) — continuous maintenance over press-coupled writes.** When a producer writes a `/mnt/c` file that another process is about to read in response to the same user gesture, do not couple the write to the gesture (synchronous "write file → trigger consumer"). The cross-FS visibility of an `os.rename` is not synchronous between WSL and Windows views of NTFS: a reader on the other side of the mount can land on the previous file content for tens to hundreds of milliseconds after the writer has logically completed. Any defensive freshness gate the reader adds to detect stale data ends up firing on the legitimate write→read race and the consumer falls back to a degraded view.

Instead, schedule the write from a periodic source so the file is _already_ recent enough whenever any consumer reads it. WezTerm's `update-status` tick is the natural producer for any data WezTerm derives; throttle to one rewrite per `*_INTERVAL_MS` constant tuned against the data's staleness budget. Keep the press-time write too if you want zero staleness when the producer is awake — both writers should share a single `last_*_ms` so a press resets the throttle. The reader then drops the freshness gate, drops any clever multi-field framing on top of the file, and reads the data structure plainly. Reference incident: commit `defb56b` (`live-panes.json` was written only on `Alt+/` press; menu.sh tripped on the rename-race ≈10% of presses and rendered every popup row as `?/?/...`; the fix was the tick-driven refresh in `attention.maybe_refresh_live_snapshot`).

This rule applies only to channel (3). The named-pipe channel is request/response so it's natively synchronous; OSC is sub-frame and not file-backed; reserve the rule for the file channel.

```mermaid
flowchart LR
  subgraph WSL["WSL · Linux processes"]
    direction TB
    W_LUA["WezTerm Lua handlers<br/>(spawned via wsl.exe)"]
    W_HOOK["agent hooks<br/>agent-attention/emit.sh"]
    W_AGENT["agent CLI<br/>claude / codex"]
    W_BASH["picker / menu / jump<br/>(bash + Go)"]
  end

  subgraph FS["/mnt/c · shared NTFS state"]
    direction TB
    F_ATT[("attention.json")]
    F_LIVE[("live-panes.json")]
    F_FOCUS[("tmux-focus/*.txt")]
    F_CHROME[("chrome-debug/state.json")]
    F_HELPER[("helper-install-state.json")]
  end

  subgraph WIN["Windows · host processes"]
    direction TB
    H_WEZ["wezterm.exe<br/>(GUI + Lua tick)"]
    H_CTL["wezdeck-runtime-cli.exe<br/>(IPC client)"]
    H_MGR["wezdeck-runtime.exe<br/>(control plane)"]
    H_CHR["Chrome<br/>(headless / visible)"]
    H_VSC["VS Code"]
  end

  W_BASH ==>|"cmd.exe shim"| H_CTL
  H_CTL ==>|"named pipe"| H_MGR
  H_MGR --> H_CHR
  H_MGR --> H_VSC

  W_AGENT -.->|"OSC 1337<br/>via tmux DCS"| H_WEZ
  W_HOOK  -.->|"OSC tick"| H_WEZ
  W_LUA   -.->|"wsl.exe args"| H_WEZ

  W_HOOK -- write --> F_ATT
  W_BASH -- read --> F_ATT
  W_LUA  -- "legacy tick" --> F_LIVE
  W_BASH -- read --> F_LIVE
  W_BASH -- write --> F_FOCUS
  H_WEZ  -- "tick read" --> F_ATT
  H_WEZ  -- "tick read" --> F_LIVE
  H_WEZ  -- "tick read" --> F_FOCUS
  H_MGR  -- write --> F_CHROME
  H_MGR  -- write --> F_HELPER
  H_WEZ  -- "tick read" --> F_CHROME

  classDef pipe stroke:#1f6feb,stroke-width:2px
  classDef osc  stroke:#9a6700,stroke-width:2px,stroke-dasharray:5 3
```

Edge legend: bold solid arrows = synchronous named-pipe IPC; dashed arrows = OSC 1337 nudges; thin solid arrows = file reads/writes against `/mnt/c` (the routing rule and per-file rationale live in [`performance.md`](./performance.md)).

### Request Flow

The named-pipe channel above, zoomed in to one Alt+v / Alt+b / Ctrl+v press:

```mermaid
flowchart LR
  A["WezTerm Lua<br/>Alt+v / Alt+b / Ctrl+v"] --> B["runtime.lua<br/>build request + trace_id"]
  B --> C["wezdeck-runtime-cli.exe<br/>request client"]
  C --> D["Named Pipe<br/>\\\\.\\pipe\\wezdeck-runtime-v1"]
  D --> E["wezdeck-runtime.exe<br/>single native control plane"]
  E --> F["Reuse policy<br/>window-cache.json + process/window scan"]
  E --> G["Clipboard service<br/>single STA thread + live read/write"]
  F --> H["Activate existing window<br/>or launch target app"]
  G --> I["return text<br/>or exported image path"]
  H --> J["typed response envelope<br/>domain / action / result_type / result"]
  I --> J
  J --> B
  B --> K["WezTerm action<br/>focus app or paste result"]
```

### Runtime Web API

The browser no longer calls this surface: it serves only the local entry's
desktop adapter ([Posix Host](#posix-host)) — `GET /api/v1/health`,
`/api/v1/rime/stats`, `/api/v1/ime`, `/api/v1/chrome`, `/api/v1/browser`, and
`POST /api/v1/actions/*`. Sessions, tickets, bridge health and diagnostics are
the local entry's own routes. The Go bridge still accepts `workspace.catalog`
and `git.status` for non-Web callers, and `session.focus_target` for the
Runtime's focus action.
A running `serve` closes its socket within 30 s once sync rewrites
`native/wezdeck-host/bin/wezdeck-host` (`upgrade.go`, bridge log line
`exit: binary replaced`); the next `attach` starts the new build, so new
bridge actions never hit a stale dispatch table.
`native/wezdeck-host/build.sh` checks the source digest and binary digest as
well as the version stamp before skipping a build. A matching version stamp
alone does not prove the executable contains the current bridge actions.
`collab.<command>` (`GET /api/v1/collab/<command>`, capability `collab.read`)
runs the read-only `ticket api` (`skills/agent-collab/lib/api.py`);
commands and forwarded query keys are allowlisted on both sides
(`native/wezdeck-host/internal/collab/collab.go`, `collabQueryKeys` in `internal/localhttp/server.go`) — see
[`collab.md`](./collab.md).
`bridge.status` (`GET /api/v1/wsl`, capability `wsl.status`) reports whether
that socket process is answering, plus its socket path and pid. The Web
Console overview shows this as its own status; a missing process is
`available: false` and does not replace the page. The JSON includes every
defined workspace, its repositories, their worktrees, and a `selection` of the
newest ledger path. The Web Console keeps its own last workspace, repository,
and worktree in browser storage and does not follow that ledger selection. A defined workspace with no repositories stays in the
list. The Web Console treats a
missing capability, HTTP error, or schema mismatch on one snapshot as an empty
module with its own status line. A page render error stays inside the console
content area; navigation and the status band keep rendering.
`/events` is a loopback WebSocket
for presence only (the 本机来源 list counts open sockets per origin): its
unconditional 2 s tick no longer triggers refetches, which had overridden every
query's own interval (2026-12-02); typed snapshots refetch on their TanStack
Query intervals. The server binds to loopback only and keeps the Named
Pipe request path unchanged. Browser Origins are checked against the configured
local-development and `https://wezdeck.yuns.love` allowlist. The first Web API milestone is read-only; action
routes must add capability checks and audit fields before they are exposed to
the public Web UI (remote access goes through `wezdeck-host relay` instead, [`remote-access.md`](./remote-access.md)).

### Constraints

- The hot path should stay on one chain: `Lua -> wezdeck-runtime-cli.exe -> named pipe -> wezdeck-runtime.exe -> response`.
- Linux-owned reads from the Windows Runtime go through `wezdeck-host attach`. The binary is `native/wezdeck-host/bin/wezdeck-host` (built by `native/wezdeck-host/build.sh` during sync). A missing binary, dead socket, or attach process degrades that HTTP snapshot to `available: false`; it does not open a new `wsl.exe` per request.
- The Cloudflare-hosted Web Console (`wezdeck.yuns.love`) talks to loopback Runtime over Chrome Private Network Access. Preflight from a public Origin must receive `Access-Control-Allow-Private-Network: true` or the overview marks **Runtime API** offline.
- `wezdeck-runtime.exe` is the single decision point for VS Code directory normalization, Chrome debug instance reuse, clipboard text or image decisions, and foreground-window IME state queries.
- Response types stay explicit: current-window reuse returns `result_type=window_ref`, clipboard reads return `clipboard_text` or `clipboard_image`, IME queries return `ime_state` with flat `mode` / `lang` / `reason` fields.
- Reuse logic depends on persisted cache keyed by **repo family** (`distro|main-worktree-root`), process command-line matching, visible window scanning, and foreground binding compensation. The folder opened is still the live worktree (`--folder-uri`); a cache hit that currently shows a sibling worktree is retargeted in place (`registry_family_retarget`), not discarded.
- `WEZTERM_VSCODE_MAX_WINDOWS` therefore caps concurrent **families**, not worktrees inside one family.
- The VS Code max-window cap (`WEZTERM_VSCODE_MAX_WINDOWS`) counts real top-level editor windows via `EnumWindows` (visible, unowned, non-tool-window, titled), never `Process.MainWindowHandle`: Electron runs every VS Code window under one `Code.exe` process, so `MainWindowHandle` only ever surfaces one of them and would make the cap count ~1 regardless of how many windows are open.
- Before launching or displacing, the helper checks whether the target folder is **already on screen**, by matching `"<folder-leaf> [WSL: <distro>]"` against visible window titles — for every Alt+v, not only when the max-windows cap is hit. Title matching is deliberate: VS Code de-dupes by folder, so `--reuse-window` on an already-open folder focuses _that_ window and leaves the one the helper aimed at untouched — writing the registry as if the aim had held makes it claim a folder lives in a window that never received it, and that lie never self-heals because every later request hits the same bad key. Neither the registry (only knows windows the helper opened or focused) nor command-line matching (Electron: one `Code.exe`, so `matched_process_count` is 0) can see session-restored windows; the title is the only available evidence. Known limits: a custom `window.title` template stops the match, and it degrades to the launch/displace path rather than to anything worse.
- After a cold launch the helper runs **one** poll (`WaitForLaunchedWindow`, ~5s cap) that prefers, in order: a **new** visible hwnd (taskbar already lit), a title-marker hit (VS Code de-duped into an existing window), then a foreground switch to `Code`. As soon as any signal appears it calls `TryActivateWindow` (AttachThreadInput + Alt tap + `SwitchToThisWindow` + `SetForegroundWindow`). The previous serial waits — 4s for foreground, then 4s for cmdline match (always empty on Electron), then 4s for a new hwnd — left Alt+v flashing the taskbar for ~8s before activation even ran.
- The same title marker also gates **registry hits** and **post-displace binds**. A cache hit whose window title no longer contains the marker is discarded (`registry_window_title_mismatch`) and the request falls through to open/displace again. After a max-windows `--reuse-window --folder-uri`, the helper waits briefly for any visible title to show the marker before writing `launchKey`: confirmed on the aim window → normal displace bind; confirmed on a different window → `max_windows_folder_landed_elsewhere` (bind that window, leave the aim window's prior key alone); never confirmed → `max_windows_reuse_unconfirmed_title` and **no** registry write for this folder. Incident that forced the gate: with `WEZTERM_VSCODE_MAX_WINDOWS=7`, Alt+v on a work checkout reused an LRU window still titled for a sibling checkout, registered it as the primary folder, and every later primary Alt+v focused that sibling window until a title-based open rebound the key.
- When that cap is hit and the folder is _not_ already open, the window to reuse is picked by **Z order over the same `EnumWindows` snapshot the cap counted** — last entry wins, i.e. least recently activated. It must not be scoped to the helper's window-cache registry: the registry only holds windows the helper itself launched or focused, and VS Code restores its own session on restart (invalidating every cached `hwnd`), so a registry-scoped pick routinely sees 1-of-N entries and locks onto a single window forever. Z order is the only least-recently-used signal that covers hand-opened and session-restored windows too.
- Clipboard reads and writes must stay in an STA-aware path so Windows data formats remain stable.

## Posix Host

- **POSIX local entry.** `wezdeck-host local` (`wezdeck-local.service`, installed by `scripts/dev/install-local-api.sh`, restarted by `wezdeck-release.sh` after a relay deploy) serves the Web console's host-side API on `127.0.0.1:35793` and calls `dispatch` in-process — the function the Windows Runtime reaches through `wsl.exe … attach`. Mirrored WSL networking makes it the Windows browser's loopback. Source: `native/wezdeck-host/internal/localhttp` (loopback `Host`, Origin allowlist, writes only from the allowlisted non-loopback origin; `web/tests/architecture.unit.test.ts` fails when the read / write / collab allowlists drift from the architecture page or `internal/collab/collab.go`).
- **Capability routing.** It declares `remote.read`, `remote.write`, `collab.read`, `wsl.status`, `web.events`, `clients.read`, `diagnostics.logs`, `terminal.select`, `events` (a presence-only WebSocket that feeds the clients table's `live`), plus the desktop reads below when a platform adapter is wired. It is the page's only loopback entry: `web/src/lib/local-routes.ts` probes it (15 s cache, shared by reads that start together) and sends each capability it declares there; a read that gets no answer forgets the probe so the next call goes to the remote link, a write is never replayed elsewhere, and `session.new` / `session.open` job polls stay where the write went (jobs live in that process). The page never calls the Windows Runtime; it keeps what only Windows can do — `sessions.focus`, `vscode.focus_or_open`, and the data behind the desktop reads — behind the adapter below.
- **Desktop adapter.** What only the GUI host's OS can do is declared by the POSIX entry when it has a platform adapter (`internal/localhttp/desktop.go`, `Desktop` interface): the reads `rime.stats`, `ime.state`, `chrome.state`, `browser.slot` and the actions `sessions.focus` (`sessions/focus`, `sessions/focus_window`) and `vscode.focus_or_open`. `/api/v1/health` reports it as `desktop: {platform, ready}` (`ready` cached 3 s; runtime.log `desktop adapter state` on each change). Under WSL (`WSL_DISTRO_NAME` set) the adapter is the Windows Runtime at `WEZDECK_WINDOWS_RUNTIME_URL` (default `http://127.0.0.1:35791`): exactly those four GET routes (no Origin, 3 s) and three `POST /api/v1/actions/…` (15 s), which the entry checks like any write first — allowlisted non-loopback Origin, JSON object ≤ 64 KiB, `code_command` refused — and then forwards with the page's Origin so the Runtime checks it again (runtime.log `desktop action` with status and elapsed). A down Runtime answers 503 `windows desktop adapter unavailable`. Another platform plugs in its own adapter; one without an adapter declares none of them.
- **The page's entry.** The page takes its health, 就绪 / 离线, uptime, 刚重启 and the restart toast from this entry (`getRuntimeSnapshot`). The status band says Windows 能力不可用 when the entry is up but its adapter is not; 主机 › 状态 lists 本机入口 and Windows 能力 separately. With the entry down the page runs over the remote link like any paired device. The Runtime's own HTTP API (`RuntimeWebServer.cs`) now serves only this entry: `/api/v1/health`, the four desktop reads and `POST /api/v1/actions/*`, no CORS, and 403 to any other request that carries an `Origin` (a browser); local tools without an Origin (`install-headless-runtime-startup.ps1`, `curl`) still read health. Its session / ticket / diagnostics forwarding and `/events` were deleted on 2026-12-02.
- **Environment.** The unit runs `bash -lc` with `WEZDECK_WINDOWS_HOME`, `WEZDECK_WINDOWS_RUNTIME_LOGS` and `WSL_DISTRO_NAME` — the Runtime's bridge environment (`WslBridge.cs`); without the distro name the Windows Terminal probe reports it unavailable. Signals: `bridge_rpc via=http` rows in `relay.log` (the Runtime's bridge writes `via=local`), `source="wezdeck-local"` rows in the WSL `runtime.log` (slow ≥ 500 ms or 5xx requests), browser `local-route` events (`state=posix|none`) in `web-client.log`.
- `posix-local` does not have a native WezDeck Runtime yet.
- When `posix-local` gets a WezDeck Runtime, it should follow the same split as Windows: WezTerm Lua remains a request producer, while a stable per-user native agent owns focus or open logic, clipboard monitoring, reuse policy evaluation, and structured decision logging.
- The preferred install shape is a stable per-user binary outside the synced runtime tree, with platform-specific source under `native/wezdeck-runtime/<platform>/` and a thin bootstrap or installer layer under `wezterm-x/scripts/`.

## Worktree Task

The `worktree-task` runtime creates linked worktrees under the repository parent's `.worktrees/<repo>/` directory and opens them as additional tmux windows in the same repo-family session. Architectural ownership only:

- Tracked profile lives at `config/worktree-task.env`; machine-local agent selection lives at `wezterm-x/local/shared.env` (`MANAGED_AGENT_PROFILE`).
- `WEZDECK_REPO` is required (legacy `WEZTERM_CONFIG_REPO` still accepted); recover with `scripts/runtime/worktree/worktree-task configure --repo /absolute/path`.
- The built-in `tmux-agent` provider executes the agent CLI inside the resolved login shell so PATH and rc files match the user's normal terminal.
- Runtime launch uses a temporary prompt file only long enough to start the new pane; no prompt archive is kept.

Workstations (one linked worktree per direction, directory `<name>` on `dev/<name>`, purpose in the git branch description), reclaim safety rules, branch-naming policy and base-ref strategy: see [`workspaces.md#workstations`](./workspaces.md#workstations).
