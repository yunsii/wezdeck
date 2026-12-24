# Workspaces

Use this doc when you need to understand or edit managed workspaces.

## Workspace Model

Web sessions and tmux worktree windows are the active model. WezTerm no longer creates managed workspaces. For the current ownership rule, see [`architecture.md`](./architecture.md#interaction-layers). The old WezTerm workspace behavior below is retained only as historical context; it is not a current startup contract.

- `default`: WezTerm built-in workspace
- `work`: managed business workspace
- `config`: managed config workspace
- `opensource`: managed open-source workspace (personal / `~/github` projects, bound to `Alt+s`)

## Behavior

- If the target workspace already exists, the shortcut switches to it. The switch runs inside a synchronous WezTerm callback, so its cost shows up directly as key-to-repaint latency — WezTerm cannot repaint the new workspace until the callback returns.
- When the existing tabs already match the configured items in order, the switch fast-paths to `mux.set_active_workspace` and skips the reorder/prune loop, so repeated switches stay roughly constant-time regardless of item count. Without the fast path, a 7-item workspace would pay O(N²) tab matching, per-item `set_title`, optional `MoveTab`, and a final stale-tab scan on every switch, and the delay scales with item count (single-item workspaces such as `config` stay fast either way).
- When the workspace is out of sync (worktree reclaimed, items added or reordered), the next switch pays the full reorder/prune pass once to realign tabs, then later switches return to the fast path.
- If it does not exist, WezTerm creates the workspace window first and then switches to it, opening the first configured project as that workspace's entry window.
- `default` stays the built-in WezTerm workspace at the top level. In `hybrid-wsl`, its WSL tabs still launch into a lightweight single-pane tmux session.
- Non-default managed workspaces use the managed tmux bootstrap with repo-aware session reuse and the shared status layout.
- Each managed project tab boots through `tmux`.
- Each managed git project tab attaches to one tmux session per repo family, even when that repo has multiple linked worktrees.
- Inside that tmux session, each git worktree gets its own tmux window.
- Worktree switching inside that tmux session follows the live git state of the current pane or window layout, so manually created linked worktrees are discoverable without prewritten tmux metadata.
- The `worktree-task` skill creates workstations (linked worktrees) under the repository parent's `.worktrees/<repo>/` directory and opens them as additional tmux windows inside that same repo-family session.
- Web creates, selects and reclaims worktrees. The `worktree-task` CLI remains available for host automation and recovery (see [Workstations](#workstations)).
- A new worktree window has one managed Agent pane. Web-created Agent panes close when the Agent exits; a manual shell split is left alone. Terminal-created managed panes may still fall back to a shell.
- The Web 会话 toolbar opens 终端窗口, a host snapshot of managed tmux windows including shell-only windows. An approved device can create a shell window in the selected tmux session, rename a window, or close a pure shell window after confirmation. A window containing an Agent or another running command cannot be closed through this API; archive its Agent through session.delete. Opening a terminal is local-only. Session info opens the same panel focused on its pane. Window IDs are paired with the tmux socket and revalidated for every write; they are not durable IDs across tmux restart.

Web-created `session-*` worktrees carry an ownership timestamp on their Git branch. Closing their last conversation now attempts to remove the checkout immediately when every conversation there has a matching archive record, Git is clean and delivered, and no session or process uses it; the branch and transcripts remain for recovery. A prior Web-created checkout without the marker qualifies only when its path is exactly `.worktrees/<repo>/session-<16 hex>` and its branch matches `dev/<directory>`. Other unmarked or named workstations are never automatically removed. A checkout kept at close time (for example `in_use` because another shell was still there, or `other_conversation` while a sibling was open) is retried by a sweep once every conversation recorded there is archived and the newest archive is at least an hour old; it does not wait for the 30-day archive window, because resume recreates the checkout from the retained branch. The sweep runs on relay startup and hourly, applies the same clean / delivered / no-process checks, and `worktree_auto_reclaim` records its outcome. Checkouts left on a rewritten history fail the delivered check and stay until reclaimed by hand.
Web 新会话 checks a per-repository limit before allocating another linked worktree: `WEZDECK_REPO_WORKTREE_LIMIT` defaults to 64, counts all linked checkouts but not the primary, and blocks creation when full. Before that, the `sessions` reply carries `repo_capacity` (`repo_capacity.go`, from the 30 s worktree cache) for each listed repository at 80 % of the limit or more (or within 2 slots): the Web console's global banner (top strip, after any host resource alert) shows `<repo>: N/limit` in amber, red when full, and its 查看详情 opens the repository sheet with the reason and how to free slots (会话信息 › 工作树); a `repo_capacity` log row marks each level change. The check and Git creation share a repository lock across host processes; group siblings in an existing checkout do not consume another slot. An archived automatic session whose checkout was removed remains searchable for 30 days. Resume recreates its original path from the retained branch only if the archive marker, ownership marker or exact legacy generated path, and transcript still match; it also observes the same limit. Closing the last conversation can now release an eligible checkout before the 30-day fallback sweep.
- `work` and `config` default to the managed launcher profile from `managed_cli.default_profile`.
- The tracked baseline selects a managed launcher; its actual agent is resolved from the repository setting, then the system setting, then `MANAGED_AGENT_PROFILE` in `wezterm-x/local/shared.env` and the tracked fallback.
- The managed agent startup uses the profile default, and switches to the light variant when `managed_cli.ui_variant = "light"`.
- Managed Agent launches and restarts resolve through `agent-launcher.sh` and the shared typed-resume chain (pane option, durable pin, verified attention entry, then cwd-scoped CLI continue). Web and `worktree-task` select the target worktree; terminal shortcut menus no longer create or refresh Agent panes.
- `session.refresh-current-window` (hotkey `F5`, also palette accelerator `r`) only respawns the focused pane: focus the agent pane to bring the agent back under the resume profile, focus a secondary pane to respawn just that shell. The "primary pane" of a managed window is identified by pane id (the first entry from `tmux list-panes`), not pane index — under this repo's `tmux.conf` (`pane-base-index 1`) the agent pane's index is `1`. Use `refresh-current-session` if you want the whole window rebuilt regardless of focus.
- The pane's `@wezterm_pane_role=agent-cli:<base>` tag is written by managed Agent creation and refresh paths. `@agent_pane_match` remains available to `agent-ctrl-n.sh`, which Web session restart uses; removing terminal `Ctrl+n` does not remove that process-state guard.
- Managed Codex panes pass the resolved permission mode ([Permission Profiles](#permission-profiles)) to `codex --profile <name> resume --last`; the obsolete `MANAGED_CODEX_PROFILE` field is ignored with a warning. Before launch, the managed launcher applies the tracked `auto.config.toml` / `full-access.config.toml` permission templates into `CODEX_HOME` as regular files (managed keys only; Codex runtime keys on the host copy are preserved; leftover symlinks into the checkout are converted). Failure to apply the selected overlay stops the launch with an actionable error. The base `~/.codex/config.toml` remains the shared configuration and the profile overlays only change permission behavior. Set `full-access` only for an explicitly trusted personal workstation.
- Profile command strings are sourced from `config/worktree-task.env` (repo-level) and `~/.config/worktree-task/config.env` (user-level). The Lua baseline in `wezterm-x/lua/constants.lua` only carries bare fallbacks used when no env file populates them, so both WezTerm workspace panes and worktree-task quick-create windows read the same single source of truth; edit the env file to change every surface at once.
- Naming convention asymmetry: shell-side reads use the literal `<base>-resume` form (hyphen) to derive `WT_PROVIDER_AGENT_PROFILE_<UPPER>_RESUME_COMMAND` env keys, while the Lua env parser in `wezterm-x/lua/config/managed_cli.lua` normalizes the captured profile name with `[^a-z0-9]+ → _`, so the registered Lua key is `<base>_resume` (underscore). The workspace-open resolver in `wezterm-x/lua/constants.lua` looks up `<base>_resume`. If you add a new managed agent profile, update both sides or `default_resume_profile` will silently fall back to the bare profile.

  Resolution chain (each arrow names the consumer that owns the next link):

  ```mermaid
  flowchart LR
    ENV[("config/worktree-task.env<br/>WT_PROVIDER_AGENT_PROFILE_<br/>CLAUDE_RESUME_COMMAND=...")]
    SYNC[("&lt;runtime_dir&gt;/<br/>repo-worktree-task.env<br/>(NTFS-readable mirror)")]
    LUA["wezterm-x/lua/<br/>config/managed_cli.lua<br/>parses + normalises<br/>'-' → '_'"]
    REG{{"managed_cli.profiles<br/>['claude_resume']"}}
    DEF["constants.lua<br/>default_resume_profile<br/>looks up 'claude_resume'"]
    LAUNCH(["Web / worktree-task /<br/>managed reopen / restart"])

    ENV -->|"wezdeck-runtime-ops<br/>(P0 step)"| SYNC
    SYNC -->|"io.open from<br/>wezterm.exe Lua"| LUA
    LUA -->|"register"| REG
    REG -->|"name lookup<br/>(underscore)"| DEF
    DEF -->|"resolved command<br/>(sh -c 'claude --continue<br/> || exec claude')"| LAUNCH

    SHELL["shell side<br/>reads &lt;base&gt;-resume<br/>(hyphen)"] -.->|"derives env key"| ENV

    classDef warn fill:#fff8c5,stroke:#9a6700
    class LUA,SHELL warn
  ```

  The two yellow nodes are where the hyphen / underscore split lives — they read the same env file but address it through different name shapes. Skip the sync step (top arrow) and the entire NTFS mirror is missing, so `claude_resume` never registers and workspace open falls back to bare `claude` (no `--continue`).

- Hybrid-wsl env file pickup: `config/worktree-task.env` is copied into `<runtime_dir>/repo-worktree-task.env` at sync time and `constants.lua` reads that local copy first. Necessary because `repo-root.txt` stores a WSL-native path (`/home/yuns/...`) which Windows-side wezterm.exe cannot resolve via `io.open`. Without the local copy, the env-only `<base>_resume` profiles would never register and workspace open would fall back to the bare profile.
- Managed agent commands run inside the resolved login shell so workspace startup sees the same shell environment as your normal terminal sessions.
- Raw `command = { ... }` overrides still bypass the managed launcher profile entirely.
- Existing tmux worktree sessions are reused as-is. Changing the launcher affects newly created or recreated sessions.
- **Focus restore on reopen.** `open-project-session.sh` prefers the access ledger's last worktree path, then the active tmux window, then the configured cwd. If the remembered worktree has no window after a restart, it recreates that window on demand; Web lists and opens other worktrees.
- **Cold WSL recovery.** `scripts/dev/install-tmux-session-persist.sh` installs a user service that rebuilds managed tmux sessions on WSL startup and a one-minute snapshot timer. The restore unit retries failed starts up to three total attempts within 15 minutes and stays active after success so tmux and its panes survive. Relay can connect while recovery is still running. The snapshot timer waits for a successful restore before replacing the pre-boot snapshot. Both units put `~/.local/bin` first so cold start uses the installed tmux 3.8 instead of systemd's `/usr/bin/tmux` 3.4, which rejects `C-MouseDrag1Empty`. systemd gives the restore unit no WSL interop PATH either, and the tmux server it starts passes its PATH to every pane, so restore first borrows the Windows entries from a `wsl.exe --exec printenv PATH` child (`restore interop path added=N` in `runtime.log`); otherwise `wsl.exe`, `code` and `explorer.exe` are missing in restored panes. It also accepts project sessions recovered by hand under the `wezterm_*` / `wezdeck_recovered_*` names and Web-created `worktree_task_task_*` sessions when their windows point at Git worktrees. The snapshot at `~/.local/state/wezterm-runtime/state/tmux-sessions.json` records window order, worktree path, pane role, focus, and each pane's own conversation id; durable pins distinguish windows within one worktree instead of sharing a primary-slot id. Blank Web conversations retain their temporary ID so local browser drafts remain reachable after restoring a pane. Before any pane is rebuilt, restore trims the zero-filled tail a hard WSL stop leaves on transcripts changed in the last 24 hours (`scripts/runtime/transcript-tail-heal.py`: the NUL run and any torn line before it, torn bytes kept in a `<file>.torn-<stamp>` sidecar), so a resumed agent does not append onto an unparseable line (26 transcripts after the 2026-12-23 restart); `transcript tail healed` / `transcript tail scan` rows in `runtime.log` count them, and `heal` runs it alone. Records the stop never wrote to disk are lost. Conversations with a verified transcript restore **dormant**: the window comes back as a shell with its pane pin, agent role and `@wezdeck_dormant=1`, rebound into the Web catalog, and no agent process starts until a message is sent to that session (the Web has no 恢复 button; the send resumes it via `session.restart {recover:true}`'s recovery, see [remote sessions](remote-sessions.md)). Starting every saved agent at boot once held 120 of 128 inotify instances (2026-12-12) for panes nobody was looking at. `restored managed sessions … dormant=N` in `runtime.log` counts them. Blank Web drafts, grouped-debug windows and agents without a transcript still start at once, with the transcript ID injected into the managed resume command. The operator command `activate` starts every dormant window with a verified transcript, original profile, and unique session id. Disabled profiles stay shells unless that window carries an explicit grouped-debug marker; duplicate ids stay shells for review. A busy turn in the last snapshot is rebound to the new pane as idle with an interruption marker, so the web detail shows it for review instead of presenting the old work as still running. After restore, `reconcile` binds every live agent with a verified pane pin to the Web attention catalog without changing its running/waiting state; only a dirty Grok pane without a pin may discover its cwd-scoped id. Clean untracked agent panes are not guessed. CLI process memory and a half-executed tool call cannot be restored. `bash scripts/runtime/tmux-session-persist.sh status` reports the snapshot; `save`, `restore`, `activate`, `reconcile`, and `heal` are idempotent operator commands. The timer may miss the last minute of layout changes before an abrupt crash. On a Windows host, WSL itself starts only at sign-in unless `install-headless-runtime-startup.sh --boot` installed the boot task ([setup](setup.md#windows-host-hybrid-wsl)).
- For a selected conversation, 会话信息 › 复制 WSL 会话接力命令 copies a PowerShell command that starts WSL and runs `wezdeck session relay <id>`. It attaches to a live pane or starts a new Agent conversation with a handoff brief after the old pane is gone; the original transcript is preserved. See [`cli.md#session-relay`](./cli.md#session-relay).
- `workspace.open()` opens only its first configured entry window immediately. Wider navigation is expected to happen inside tmux.

### Agent selection layers

Two levels, most specific wins:

| Layer | Where | Example |
|---|---|---|
| **Repository default** | `~/.config/wezdeck/repo-agents.json` | one checkout uses `codex` |
| **System default** | `~/.config/wezdeck/system-agent`, then `MANAGED_AGENT_PROFILE` in `wezterm-x/local/shared.env` (else `WT_PROVIDER_AGENT_PROFILE` / `claude`) | every repository without an override |

### Managing defaults

`我的 › 智能体` sets the system default; clearing it follows the machine's
`MANAGED_AGENT_PROFILE`. `我的 › 仓库` sets one repository or selects several
for one atomic change. Clearing a repository setting follows the system
default. Both files are private (0600). Changes affect newly started Web and
terminal sessions; existing agent processes keep their profile. An explicit
agent chosen while creating one Web session affects only that session. The
browser remembers the last repository, but no longer stores an agent default.

The `repos` response includes resolved `agent_profile`, `agent_source`
(`system` or `repo`), `system_agent_profile`, and `settings_error`.
The new-session form shows the system profile beside the selectors. A damaged
repository settings file leaves the repository list visible, but new-session
requires an explicit agent selection until the file is repaired. `session.new`
validates and records the resolved profile before queueing; the form, progress
page, and `creating_jobs` row show the same agent. `repo.agent.set` is a signed
write for approved devices. It locks a separate file across host processes
before read-modify-write; `repos` updates are validated together and saved
once. Writes log `event=repo_agent` with scope, count, and profile.

The old `items[].launcher` profile value is ignored by managed terminal
launches. Move any intentional per-repository choices into `我的 › 仓库` and
remove those launcher overrides from `wezterm-x/local/workspaces.lua`.
Workspace/item `permission_profile` is retired the same way (2026-12-02): set
the permission mode per agent in `我的 › 智能体` instead (see
[Permission Profiles](#permission-profiles)). A repo-scoped full-access meant
for one agent reached whichever agent the repository setting launched there.

```lua
config = {
  defaults = {
    launcher = managed_launcher,
  },
  items = {
    { cwd = '/home/you/github/wezterm-config' },                 -- inherits system default
    { cwd = '/home/you/github/special' },
    { cwd = '/home/you/github/legacy', command = { 'bash' } },   -- no managed agent
  },
}
```

- **WezTerm first-open** passes a managed launcher through
  `open-project-session.sh`, which resolves the repository and system defaults
  on the WSL host at startup. No runtime sync is needed after changing them.
- **Managed entry points** (Web, `worktree-task`, restart and cold-spawn)
  resolve the same repository and system defaults. Linked worktrees inherit the
  main checkout's repository setting. `workspace-agent-map.tsv` is no longer
  generated or read.
- Registered profiles today: `claude`, `claude_sub2api`, `claude_kimi`, `codex`, `grok`, `agy` (each with a `_resume` Lua key / `-resume` shell form). Add new ones in `config/worktree-task.env` + `scripts/runtime/agent-launcher.sh`.

### Agent list and quota

`我的 › 智能体` lists each agent in three lines: name (`默认` on the
effective system default), model · permission mode (or 已停用 / 未配置), and
the note when there is one. The row's right edge shows the remaining quota of
the tightest window (`7d 剩 18%`, amber from 75 % used, red from 90 %),
`额度受限` when the latest call failed on a limit, plan or balance error, else
nothing. The detail repeats each window with its reset time, then model,
permission mode and availability. The open agent is the URL hash, so the
system back returns from a phone detail to the list (no in-page back button;
[`web-pwa.md`](web-pwa.md) "Back"). j / k walk the list on a wide screen, `y`
copies the open agent's reference (the per-row `#` button is gone). Every
setting is an optimistic write (`useProfileWrite`, `web-write` trace):
shown at once, rolled back with a toast on failure; only Kimi's key write
keeps its progress button.

Quota comes from `agent.profiles {quota: true}` (`agent_quota.go`), refreshed
every minute while the page is open:

| Agent | Source |
|---|---|
| `claude` (subscription) | statusLine snapshots, 5 h / 7 d ([Account limits](remote-sessions.md#account-limits)); gateway sessions never carry `rate_limits` there |
| `agy` | its statusLine quota buckets |
| `claude_sub2api` | the gateway's `GET <ANTHROPIC_BASE_URL>/v1/usage` with the same key (sub2api's CC Switch endpoint): windows and remaining USD for a key with limits; a subscription-group key often answers only plan and today's spend. Cached 60 s in `~/.local/state/wezdeck/agent-quota/sub2api.json` (masked key only) |
| every Claude-family profile | fallback: the newest transcript under its config root — when its latest turn ended on an API error (`You've hit your 5-hour limit`, `403 No active subscription`), that error and its time; hidden once a newer limits snapshot exists |
| `claude_kimi`, `codex`, `grok` | no usage endpoint (Codex rollouts carry plan limits only with ChatGPT login); like a sub2api subscription key, they rely on the transcript-error fallback by choice — no retry, no probe call |

### Agent login expiry

A Claude subscription login has a fixed end; past it every session fails with
`Login reached its time limit · Please run /login` (2026-12-17). The host reads
that end (`refreshTokenExpiresAt` in `~/.claude/.credentials.json`, the same
instant `claude auth status` prints as `loginExpiresAt`; `agent_login.go`,
never the tokens; an internal field, so a CLI that renames it silences this
alert) with each `host.resources` read and the relay's 30 s check:

That instant is the *latest* end: `claude auth status --text` prints a range
(`between 2027-01-10 and 2027-01-13`), and the
[official docs](https://code.claude.com/docs/en/authentication#check-when-a-stored-login-ends)
say to sign in before the earlier date. Lead times therefore count from the
earlier one, taken as three days before the latest (observed, not documented).

| Before the earlier date | Banner | Push (`agent_login`, on by default, 我的 › 通知) |
|---|---|---|
| ≤ 3 days | warning | once |
| ≤ 24 hours, and through the range | critical | once |
| past the latest date | critical, until a new login | once |

The banner opens 我的 › 智能体 › Claude, whose 登录 section shows both dates. A
new `/login` clears it. If the CLI drops the credentials at the end, the last
end seen (`~/.local/state/wezdeck/agent-login.json`) keeps the alert; a logout
before the end raises none. Logs: `agent_login` (level changes, `outcome=emit`).

### Permission Profiles

Agent family and permission mode are separate fields, both managed in the
Web console like the repository agent: the permission mode is set per agent
in `我的 › 智能体` › 权限模式 (Auto / 完全访问; `agent-profiles/<id>.json`
`permission`, plus optional per-repository overrides in `repo_permissions`
keyed by canonical main checkout path — scoped to that agent so enabling
`full-access` for Agy on one repo never spills onto Claude or Codex there;
saved through `agent.profile.settings`; unset is Auto). There
is no machine or workspace default any more: `MANAGED_AGENT_PERMISSION_PROFILE`
in `shared.env` / `shell-env.d` and item `permission_profile` are ignored.
`agent-launcher.sh`, where every launch path ends, resolves the mode:

1. `inline` — a resume restart keeping or switching the pane's mode
   (`session-restart.sh`, `--permission auto|full-access` or
   `@wezdeck_agent_permission_profile`);
2. `session_record` — resuming a known conversation (history open, cold
   restore, F5, typed resume) uses the mode it started with or was switched to
   (`sessions.json` chat `permission`; `base` means no profile);
3. `repo_agent_setting` — this agent's per-repository override
   (`repo_permissions[<main_repo_root>]`, inherited by linked worktrees);
4. `agent_setting` — the agent's default Web setting, for new conversations;
5. `default` — Auto.

A conversation keeps its mode for life unless explicitly switched in place
by clicking the mode pill under the Web composer (`session.restart {permission}`),
which saves that repository's override for the current agent (`repo_permissions`),
updates `sessions.json`, and respawns the agent resuming the same conversation.
Changing an agent's Web default or repo override in `我的 › 智能体` only
affects new conversations. The boot row in `category=primary_pane` logs
`permission_profile`, `permission_resolution` and `permission_source`. A
Claude full-access launch asks once at the terminal to accept Bypass
Permissions mode; until then the relay refuses Web sends and keys to that
pane (its preselected "No, exit" would end it). The current adapters are:

| Agent | `auto` | `full-access` |
|---|---|---|
| Claude / `claude_sub2api` / `claude_kimi` | base Claude settings | `--permission-mode bypassPermissions` |
| Codex | `~/.codex/auto.config.toml` | `~/.codex/full-access.config.toml` |
| Grok | base Grok settings | `--always-approve` |
| Agy | `--mode auto` | `--dangerously-skip-permissions` |

Codex overlays are host-owned regular files maintained by
`scripts/dev/apply-codex-permission-profiles.sh` (permission-key upsert from
tracked templates); they inherit the base `~/.codex/config.toml` for model,
provider, hooks, and MCP settings. Managed launcher startup applies the
selected Codex overlay before launch. Permission resolution is logged in
`category=primary_pane` as `permission_profile` and `permission_resolution`.

## Workstations

Every linked worktree is a **workstation for one direction** (`ux`, `ci`, `i18n` …), reset onto `origin/HEAD` each round while retaining its Agent context and caches. The old `dev-` / `task-` / `hotfix-` lifecycle kinds are retired.

| Worktree | Directory | Branch | Round reset | End |
|---|---|---|---|---|
| primary | the repo root | default (`master` / `main`) | `worktree-task recycle` | never |
| workstation | `.worktrees/<repo>/<name>` | `dev/<name>` | `worktree-task recycle` | Web reclaim or `worktree-task reclaim` after clean/delivered checks |
| ticket | `ticket-*` (agent-collab) | the ticket's | — | `ticket close` + `ticket gc` |
| OpenClaw | `claw-*` | `claw/…` | — | `claw-worktree.sh reclaim` |

- **Purpose.** Each workstation carries a one-line purpose in its git branch description (`branch.dev/<name>.description`). Web edits it through `worktree.describe`; the host CLI offers `worktree-task describe --set TEXT` / `--clear`. When the checkout has switched to another branch without a description (a `hotfix/…` delivery branch), the purpose of `dev/<name>` still applies, so the session stays in its group; an edit writes both branches.
- **Names.** The name becomes the directory and branch, so it needs letters or digits (a Chinese-only name is refused: put that in the purpose); a `dev-` / `dev/` typed out of habit is dropped; `ticket-` / `claw-` are reserved. A taken name — an existing directory, an existing `dev/<name>` branch, or an old `dev-<name>` directory — is bumped to `<name>-2`, `-3` … on both. `lib/workstation.sh` (`wt_workstation_plan`) is the one rule; the prompt's preview and the creation run it, and the web console mirrors it for its preview.
- **Workstations from before 2026-11-25** keep their `dev-<name>` directories because transcripts and resume pins are keyed by path. Web drops the prefix for display; tmux window names keep the path name.
- **Creating one:** Web 新会话 (`session.new {repo, name, description, prompt}`) or host CLI `open-task-window [--description TEXT] [--no-attach] -- <name>` / `worktree-task launch --title NAME [--description TEXT]`. They branch from fresh `origin/HEAD` and launch through the managed Agent profile.
- **Directions with several workstations.** Reusing a direction with busy slots creates `ux-2`, `ux-3` and so on, each with its own directory, branch and transcript. The direction membership is recorded in `branch.dev/<name>.workstationDirection`; Web previews the next slot.
- **Idle and reuse.** A slot is **idle** when its git half holds — `worktree-task idle`: no uncommitted changes beyond recycle's allowlisted leftovers, and the tip is in `origin/HEAD` (an ancestor, or its content absorbed by a squash; pushed-only is *not* idle, since recycle rewrites `origin/<branch>`) — and its agent is neither mid-turn nor waiting on you (attention). How long since it was touched does not count. The web console's 新会话 is **message-first**: the sheet opens on a location bar (default = latest-visited direction with an idle slot) plus the first message; tapping the bar opens the place layer (`workstations` read: directions newest visit first, each with its slots' states), and "+ New direction" is a third layer for name + purpose. A direction with an idle slot reuses it — `reuse-workstation <path>` fetches and checks idle again (refuses with the reason, exit 3), makes sure the window exists (`worktree-task launch --existing`), then `worktree-task recycle --fresh-agent`: same directory, branch and purpose on the latest `origin/HEAD` with a blank agent; the last conversation stays resumable. A direction whose slots are all busy opens one more; a new name starts a new direction. A slot is never renamed to serve another direction.

The web conversation's `工作树 N` status entry opens its worktree overview in
one step: a bottom sheet on phones, an anchored upward list on wide screens.
Directions show their name, purpose and slots; the main checkout and ticket /
OpenClaw trees remain visible under 其他. Each row shows state, branch and path
with a copy action. Opening a workstation shows its details: an approved
device can edit that slot's purpose, open an existing session or start another
session in its group. Primary, ticket and OpenClaw trees stay read-only here.
An approved device can recycle an idle, delivered workstation onto the latest
default branch (restarting its agent), or remove the checkout while keeping
its branch and conversation history. Both actions ask for confirmation and
recheck the selected HEAD, clean state and agent activity on the host; a
checkout still used by a process cannot be removed. Open, result, select,
describe, recycle, remove, navigate and copy leave
`worktree-view` diagnostic trace events without recording paths.

```mermaid
flowchart TD
  P["primary checkout<br/>repo root · master"] -->|"Web 新会话<br/>name + purpose"| W["workstation &lt;name&gt;<br/>branch dev/&lt;name&gt;<br/>purpose = branch description"]
  P --> RCP["worktree-task recycle<br/>primary → origin/HEAD"]
  W -->|"round delivered onto origin/HEAD"| RC["worktree-task recycle<br/>reset --hard origin/HEAD<br/>align branch to dev/&lt;name&gt;<br/>sync origin/dev/&lt;name&gt;"]
  RC -->|"next round"| W
  W -->|"direction done: Web reclaim"| C1{"clean and delivered?"}
  C1 -->|"no"| X["Refuse"]
  C1 -->|"yes, confirmed"| Z["worktree-task reclaim<br/>git worktree remove<br/>delete branch if merged<br/>close the tmux window"]
```

### Branch naming

Workstation branches are `WT_POLICY_BRANCH_PREFIX` + name (`dev/` by default). A name such as `ci fix` becomes `.worktrees/<repo>/ci-fix/` on `dev/ci-fix`. New branches use `--no-track`; legacy per-type prefix keys are rejected.

### Base ref strategy

The default `WT_POLICY_BASE_REF_STRATEGY=origin-default-branch` performs `git fetch origin` then branches off `origin/HEAD`. This insulates new worktrees from the primary worktree's current checkout AND from local divergence with origin. New workstation branches are created with `--no-track`: `origin/HEAD` is only the start point, not the branch upstream, so `git status` does not compare a fresh workstation branch against `origin/main` / `origin/master`. The branch gets an upstream only after the normal first push (`git push -u origin <branch>`). `git fetch` never creates `origin/HEAD`, so when it is missing (repos made by `git init` + `remote add` rather than `git clone`) the launch runs `git remote set-head origin -a` itself and logs `origin/HEAD was missing; set from remote` (category `task`); it fails only if the remote reports no default branch. Repos without a remote fall back to `WT_POLICY_BASE_REF_STRATEGY=primary-head` (set explicitly in their env file or pass `--base-ref HEAD` per launch).

### Maintenance loop (wezdeck standing policy)

**Why linked worktrees exist here:** **change isolation** (parallel agents / dirty WIP / rollback risk) — not review ceremony. **All changes are judged against the default branch (`origin/master` / `origin/HEAD`).** A workstation is a disposable checkout of mainline plus its direction's context, not a second source of truth.

**Invariant (must hold whenever a round is idle):**  
`primary master` == `origin/HEAD` == every workstation's `dev/<name>` tip (and preferably `origin/<same-dev-branch>` after recycle sync).  
A workstation branch that lags mainline is **out of policy**, not an acceptable resting state.

**Delivery is mainline-direct: no PR.** wezdeck is personal mainline (project [`AGENTS.md`](../AGENTS.md) "Default-branch delivery"): after acceptance, push (or ff) onto `master` / `origin/HEAD` as efficiently as possible. Do not open a pull/merge request, do not ask “merge to main?”, and do not keep the only copy of the work on `dev/*`.

Standing loop after finishing a round on a workstation:

1. **Deliver onto mainline (no PR)** — commit and push so the tip lands on `origin/HEAD` through a fast-forward. For Web and relay releases, use `scripts/dev/wezdeck-release.sh --land HEAD` from the committed workstation to integrate and publish under one shared lock. If another workstation landed first, rebase this worktree onto `origin/master`, or pass `--squash` explicitly to land its net change as one new commit. Before landing, fold throwaway micro-commits into logical ones.
2. **Recycle the workstation immediately** — a waited `wezdeck-release.sh --land HEAD` records a durable close-out and recycles a clean, unchanged source after deployment; a process interruption can be recovered by its independent watcher or the next release. Check `wezdeck-release.sh status` for skipped or failed close-outs. `--no-wait` leaves it for manual close-out. For a standalone round, run **`scripts/runtime/worktree/worktree-task recycle -y`** to reset it onto `origin/HEAD` so its `dev/<name>` **stays in sync** with mainline (same tip). Do not leave `dev/*` behind “until next time”.
3. **Primary checkout** — keep `~/github/wezterm-config` (or the machine’s `WEZDECK_REPO`) on `master` tracking `origin/master`. After delivery (or when primary lags), run the same **`worktree-task recycle`** on the primary tree to hard-reset the default branch onto `origin/HEAD`; PATH, `agent-tools.env`, and platform skills should resolve against that primary tree.

If mainline moved elsewhere (another session pushed `master`) while a workstation sat idle, **recycle (or ff-reset onto `origin/HEAD`) before starting new work** on that workstation — same invariant.

Do **not** leave user-level skills / `WEZDECK_REPO` pointed at a stale workstation after the round is closed. A workstation whose direction is done ends with **reclaim**.

### Recycle (primary or workstation round reset)

Agents use **`scripts/runtime/worktree/worktree-task recycle`** directly; its own guards check the target, dirty files, branch, and remote sync. Use `--dry-run` when the effect needs inspection, then `-y` after the user has authorized the reset or as the standing close-out after mainline delivery. Do not use a bare `git reset`. After a delivered round, recycle is the **default** close-out (see [Maintenance loop](#maintenance-loop-wezdeck-standing-policy)), not an optional cleanup.

`worktree-task recycle` is a **fast path**: `git fetch` → dirty check → hard-reset onto `origin/HEAD` → sync `origin/<branch>` to the same tip. The old **delivered / content-absorbed** gate is **off by default** (opt in with `--require-delivered` / `WT_RECYCLE_REQUIRE_DELIVERED=1`; reclaim still uses the full delivery check). A workstation's branch is forced to its slug mapping (`ux` → `dev/ux`, an old `dev-ux` directory → `dev/ux` too; opt out with `--keep-branch-name`). The **primary** checkout is allowed: it resets the default branch (`master` / `main`) onto `origin/HEAD` and ensures upstream matches. Remote sync uses fast-forward or `--force-with-lease` when the remote still holds the pre-reset tip; opt out with `--no-sync-remote` / `WT_RECYCLE_SYNC_REMOTE=0`.

Typical invocation (prefer the skill runner from agents):

```bash
scripts/runtime/worktree/worktree-task recycle --dry-run
scripts/runtime/worktree/worktree-task recycle -y --task "next: wire recycle hotkey"
```

Project init is **not part of recycle** — follow-up tasks bootstrap what they need. The retired skill's optional `--with-init` and post-recycle hook are no longer invoked.

Behavior:

- Accepts the primary worktree **or** any workstation; refuses `ticket-*` (agent-collab) and `claw-*` (OpenClaw), which their owners close.
- Refuses dirty trees except allowlisted debug leftovers (`WT_RECYCLE_CLEAN_GLOBS`, default `.ticket` / `.scratch` / `*.orig` / `*.rej` / `.task-brief.md`) and `--force`.
- Optionally prunes local branches that match `WT_RECYCLE_TEMP_BRANCH_PREFIXES` (default `backup/,tmp/,wip/,scratch/`), are ancestors of `origin/HEAD`, and are not checked out elsewhere (linked trees; off on primary unless `WT_RECYCLE_PRUNE_ON_PRIMARY=1`).
- Writes a `backup/<branch-slug>-<timestamp>` tip before reset when HEAD is not already on the base (or when the branch name will change).
- `git reset --hard` / `git switch -C` onto `origin/HEAD` at the target branch; linked trees never track the default branch. Default remote sync then pushes `origin/<branch>` to the same tip and sets upstream there.
- `--task` / `--title` prints the next-round text in recycle stdout and `runtime.log` only; it does **not** write a worktree file (legacy `.task-brief.md` is deleted if still present) and does **not** inject an agent prompt.
- Does not delete Claude transcripts. **`--fresh-agent`** unpins typed resume for the worktree’s live tmux window and cold-respawns its active pane with `WEZDECK_FORCE_FRESH_SESSION=1` (skips typed id and cwd `--continue` / `resume --last`) — one step instead of manual `Ctrl+Shift+n`. An agent active pane goes through `session-restart.sh --fresh`, so its blank session immediately has a real / `pending-<uuid>` card and the old entry points to it with `cleared_to`; a non-agent secondary shell keeps the original `tmux-reset` path. When called from the target pane, the respawn is skipped so the agent can finish reporting. Soft-skips when no tmux window is open. Does not run `sync-runtime`.

### Reclaim safety

Deleting the last Web session in a generated `session-*` checkout checks local
files and delivery before closing its pane. A clean, delivered checkout is
removed automatically when no other pane or process uses it. Uncommitted files
or commits not confirmed on the default branch leave the session open until the
user chooses in a second confirmation: keep the checkout or remove it. When
the checkout cannot be inspected, the second confirmation offers only keep. The
second request carries the reviewed HEAD and a digest of tracked and untracked
content; any change refuses removal before the Agent is closed. Forced removal
keeps the local branch and conversation transcript, but discards uncommitted
and Git-ignored files. Squash detection accepts only changed paths whose final
content matches the default branch; another edit to the same path is not proof
of delivery.
Other conversations or panes in that checkout, or an independent process,
prevent forced removal.

`worktree-task reclaim` and Web reclaim refuse the primary, dirty or undelivered worktree. Delivery means merged into `origin/HEAD` (including content absorbed by squash/rebase) or pushed to `origin/<branch>` without local commits ahead. A pushed but unmerged branch remains recoverable; transcripts are preserved.

## Web Dependencies Across Worktrees

`web/node_modules` is large across many linked worktrees even though pnpm
hardlinks some package files into its store. For a worktree whose
`web/package.json` and `web/pnpm-lock.yaml` match the primary checkout exactly,
`scripts/dev/web-worktree-deps.sh link` adds an ignored symlink to the primary
`web/node_modules`. Existing real dependency directories are left untouched.
Use `web-worktree-deps.sh build|unit|dev` to run Vite/Vitest with
`--configLoader runner`; this keeps their temporary config files out of the
shared dependency tree. For `dev`, the helper also allows Vite to read asset
files from the shared dependency path; without this, SSR can return
`ERR_DENIED_ID` for fonts behind the symlink. A worktree changing dependencies needs its own
`pnpm install`. The script refuses a mismatched manifest, so it cannot silently
test against the wrong package set. No existing worktree is pruned by this
workflow.
On 2026-11-29, 29 linked wezdeck worktrees included 19 real Web dependency
directories; one combined `du` invocation (which deduplicates hardlinks)
accounted for about 15 GiB. Individual `du` values cannot be summed because
pnpm package files share inodes across directories. Link only a checkout with
matching manifests; reclaim old real dependency directories separately after
confirming that checkout is not building or running a dev server.

## File Ownership

- `wezterm-x/workspaces.lua` is the tracked public baseline.
- `wezterm-x/local/workspaces.lua` is the gitignored private override file for your real project directories.
- `wezterm-x/local.example/workspaces.lua` is the tracked template you should copy before editing local values.
- `config` is defined in the tracked baseline and points at the primary worktree root for the synced repo family.
- The managed launcher scripts still run from the synced checkout while it exists, so testing a linked worktree does not add another top-level WezTerm tab.
- If that synced linked checkout is later reclaimed, managed workspace launchers fall back to the repo family's primary worktree.
- `work` is intentionally empty in the tracked baseline until you define your private directories in `wezterm-x/local/workspaces.lua`.

## Edit Rules

Edit `wezterm-x/workspaces.lua` when you need to change:

- shared workspace semantics
- the default launcher for that workspace
- tracked workspace names such as `config`

Edit `wezterm-x/local/workspaces.lua` when you need to change:

- your private project directories
- machine-specific workspace overrides
- raw per-project command overrides that should bypass the managed launcher
- optional per-item `title` for the WezTerm tab display name (defaults to the cwd basename; does not rename the checkout dir or the tmux session id)

Example local override (minimal — full template with `work` + `opensource` + `config` lives in `wezterm-x/local.example/workspaces.lua`):

```lua
local wezterm = require 'wezterm'
local runtime_dir = _G.WEZTERM_RUNTIME_DIR or (wezterm.config_dir .. '/.wezterm-x')
local constants = dofile(runtime_dir .. '/lua/constants.lua')

local managed_launcher = nil
if constants.managed_cli and constants.managed_cli.default_profile then
  managed_launcher = constants.managed_cli.default_profile
end

return {
  work = {
    defaults = {
      launcher = managed_launcher,
    },
    items = {
      { cwd = '/home/your-user/work/project-a' },
      { cwd = '/home/your-user/work/project-b' },
      { cwd = '/home/your-user/work/project-c', command = { 'bash' } },
    },
  },
}
```

- Launcher profiles live in `wezterm-x/lua/constants.lua` under `managed_cli.profiles`.
- Machine-local profile selection belongs in `wezterm-x/local/shared.env`.
- Shared profile registration may also come from `config/worktree-task.env` and `~/.config/worktree-task/config.env`.

If you change the local file shape, update `wezterm-x/local.example/workspaces.lua` in the same edit.

After editing, follow [`daily-workflow.md`](./daily-workflow.md).
