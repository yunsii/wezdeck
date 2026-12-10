<h1 align="center">WezDeck</h1>

<p align="center">
  <em>A local-first web workspace for coding-agent conversations.</em>
</p>

<p align="center">
  <strong>English</strong> · <a href="README.zh-CN.md">简体中文</a>
</p>

<p align="center">
  <a href="LICENSE"><img alt="License: MIT" src="https://img.shields.io/badge/license-MIT-blue.svg"></a>
  <img alt="WezTerm: nightly" src="https://img.shields.io/badge/wezterm-nightly-8b5cf6">
  <img alt="tmux: ≥ 3.7" src="https://img.shields.io/badge/tmux-%E2%89%A5%203.7-1f6feb">
  <img alt="Platform" src="https://img.shields.io/badge/platform-linux%20%C2%B7%20macOS%20%C2%B7%20windows%20(wsl)-22d3ee">
  <img alt="Lua" src="https://img.shields.io/badge/lua-5.4-000080">
</p>

> See every agent session in the web console. tmux keeps the work running; open a terminal when you need the real TUI.

This repository is the source of truth for the WezDeck runtime. The GitHub repo is [`yunsii/wezdeck`](https://github.com/yunsii/wezdeck).

WEZ now reads **Web Exchange Zone**: the web is where people and agents continue their conversations. Deck is the workspace for those conversations and their attention states. WezDeck began as a WezTerm configuration; this is its current product meaning, not a claim about the original name.

## Design stance

WezDeck is a **web-first workspace** for conversations with local AI coding agents. Read, send, answer prompts, and return to ongoing sessions from a desktop or phone. tmux hosts the agents, and the selected terminal opens when the full TUI is needed. Three constraints shape every new interaction. They are also **binding agent guidance** in [`AGENTS.md` · Design stance](AGENTS.md#design-stance) / Hard Rules.

| Constraint | What it means in practice |
|---|---|
| **Keyboard-first** | Every new or changed interaction has a keyboard path; mouse is fallback only. The web console and terminal each expose their own shortcuts. |
| **Headless verify for agents** | Agents use the configured browser backend; the CDP path runs headless without stealing GUI focus. |
| **Observable development process** | Hot paths emit structured signals so a day can be reconstructed, latency gated, and habits reviewed — not guessed from memory. Blind features (no badge / log / projector path) are incomplete. |

The third constraint is load-bearing for iteration: web status and logs expose attention and failures, while day/week projectors turn those signals into a reviewable loop. Longer narrative: [`docs/presentations/`](docs/presentations/).

## ✨ Highlights

- **Sessions in one web view** — inspect conversations, send messages, answer prompts, and find work waiting on you from desktop or phone.
- **Persistent tmux execution** — each worktree has a tmux window and agent pane; `agent-launcher.sh` resumes the conversation when its process restarts.
- **Live attention** — agent hooks feed `attention.json`; the web list surfaces waiting, running, and completed sessions.
- **Keyboard paths in the web console** — search with `/`, move through sessions with `j` / `k`, and open the real terminal with `o` on the host.
- **Worktree creation from the web** — 新会话 starts an agent in a linked worktree with its own purpose.
- **Terminal on demand** — WezTerm or Windows Terminal attaches to a chosen tmux pane for direct TUI use or a human-run script.
- **Observable host** — structured Runtime / relay logs and day/week projectors make failures and working habits reviewable.

## 🎛️ Workbench · A day in the loop

> Open the web console, choose a session, and work in its conversation. tmux
> keeps the agent running when the browser or terminal closes.

```text
need arises
  → open the web console → search / or move through sessions with j / k
       └─ no suitable session → New session creates a worktree and agent
  → read, send, and resolve prompts in the same conversation
       └─ direct TUI or human-run script → open its tmux pane on demand
  → verify in the configured browser or VS Code
  → deliver onto origin/HEAD → recycle (next round) / reclaim (direction done)
```

| Stage | Capability | Deep dive |
|---|---|---|
| Find a session | Web list and search; create a worktree when needed | [Workspaces](docs/workspaces.md) |
| Continue after restart | **`<base>-resume`** via `agent-launcher.sh` keeps the pane's conversation | [Architecture · startup](docs/architecture.md#startup-invariants) |
| Work through attention | Web waiting / done / running states and keyboard navigation | [Agent attention](docs/agent-attention.md) |
| Verify | Open the configured browser with **`wezdeck-browser`** or use VS Code | [Browser debug](docs/browser-debug.md) |
| Close the round | Mainline delivery (no PR) → **`worktree-task recycle`** / reclaim | [Maintenance loop](docs/workspaces.md#maintenance-loop-wezdeck-standing-policy) |
| Review the day / week | Timeline + habit report from the same signals | [Diagnostics · timeline](docs/diagnostics.md#workflow-timeline) · [Habit report](docs/diagnostics.md#habit-report) |

## 📡 Observability surface

Three layers share one idea: **if you cannot see it, you cannot improve it.**

### Web attention and host health

Web shows Agent waiting / done / running states and host health. Terminal
emulators provide windows and theme; tmux keeps panes and sessions without a
status bar or custom business shortcuts.

### Structured logs + latency (why did it feel sticky?)

- WSL `runtime.log` + Windows `helper.log` — category-scoped rows (`attention`, `latency`, …).
- Threshold-gated slow host operations and guest resource samples remain available in diagnostics.
- Operator entry: [`docs/diagnostics.md`](docs/diagnostics.md) · author conventions: [`docs/logging-conventions.md`](docs/logging-conventions.md) · report: `scripts/dev/latency-report.sh`.

### Day / week reconstruction (review & optimize)

| Projector | Question it answers | Entry |
|---|---|---|
| **Workflow timeline** | How did I move through workspaces / worktrees / attention / host verify today? | `scripts/dev/workflow-timeline.sh` · [docs](docs/diagnostics.md#workflow-timeline) |
| **Habit report / weekly** | Agent concurrency, skills/MCP/CLI, verify→iterate, hotkey intensity, optional WakaTime / Rime / git churn | `scripts/dev/habit-report.sh` · skill `habit-weekly` · [docs](docs/diagnostics.md#habit-report) |

```bash
scripts/dev/workflow-timeline.sh --summary
scripts/dev/habit-report.sh --days 7
# weekly write-up: load skill habit-weekly → skills/habit-weekly/run.sh
```

## 🧭 How It Works

```
Web console ── local Runtime / remote relay ── tmux session
                                             └─ worktree window
                                                └─ agent pane
                                                     ↑
agent hooks ── attention.json ── web status and notifications
terminal on demand ──────────────┘
structured logs ── timeline / habit projectors
```

Full architecture, ownership boundaries, and the WSL ⇄ Windows channels: [`docs/architecture.md`](docs/architecture.md). Session + interop map (workspace/tab/tmux/worktree/agent/attention ↔ session-bridge ↔ Feishu): [Session & Interop Overview](docs/architecture.md#session--interop-overview).

## ✅ Requirements

| | Required | Notes |
|---|---|---|
| **WezTerm** | optional nightly | Required only for its on-demand client or full GUI mode and Lua canary |
| **Windows Terminal** | optional | Windows/WSL on-demand client; its managed theme covers manually opened default-profile tabs |
| **tmux** | ≥ 3.7 (recommend **3.8**) | DEC sync 3.6+; copy-mode live refresh 3.7+ (`refresh-from-pane`) / 3.8+ (`refresh-now`). Prefer OS/brew when ≥ 3.7; user-prefix `~/.local` only if distro is older (e.g. Ubuntu apt 3.4). Upgrade: `install-tmux-user.sh --force 3.8`. [Install](docs/tmux-install.md) · [Why](docs/ime-flicker-and-sync-output.md) |
| **lua5.4** | recommended | Powers the sync precheck; missing → precheck skipped with a warning |
| **jq** | recommended | Agent-attention writer & focus path; missing → degraded labels |
| **go ≥ 1.21** | optional | For maintainers building the WSL relay locally |
| **python3** | required for Windows Terminal theme | Also used by habit and timeline projectors |
| **bash** | ≥ 4 | macOS `/bin/bash` is 3.2: `brew install bash` and put it first on PATH |
| **flock / setsid** | util-linux on Linux | macOS needs nothing: perl fallbacks ship in `scripts/runtime/compat/` |

Supported runtime modes: `posix-local` (Linux / macOS local terminal) and, on a Windows host, `hybrid-wsl` (the same core inside WSL plus the Windows Runtime, with WezTerm or Windows Terminal on demand). The Windows host is the daily driver; Linux and macOS core paths are verified by the `compat` CI workflow, not by daily use, and macOS has known gaps — see [Platform support](docs/setup.md#platform-support).

## 🚀 Quick Start

```bash
# 1. Seed your machine-local config
cp -r wezterm-x/local.example/ wezterm-x/local/
$EDITOR wezterm-x/local/constants.lua   # runtime_mode, default_domain, shell, …
$EDITOR wezterm-x/local/shared.env      # WAKATIME_API_KEY, MANAGED_AGENT_PROFILE, …

# 2. Sync the runtime into $HOME (writes ~/.wezterm.lua + ~/.wezterm-x/)
skills/wezdeck-runtime-ops/scripts/sync-runtime.sh

# 3. Start the host services (Linux / WSL: systemd user units)
scripts/dev/install-local-api.sh
scripts/dev/install-remote-relay.sh
#    macOS: install-remote-relay.sh --tokens, then install-launchd.sh
#    Windows host only: Runtime startup task, no resident WezTerm window
scripts/dev/install-headless-runtime-startup.sh
#    After unattended reboots, without a sign-in: same script with --boot (UAC once)

# 4. Open the deployed web console on the host
#    This host: https://wezdeck.yuns.love/console/sessions
```

Full setup walkthrough: [`docs/setup.md`](docs/setup.md) · [Remote access](docs/remote-access.md). Optional guards on WSL hosts: [`docs/guest-oom.md`](docs/guest-oom.md) · [`docs/host-disk.md`](docs/host-disk.md).

## 📚 Documentation

**Get started**
- [Setup](docs/setup.md) · [Daily workflow](docs/daily-workflow.md) · [Workspaces](docs/workspaces.md) · [Presentations](docs/presentations/)

**Daily use**
- [Keybindings](docs/keybindings.md) · [tmux UI](docs/tmux-ui.md) · [Agent attention](docs/agent-attention.md) · [Browser debug](docs/browser-debug.md)

**Observability & ops**
- [Diagnostics](docs/diagnostics.md) (latency · [workflow timeline](docs/diagnostics.md#workflow-timeline) · [habit report](docs/diagnostics.md#habit-report)) · [Guest OOM](docs/guest-oom.md) (`Memory·`) · [Host disk](docs/host-disk.md) (`WslDisk·`) · [Logging conventions](docs/logging-conventions.md)

**Internals**
- [Architecture](docs/architecture.md) · [Performance](docs/performance.md) · [IME & sync output](docs/ime-flicker-and-sync-output.md) · [Dev-env troubleshooting](docs/development-environment-troubleshooting.md)

**Releases**
- [WezDeck Runtime](docs/wezdeck-runtime-release.md)

Docs map: [`docs/README.md`](docs/README.md). Agent rules: [`AGENTS.md`](AGENTS.md). Reusable user-level profiles: [`agent-profiles/`](agent-profiles/). Chinese twin: [`README.zh-CN.md`](README.zh-CN.md) — keep in structural sync (repo-hygiene L0 checks heading outline, relative links, fences/tables, and durable tokens).

## 🎨 Brand

Brand SVGs and the geometric construction notes live in [`assets/brand/`](assets/brand/) — see [`assets/brand/README.md`](assets/brand/README.md) for the asset table and proportional rules.

## 📄 License

MIT © Yuns. See [LICENSE](LICENSE).
