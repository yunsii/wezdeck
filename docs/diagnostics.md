# Diagnostics

Use this doc when you need logs, smoke tests, or troubleshooting paths.
The local diagnostics page reads Windows logs directly and asks the WSL bridge
for the last 500 runtime-log lines; a slow or stopped WSL cannot block host logs.

## Logging Defaults

- WezTerm-side diagnostics are configured in `wezterm-x/local/constants.lua` under `diagnostics.wezterm`.
- Runtime shell diagnostics are configured separately in `wezterm-x/local/runtime-logging.sh`, starting from `wezterm-x/local.example/runtime-logging.sh`.
- Both logging systems are enabled by default at the `info` level for control-plane events.

## Conventions for Emitting Logs

Author-facing rules — file placement, render-path discipline, category schema, levels, required fields, and the field-name dictionary — live in [`logging-conventions.md`](./logging-conventions.md). Read that doc before adding a new logger callsite, a new category, or a new log file.

## WezTerm Diagnostics

- When `diagnostics.wezterm.enabled = true`, WezTerm writes structured lines to the configured file and also shows them in the Debug Overlay.
- Current WezTerm-side diagnostics are limited to the minimal terminal bootstrap and canary (`canary`, plus categories emitted by enabled runtime plugins). The Web console owns session, worktree, and attention actions; there is no terminal command-panel, picker, or tab-visibility diagnostic surface. When `diagnostics.wezterm.categories` is a non-empty allowlist, every category you care to grep later must be listed as `true`.
- Set `diagnostics.wezterm.debug_key_events = true` only for keybinding investigations.
- WezTerm-side diagnostics rotate with `diagnostics.wezterm.max_bytes` and `diagnostics.wezterm.max_files`.

## Key / status latency

Occasional typing stutter or slow shortcuts usually means the WezTerm UI thread was busy. Ordinary character keys never enter Lua, so this surface measures two proxies and writes them to `%LOCALAPPDATA%\wezterm-runtime\logs\wezterm.log`:

| Signal | Meaning | Default gate |
|---|---|---|
| `category="latency" message="slow key handler"` | A WezTerm-layer manifest hotkey's `perform_action` (including usage bump) took too long | `duration_ms >= 50` |
| `category="latency" message="slow status tick"` | One `update-status` callback (250 ms cadence) took too long — the closest proxy for "typing felt sticky" | `duration_ms >= 40` |

Shared fields: `duration_ms`, `threshold_ms`, `kind="hotkey|status"`, plus `hotkey_id` / `workspace` / `pane_id` / `domain` / `foreground` when available.

Slow **status** rows also attach a phase breakdown (ms) so a sticky tick can be attributed without turning on `emit_all`:

| Field | Block in `titles.lua` `update-status` |
|---|---|
| `phase_left_ms` | focus marker + left-status workspace label |
| `phase_prefetch_ms` | `refresh_all_items_snapshots` + background overflow-base rebuild |
| `phase_attention_ms` | per-tick cache reset, TTL prune, focus-ack |
| `phase_live_snap_ms` | `attention.maybe_refresh_live_snapshot` (1 s throttle) |
| `phase_event_bus_ms` | `event_bus.poll_files` |
| `phase_right_ms` | right-status segments + render log |

These fields are investigation instrumentation; drop them once the sticky-tick owner is fixed and verified.

**2026-08-27 sticky Alt+c/w:** slow ticks were ~every 5s with `phase_prefetch_ms` p50≈810ms — `refresh_all_items_snapshots` matching tabs via repeated `pane:get_current_working_dir()` (O(tabs×items) on hybrid-wsl). Fix: title-first match + at most one cwd resolve per tab, and skip the NTFS rewrite when the snapshot body is unchanged. Re-check with `grep phase_prefetch_ms= …/wezterm.log | tail`.

**Slow rows also attach a guest-pressure snapshot** (only when `duration_ms` crosses the gate — never on the quiet path or on `latency.perf` under-threshold samples):

| Field | Source |
|---|---|
| `mem_level` / `mem_used_pct` / `mem_avail_mib` / `swap_used_pct` | `state/oom-guard/status.json` (same file as the `Memory·` badge) |
| `loadavg_1` / `loadavg_5` / `loadavg_15` | guest `/proc/loadavg`, published by `wsl-oom-guard.sh` |
| `proc_runnable` / `proc_total` | runnable/total from the same loadavg line |
| `top_comm` / `top_rss_mib` | only when the badge level is not `ok` |

Reads are cached ~2 s (`diagnostics.wezterm.latency.pressure_cache_ms`) so a storm of slow ticks shares one NTFS open. Disable with `pressure_enrich = false`. Freshness follows the oom-record publish cadence (~30 s) — enough to tell "was the guest hot?" after a sticky-typing report, not a profiler.

Config (tracked defaults in `wezterm-x/lua/constants.lua`, override in `wezterm-x/local/constants.lua`):

```lua
diagnostics = {
  wezterm = {
    latency = {
      hotkey_slow_ms = 50,
      status_slow_ms = 40,
      emit_all = false,  -- true → also write every sample under latency.perf
      -- pressure_enrich = false,       -- opt out of mem/loadavg on slow rows
      -- pressure_cache_ms = 2000,
    },
    -- If you use a categories allowlist, keep latency = true or slow
    -- rows are filtered out by the logger.
    categories = { latency = true, --[[ … ]] },
  },
}
```

Operator commands:

```bash
# Daily slow-event counts + p50/p95 from wezterm.log
scripts/dev/latency-report.sh

# Only workspace switches / only status ticks
scripts/dev/latency-report.sh --hotkey-id workspace.switch
scripts/dev/latency-report.sh --kind status

# Live tail while reproducing a stutter (shows mem/loadavg when present)
scripts/dev/latency-report.sh --watch

# One day's slow rows with pressure columns
scripts/dev/latency-report.sh --raw today
```

Limits: this does not measure GPU frame time, WSL/tmux internal lag, or OS IME candidate-window delay. A quiet log during a felt stutter means the blockage is outside these Lua callbacks — use that as a negative signal, not as "nothing happened". Pressure fields are guest-side (WSL); they will not explain a Windows-host-only CPU spike.

### Guest load badge (`LoadAvg·`) {#guest-load-badge-loadavg}

Post-hoc `latency` rows explain a stutter after it happened. For **glanceable early warning** the right-status bar also renders a load badge from the same `oom-guard/status.json` `loadavg_1` field (producer cadence ~30 s):

| Badge | Meaning |
|---|---|
| *(absent)* | `loadavg_1` below warn, or status file never published / stale |
| `LoadAvg·12` | warn — amber; default `loadavg_1 >= 12` |
| `LoadAvg·24` | crit — red; default `loadavg_1 >= 24` |

Same "presence is the signal" contract as `WslDisk·` / `Memory·`. Classification is **CPU-only** (ignores mem `level`), so a pure CPU storm with memory still `ok` still lights the bar — the 2026-10-28 typing-stickiness shape. Stale-recorder `?` stays on `Memory·` (shared producer) so the bar does not grow a duplicate. Renderer: [`wezterm-x/plugins/load-guard/lua/badge.lua`](../wezterm-x/plugins/load-guard/lua/badge.lua). Thresholds: `warn_loadavg_1` / `crit_loadavg_1` in the `load-guard` plugin config (override in `wezterm-x/local/plugins.json`). Placement: after `Memory·`.

## Runtime Diagnostics

### Local Web events

- Local Web events: [`web-observability.md`](./web-observability.md).
- Agent token output rate (loopback OTLP collector `wezdeck-host otel` + transcript fallback, `scripts/dev/token-rate-report.sh`): [`agent-token-rate.md`](./agent-token-rate.md).

- When `WEZTERM_RUNTIME_LOG_ENABLED=1`, the runtime scripts append structured lines to `WEZTERM_RUNTIME_LOG_FILE`.
- `sync-runtime.sh` prints a one-line tmux reload result to the terminal, while the full structured detail still goes to `WEZTERM_RUNTIME_LOG_FILE`.
- `sync-runtime.sh` also prints `[sync] step=...` milestones for the chosen target, helper install, bootstrap refresh, and tmux reload status. Each gated step (`helper-install`, `helper-ensure`, `lua-precheck`, `deps-check`) emits an explicit `status=skipped reason=...` line when its skip-if-current check passed; full reasons + force-bypass envs are tabulated in [`daily-workflow.md#skip-if-current-and-force-overrides`](./daily-workflow.md#skip-if-current-and-force-overrides).
- Runtime logs rotate with `WEZTERM_RUNTIME_LOG_ROTATE_BYTES` and `WEZTERM_RUNTIME_LOG_ROTATE_COUNT`.
- `relay.log` (relay, local entry, bridge and CLI rows) rotates at 32 MiB into `relay.log.1` … `.6` (~26 days at 2026-12 volume; `internal/hostlog`): renames under an flock on `relay.log.lock`, and a process holding it open follows within a second.
- Leave `WEZTERM_RUNTIME_LOG_CATEGORIES` empty to capture all runtime categories, or set a comma-separated list such as `vscode,workspace,worktree`.
- Current runtime categories include `vscode`, `workspace`, `worktree`, `managed_command`, `task`, `provider`, `sync`, `agent_cli`, `attention`, `layout`, and `session_bridge` (CLI/OpenClaw take and watch).

### Rime commit counter check

`skills/wezdeck-runtime-ops/scripts/check-runtime.sh` includes an advisory Rime check. It discovers Windows Rime directories without assuming a Windows username. When a Rime directory exists but `wezdeck_commit_counter.lua` or its schema registration is missing, the check prints the exact install command:

```bash
scripts/dev/rime-commit-counter/install.sh
```

The check does not install or modify Rime automatically. A machine without a Rime directory reports `status=not-detected`; a missing counter reports `status=warning` but does not fail the base runtime summary. The report collector uses the same username-independent discovery so an installed counter is visible to `habit-report`.

### Tmux status says `Node unavailable`

The status renderer runs from tmux's server environment, which may not have the interactive shell's Node path. The managed resolver loads the runtime environment and checks `FNM_DIR` plus the stable fnm default alias directories; it does not depend on an ephemeral `fnm_multishells` path. Run the narrow regression check first:

```bash
bash tests/hook-units/test_tmux_status_node_resolution.sh
```

For a live pane, compare the shell and tmux views, then force a repaint:

```bash
command -v node
node -v
tmux show-environment -g | grep -E '^(FNM_DIR|XDG_DATA_HOME)=' || true
tmux source-file "$(tmux show -gv @wezterm_runtime_root)/tmux.conf"
```

If the check passes but the live bar is still unavailable, inspect the configured cache with `tmux show -gv @tmux_status_node_cache` (if set) or `/tmp/.tmux-status-node-cache`; a healthy cache has three lines: timestamp, resolved Node executable, and version. Switching `fnm default` changes the executable identity and causes the next status refresh to recalculate it.

### Ctrl+n / agent `/new` did nothing

<a id="ctrln--agent-new-did-nothing"></a>
<a id="ctrln--agent-fresh-respawn-did-nothing"></a>

`Ctrl+n` (typed `/new`) and `Ctrl+Shift+n` (cold-respawn via User6 `\e[20105~`) are decided on the **tmux** side (`scripts/runtime/agent-ctrl-n.sh` [`--fresh`]), not in WezTerm Lua. Grep `category="agent_cli"` in `%LOCALAPPDATA%\wezterm-runtime\logs\wezterm.log` (forward) and `~/.local/state/wezterm-runtime/logs/runtime.log` (decision). Useful fields: `pane_id`, `pane_role`, `agent_pane_match`, `hotkey_id`, `mode`, `outcome`, `duration_ms`.

| Hotkey | Key decision rows (`info` unless noted) |
|---|---|
| `Ctrl+n` | `matched … staging /new`; `detected … staging /new`; `invalidated typed resume after /new`; Codex `selected current checkout` / `warn` timeout; `non-agent … injecting clear`; `warn` pass-through suspected; `completed` (`outcome=new\|new_cmdline\|clear\|pass_through_suspected\|aborted`) |
| `Ctrl+Shift+n` | `matched … cold-respawning fresh`; `detected … cold-respawning fresh`; `invalidated … for fresh respawn`; `fresh respawn completed` / `warn` failed; `non-agent … no-op`; `warn` pass-through suspected; `completed` (`outcome=fresh\|fresh_cmdline\|fresh_failed\|noop_non_agent\|pass_through_suspected\|aborted`) |

```bash
grep 'category="agent_cli"' ~/.local/state/wezterm-runtime/logs/runtime.log | tail
tmux display-message -p \
  'cmd=#{pane_current_command} role=#{@wezterm_pane_role} match=#{E:#{@agent_pane_match}}'
```

Heal a suspected miss without refresh: `tmux set-option -p -t <pane_id> @wezterm_pane_role agent-cli:<claude|codex|grok>` (or `Alt+g` re-select / session refresh). Tag lifecycle rows: `set/cleared primary pane agent role tag` from `ensure_primary_pane_role_tag`.

### Attention jump / Claw take toast-only gaps

| Symptom | Grep |
|---|---|
| Alt+j/k/l or User1/User2 “did nothing” | `category="attention"` in `runtime.log` — `attention jump toast` / `attention jump empty` / `attention jump completed` |
| Alt+j/k/l key reached Lua but pane never moved (spawn backlog) | Pair `wezterm.log` `alt-l jump running` (or j/k) `trace=` with `runtime.log` `attention jump direct completed` same `trace_id`. Completed rows carry `lag_ms` / `queue_ms` / `in_script_ms`. Slow gate: `level="warn" message="attention jump direct slow"` when `lag_ms >= WEZTERM_ATTENTION_JUMP_SLOW_MS` (default 2000). |
| session-bridge take failed | `category="session_bridge"` — `session-bridge take failed` |

Lua-side Alt+j/k/l also writes `attention` rows to `wezterm.log` when allowlisted.

**Alt+l press → effect lag (2026-09-29):** Lua `pressed`/`dispatched` only measures the in-process handler (often under 40ms). The visible tmux window switch runs later via `wsl.exe` → `attention-jump.sh --direct`. Lua stamps `WEZTERM_ATTENTION_JUMP_DISPATCH_MS` at spawn; the script logs end-to-end `lag_ms`, `queue_ms` (dispatch→script entry = wsl backlog), and `in_script_ms` (tmux work). Operator one-liner after a sticky burst:

```bash
grep -a 'attention jump direct slow\|attention jump direct completed' \
  ~/.local/state/wezterm-runtime/logs/runtime.log | tail -30
```

### F5 / refresh current window

`F5` is decided on the **tmux** side (`scripts/runtime/session-refresh-current-window.sh` via `User3`). WezTerm only logs that it forwarded `\e[20102~`; the heal + respawn outcome is in WSL `runtime.log`. Toast alone evaporates — always grep the terminal row.

| Where | What to grep |
|---|---|
| `%LOCALAPPDATA%\wezterm-runtime\logs\wezterm.log` | `hotkey_id="session.refresh-current-window"` / `forwarding F5` (key reached Lua) |
| `~/.local/state/wezterm-runtime/logs/runtime.log` | `F5 refresh-current-window` |

| level | message | Meaning |
|---|---|---|
| `info` | `F5 refresh-current-window invoked` | User3 script started |
| `info` | `F5 refresh-current-window completed` | heal + respawn finished; fields include `duration_ms`, `outcome=respawned`, `toast=` |
| `warn` | `F5 refresh-current-window failed` | reset non-zero; `duration_ms`, `exit_code`, `toast=` — wrapper still exits 0 so tmux does not append `returned N` |

If the pane lands in status `COPY` with an empty grid after F5, that was historically **view-mode** opened because `run-shell` received stdout (`reset_window_in_place`). The wrapper now discards reset stdout; a leftover mode is cancelled on the success path. Confirm with `tmux display-message -p -t <pane> '#{pane_in_mode} #{pane_mode}'` (`view-mode` / `copy-mode` vs empty).

A pane that vanishes after F5 on a secondary shell, or after Ctrl+C in the agent pane, is the process exiting while `remain-on-exit` is off. `tmux.conf` keeps dead panes and `pane-died` runs `scripts/runtime/pane-exit-keep.sh`, which respawns a login shell in place. Grep `pane exit keep` (fields include `cwd_source=window_root|sibling_pane|home_fallback|…`). Floating panes are closed instead (`pane exit keep skipped floating pane`). On a secondary pane that path also emits `secondary agent exit released typed resume` and drops the secondary durable pin / pane option / attention so a later F5 stays a shell (primary pins are left alone). `respawn-pane -k` (F5) and `kill-pane` (`Ctrl+k x`) do not fire `pane-died`. Secondary F5 without typed-resume sources respawns `build_primary_shell_command` (`/usr/bin/zsh -il`); feeding `#{pane_start_command}` back in (it is a quoted display string) makes tmux exec a missing binary and the pane dies immediately. If a managed primary lands in `~` after agent exit / F5, check whether `@wezterm_window_root` was poisoned before the heal (empty `pane-died` cwd → HOME → F5 overwrite); current keep + `window_root_for_target` refuse that path and recover from the window root or a sibling worktree pane. If F5 leaves the primary in a shell after Claude resume fails, the transcript was likely age-swept by upstream `cleanupPeriodDays` (default 30) while the durable pin remained — grep `typed_skip_missing_transcript` / `resume_fallback_fresh`; full note: [`architecture.md` Claude transcript retention](./architecture.md#claude-transcript-retention-upstream).

`source-file` appends `set -ga` / `set -as` / `set-hook -ga` and does not drop the previous copies. A long-lived server therefore grows one extra hook command, `WEZTERM_PANE`, and `terminal-features` entry per reload. `tmux.conf` unsets or replaces those names before appending. `scripts/dev/reload-tmux.sh` counts them after each source and logs `category="sync"` `tmux reload stacked append` (`kind`, `name`, `depth`) when a hook is deeper than 2 or a token appears more than once. `scripts/dev/check-tmux-reload-idempotent.sh` rejects a conf that appends a name it has not already reset; repo-hygiene runs it on commit.

```bash
grep 'F5 refresh-current-window' ~/.local/state/wezterm-runtime/logs/runtime.log | tail
```

### Destructive hotkeys (pane close / palette refresh-*)

| Symptom | Grep |
|---|---|
| `Ctrl+k x` close pane unclear | `category="workspace"` — `pane close-current invoked` / `completed` / `failed` (`outcome=killed`, `closes_window=0\|1`, `toast=`) |
| Web refresh session “did nothing” | `category="workspace"` — `session refresh invoked` / `completed` / `failed` (`action=refresh-current-session\|…`, `outcome=refreshed_*`) |

```bash
grep -E 'pane close-current|session refresh ' ~/.local/state/wezterm-runtime/logs/runtime.log | tail
```

### Sync-side state files

Three small artifacts under `$WEZTERM_RUNTIME_STATE_DIR` (i.e. `%LOCALAPPDATA%\wezterm-runtime\` in hybrid-wsl) drive sync's skip-if-current decisions; deleting any of them forces the next sync to run the corresponding gate from scratch:

- `bin/helper-install-state.json` — written by the PowerShell installer at the end of every successful install. Its **mtime** is sync-runtime's "last successful helper install" marker; `find -newer` on `native/wezdeck-runtime/windows/src/**` and the `release-manifest.json` against this file decides whether `dotnet publish` runs again.
- `state/helper/state.env` — written by the running wezdeck-runtime every ~250ms. `ready=1` + filesystem mtime within ~10s of now is sync-runtime's "helper alive" signal that lets `helper-ensure` skip the PowerShell round-trip. CRLF line endings (PowerShell-written) — readers must strip `\r` before string-comparing values.
- To force-stop a helper during canary cleanup or recovery, run `scripts/dev/stop-wezdeck-runtime.sh --canary` (live helper: no flag; all helper managers: `--all`). The next WezTerm/helper ensure recreates the daemon.
- `lua-precheck.ok` — empty sentinel touched by `sync-runtime.sh` after each successful Lua precheck. `find -newer` on `~/.wezterm-x/lua/`, `~/.wezterm-x/repo-worktree-task.env`, and the precheck script itself against this file decides whether to re-run the precheck.

`sync-runtime.lock` + `.holder` (WSL `~/.local/state/wezterm-runtime/`) serialize syncs ([`daily-workflow.md`](./daily-workflow.md)); `runtime.log` rows `sync-runtime waiting for the sync lock` / `gave up waiting` / `windows runtime back after install` (`install_to_running_ms`) show contention and how long the runtime was away. The web console's status band reads 离线 once its local entry (the POSIX one; the Runtime while that is down) missed a couple of polls, marks an entry younger than 5 min 刚重启, and toasts when its `instance_id` changes under an open page (client trace `runtime-restart`, `gone_s`); a stopped Runtime behind a live entry reads Windows 能力不可用 instead.

`logs/deps-check.log` is a separate artifact: it's both the deps-check output (since the check now runs detached, see daily-workflow.md) AND the daily-rate-limit gate (its mtime date is compared against today's date).

## Traceability

- Runtime and WezTerm log lines include a shared `trace_id` so related subprocesses can be correlated while debugging.
- A session page traces each `Esc` as `session-controls action=interrupt` with `outcome=requested|skipped` and a skip reason, without recording the draft or other key text; join a requested press to `web-write` and the host's `session_interrupt` result.
- In `hybrid-wsl`, `%LOCALAPPDATA%\wezterm-runtime\logs\wezterm.log` and `%LOCALAPPDATA%\wezterm-runtime\logs\helper.log` are the main diagnostics files.
- WezDeck Runtime reuse diagnostics emit explicit decision fields such as `decision_path`, `registry_hit`, `matched_process_count`, `matched_process_ids`, and `matched_window_found`.
- The helper installer prints and records its chosen source as `install_source=local|release`, and writes the last installed release metadata to `%LOCALAPPDATA%\wezterm-runtime\bin\helper-install-state.json`.
- Release installs also report `release_archive_source`, `release_archive_path`, and `release_download_url` so you can distinguish cache hits, manually preloaded archives, URL overrides, and direct manifest downloads.

## Historical Hotkey Counts

The old aggregate `hotkey-usage.json` remains under the WSL runtime state for
historical habit reports. Terminal business bindings and their counter writer
have been retired; Web records its own interactions. No new terminal shortcut
counts are expected.

## Habit report

Personal **agent activity, tool use and intensity** metrics over recent days;
complementary to the workflow timeline. Delivery outcomes and quality are
interpreted by external consumers.

- Entry: [`scripts/dev/habit-report.sh`](../scripts/dev/habit-report.sh)
  (orchestrator: `scripts/dev/habit-report.py`; plugins:
  `scripts/dev/habit_report/providers/{claude,grok,codex}.py`).
- **Primary (pluginized):**
  - Concurrent agents — `runtime.log` status edges, pane-scoped with **30m TTL**. Only managed `tmux-UID/default` sockets count by default; `--tmux-socket PATH` selects a custom socket. `parallel_rate_pct` = time with ≥2 running / time with ≥1 running; `running_level_seconds` gives 1/2/3/4+ layers. `event_days` and first/last event show observed coverage, not a guarantee that rotated logs cover the full window. `excluded_transitions` counts debug/test socket edges; raw sid occupancy remains diagnostic only.
  - Skills / MCP / CLI / **usage** — per-provider collectors into one schema
    (`skills`, `mcp`, `cli`, `tools`, `verify`, `session`, `usage` with `by_model`):
    | Provider | Source (current) |
    | --- | --- |
    | Claude | `~/.claude/projects/**/<session>.jsonl` — `tool_use` (`Skill`, `mcp__…`, `Bash`) **plus** user slash (`<command-name>`, `<forked-skill-launch>` for `/code-review` / `/goal` 类); session = turns/chars/images/urls + active-time/segments + Edit/Write rewrites; **usage** = last `cost-state` when session `startTime` (epoch ms) is in-window (skips `subagents/` and pre-window carryover lifetimes) |
    | Grok | `~/.grok/sessions/<cwd>/<session-id>/` updates+chat_history+events; slash via cwd-level `prompt_history.jsonl` (counts only — **not** for duration); `/goal` duration from `goal_updated.elapsed_ms`; **usage** = `usage.json` turns with `endedAt` in window (`costUsdTicks/1e9` ≈ USD estimate) |
    | Codex | `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl` — legacy `event_msg.user_message` / `function_call`, modern `response_item.message` / `custom_tool_call`; modern tool wrappers count only the outer call. Human feed counts interactive `cli/vscode` sources, while `exec/subagent` prompts are injected. **usage** = in-window `last_token_usage` deltas (no native USD) |
  - Session duration: **active minutes** (inter-message gaps capped at 15m) + **segments** (split on >2h idle). Wall-clock first→last is diagnostic only (resume / multi-day continue inflate it). `/goal` uses harness `elapsed_ms`, not session wall clock.
  - User feed: `user_chars` = countable input; `typed_chars` / `paste_chars` split on ``` fences. Protocol/agent rows go to `session.injected` **per kind/provider** under `by_provider.*.session.injected`; Codex `exec/subagent` input is excluded from human turns even when the transcript marks it `user.text`.
  - Keywords: jieba posseg + `stopwords_zh.txt` + synonyms (`keywords.example.json` / `~/.config/habit-weekly/keywords.json`) over cleaned feed with fences stripped; `session.keywords.top` only (no raw utterances).
  - Optional collectors (`habit_report/plugins/`): **auto-detect**. `--plugins auto|off|all|rime`.
  - Retired `~/.config/habit-weekly/git-churn.json` is ignored and reported in `notes`; old archived reports remain readable.
    - **rime**: enables when counter lua / the per-day `rime-commits\` directory (or an older single `rime-commits.jsonl`) exists; `plugins.rime` (+ alias `rime_commits`); join `host.foreground` from `helper.log` **+ rotations** `helper.log.N`, and `wezterm-pane-focus.jsonl` (from `tmux-focus-emit.sh` on pane focus change) into `wezterm.agent.*` / `wezterm.shell` (non-WezTerm buckets keep the OS process name, e.g. `Feishu` — not folded into `other`); also emits raw **`by_process`**. Pane jsonl must be newline-delimited (writer fixed; parser also accepts historical concatenated blobs). Install: [`scripts/dev/rime-commit-counter/`](../scripts/dev/rime-commit-counter/).
  - CDP verify→iterate — same-session heuristic after `chrome-devtools` /
    skill / MCP within ≤60 minutes.
- **Secondary:** WezTerm hotkey `pressed` rows + `hotkey-usage.json` intensity.
- **Optional time investment:** WakaTime
  `GET /users/current/summaries?start&end` via
  [`scripts/dev/habit_report/wakatime.py`](../scripts/dev/habit_report/wakatime.py)
  (`--wakatime` / `--no-wakatime`). Prefer `WAKATIME_OAUTH_TOKEN`
  (`waka_tok_…`, Bearer) for read; secret `WAKATIME_API_KEY` is plugin
  write-only and gets 403 on `summaries`. Loaded via
  `runtime_env_load_managed` (`~/.config/shell-env.d/wakatime.env` or
  `wezterm-x/local/shared.env`). Missing credential degrades the section; does
  not fail the whole report. Distinct from the tmux status-bar today endpoint
  (API key may still work there).
- Examples:

```bash
scripts/dev/habit-report.sh                      # last 7 days
scripts/dev/habit-report.sh --days 3
scripts/dev/habit-report.sh --providers claude,grok
scripts/dev/habit-report.sh --json
scripts/dev/habit-report.sh --wakatime           # include summaries for same window
scripts/dev/habit-report.sh --no-hotkeys         # agent metrics only
scripts/dev/habit-report.sh --paths
```

**Weekly write-up (stable template):** repo-local skill
[`skills/habit-weekly/`](../skills/habit-weekly/) — agent loads via
`AGENTS.md` and runs `run.sh` (default: **previous complete Mon–Sun**, with
**catch-up**: if the habit archive's newest report ends before that Monday,
`since` moves to `until+1` so holiday / skipped weeks land in one report —
`--no-catch-up` keeps a single week; explicit `--since/--until` and
`--week this` skip catch-up; WakaTime on by default; `--write` archives under
`$WSL_WORKFLOW_DIR/habit-weekly/`; **`--push`** copies into the private habit
archive repo configured by `~/.config/habit-weekly/state.json` /
`HABIT_WEEKLY_ARCHIVE_*` and commits — push is explicit, never implied by
`--write` alone). Default archive target: `yunsii/wezdeck-habit-weekly`
(`reports/YYYY/`). Do not confuse with `coco-weekly-report` (business
delivery / Feishu). **Not** linked by `scripts/dev/link-platform-skills.sh`
(stays under this repo; needs co-located `habit-report.sh`).
The cached last-week snapshot is rebuilt when the report schema version changes.

Caveats: Claude transcripts follow upstream `cleanupPeriodDays` (see
[`architecture.md`](./architecture.md#claude-transcript-retention-upstream));
Codex may leave `rollout-*.jsonl.zst` siblings (skipped until decompressed);
Grok skill counts prefer `SKILL.md` reads / `prompt_history` slash — do not
scrape system skill catalogs from chat prompts; session chrome slashes
(`/clear`, `/new`, `/home`, …) are filtered out of skill totals; WakaTime
heartbeats ≠ pane concurrency.

## Session list ordering

When a session's fallback time or list position moves unexpectedly, search
`~/.local/state/wezterm-runtime/logs/relay.log` for
`event=session_order id=<session_id>`. Compare `old_time_at_ms` / `time_at_ms`
and `old_order_at_ms` / `order_at_ms`; `time_source` and `order_source` identify
the chosen inputs. `window_activity` means tmux reported activity in the
window, which does not prove a new message. The `sessions` response carries
the same source fields for the current card. A relay restart resets the
in-memory comparison; a first fallback row has zero old values.

## Workflow timeline

Derived **day loop** projection over WezDeck / helper / OpenClaw logs — for
reconstructing how you moved through workspaces / worktrees / attention /
host verify / OS foreground / recycle / interop.

- Entry: [`scripts/dev/workflow-timeline.sh`](../scripts/dev/workflow-timeline.sh)
  (Python projector: `scripts/dev/workflow-timeline.py`).
- Sources (resolved via runtime path libs):
  - `%LOCALAPPDATA%\wezterm-runtime\logs\wezterm.log` — `workspace.enter`,
    mapped hotkey `dispatched` (j/k/l, overlay, overflow, tab, worktree create
    hotkeys, vscode/chrome), Alt+v forward.
  - `~/.local/state/wezterm-runtime/logs/runtime.log` — worktree
    select/create/switch, `session.focus_restore`, `agent.resume_boot` /
    `agent.resume_fallback_fresh`, tmux-chord `hotkey` presses, attention
    **status edges** (`running`/`waiting`/`done` only; `resolved` skipped),
    recycle/reclaim, vscode IPC, human-run propose.
  - `%LOCALAPPDATA%\wezterm-runtime\logs\helper.log` — `host.foreground`
    (`category=foreground message="foreground changed"`; process names only).
  - `~/.openclaw/logs/session-bridge-audit.jsonl` when present — `interop.*`
    (**`preview` stripped**; `text_hash` kept).
- Optional write: `--write` →
  `~/.local/state/wezterm-runtime/state/workflow/day-YYYY-MM-DD.jsonl`
  (`WSL_WORKFLOW_DIR`; recomputable, safe to delete).
- Examples:

```bash
scripts/dev/workflow-timeline.sh                  # today, table (no status edges)
scripts/dev/workflow-timeline.sh --summary
scripts/dev/workflow-timeline.sh --include-transitions   # add running/waiting/done edges
scripts/dev/workflow-timeline.sh --kind host.foreground
scripts/dev/workflow-timeline.sh --write --paths
```

- Default output omits `attention.transition` (pass `--include-transitions`
  for status forensics). When `attention-transitions.jsonl` exists, transitions
  prefer that journal (`rev` / `counts` / `prev_status`) over deriving from
  `hook emitted`; for stuck-counter forensics prefer
  `scripts/dev/attention-forensics.sh` over the day timeline.
- Privacy: no agent chat / `last_user_prompt`; no audit preview; no window titles.

### Foreground sampling (device profile)

WezDeck Runtime samples the OS foreground process name on each heartbeat and logs
**only on process-name change**. This gate applies **only** to OS foreground
rows in `helper.log` — WezDeck-internal collection (hotkeys, worktree,
attention, resume, vscode/chrome opens, …) stays on regardless.

Configure in machine-local `wezterm-x/local/constants.lua` (template:
[`wezterm-x/local.example/constants.lua`](../wezterm-x/local.example/constants.lua)):

```lua
workflow = {
  -- personal (default): allowlist WezTerm + VS Code + Chrome
  -- work: every foreground process-name change
  device_profile = 'personal',
  -- foreground_sampling = 'off',  -- mute OS foreground logs only
  -- foreground_allowlist = { 'wezterm-gui', 'Code', 'chrome' },
}
```

Written into `manager-config.json` as `foregroundSampling.{mode,allowlist}` when
the helper is ensured. Reload WezTerm (or re-run ensure) after changing local
constants so the helper picks up a new `configHash`.

An ensure that passes none of a group's arguments keeps that group from the
previous `manager-config.json`: chrome-debug, `foregroundSampling`, and
`diagnostics`. The watchdog (`watch.ps1`) and the headless startup task call
ensure with no arguments; before 2026-12-02 their restart wrote
`diagnostics.enabled=false`, so `helper.log` went silent and `web-client.log`
moved to `%USERPROFILE%\.wezterm-x\logs\` until the next sync. If either log
stops while the Runtime still answers, check `diagnostics` in
`%LOCALAPPDATA%\wezterm-runtime\state\helper\manager-config.json`.

## Smoke Tests

- Browser backend (`ego` \| `cdp`): `apply-browser-backend --set ego|cdp` writes
  `~/.config/shell-env.d/wezdeck-browser-agent.env` and OpenClaw MCP/skill links.
  Assert with `openclaw/scripts/smoke-readonly.sh` (checks backend, MCP presence/
  absence, `ego-browser` or CDP `:9222`). Workflow:
  [`browser-debug.md#browser-backends-ego--cdp`](./browser-debug.md#browser-backends-ego--cdp).
- For a repeatable live smoke test of the Windows runtime host, run [`scripts/dev/check-windows-runtime-host.sh`](../scripts/dev/check-windows-runtime-host.sh) from WSL.
- The Windows host smoke test validates both text and image clipboard IPC, including the tracked [`copy-test.png`](../scripts/dev/windows-runtime-host/cases/fixtures/copy-test.png) fixture.
- For the repo-local agent clipboard wrapper, run [`scripts/dev/check-agent-clipboard.sh`](../scripts/dev/check-agent-clipboard.sh) from WSL. It writes text through `scripts/runtime/agent-clipboard.sh`, reads it back through the diagnostics-only `resolve_for_paste` request, then repeats the flow for the tracked image asset.
- For dependency drift (wezterm / tmux / go) against upstream latest and the repo's declared floors (tmux 3.7 in `scripts/runtime/tmux-version-lib.sh`, go 1.21 in `native/wezdeck-host/go.mod`; wezterm has no floor), run [`scripts/dev/check-deps-updates.sh`](../scripts/dev/check-deps-updates.sh) from WSL. Read-only; skips `go` when no `go` binary is on PATH; degrades to `offline?` when GitHub or `go.dev` are unreachable. Exits non-zero on floor violation or "update available". Also runs automatically during `sync-runtime.sh` in advisory mode (`--advisory --no-color --timeout 4 --prefix '[sync] '`); set `WEZTERM_SYNC_SKIP_DEPS_CHECK=1` to skip it during sync.
- For a visual flash in the web console's split (switching sessions / tickets), run `scripts/dev/web-frame-probe.sh sessions|tickets` (ego, frame by frame): [`remote-access.md#testing-locally`](./remote-access.md#testing-locally).
- For a reported chat jump or flicker in one session, replay it locally with `scripts/dev/repro-session.sh --id SID [--from ISO --to ISO]` (ego, own stack, `category=web_repro`): [`daily-workflow.md#verification`](./daily-workflow.md#verification).
- For tmux reset regressions, prefer the isolated repo test suite:

```bash
bash tests/tmux-reset/run.sh
```

- For the agent-attention pipeline, run [`scripts/dev/test-attention-audit.sh`](../scripts/dev/test-attention-audit.sh) and the hook unit suite. They validate shared state transitions without a WezTerm pane or GUI event loop.
- Subcommands: `cycle-visual` for a slower human-in-the-loop demo with 3-second pauses; `running` / `waiting` / `done` / `cleared` / `resolved` to exercise a single state transition (caller cleans up); `show` to dump the current state file via `jq`; `clear-all` to truncate the state file and nudge WezTerm to redraw — useful after manual experimentation leaves stale entries. `resolved` mirrors the `PostToolUse` hook and is a conditional transition: `waiting` or `done` flips to `running` in place (preserving the entry so the counter reflects mid-turn work — including a Monitor subscription that woke the agent after a prior `Stop`), a missing entry is upserted as `running`, and `running` is a no-op that skips the OSC tick so diagnostics stay quiet on auto-allowed tool calls.

## Hybrid WSL Startup Measurement

- Use [`scripts/dev/install-hybrid-wsl-agent-startup-desktop-script.sh`](../scripts/dev/install-hybrid-wsl-agent-startup-desktop-script.sh) from WSL when you want a Windows-side PowerShell test script for the currently configured managed agent CLI across the full hybrid `WSL + login shell + agent CLI` launch path.
- The generated PowerShell wrapper invokes [`scripts/dev/measure-hybrid-wsl-agent-startup.ps1`](../scripts/dev/measure-hybrid-wsl-agent-startup.ps1) with the resolved agent command baked in.
- Run the generator from the target repo root or pass `--cwd /path/to/repo` to resolve a different project context.

Example:

```bash
scripts/dev/install-hybrid-wsl-agent-startup-desktop-script.sh
```

After the wrapper is placed on the Desktop, run it from Windows PowerShell with execution policy bypass:

```powershell
powershell -ExecutionPolicy Bypass -File C:\Users\your-user\Desktop\measure-hybrid-wsl-agent-startup-your-repo.ps1 -Pause
```

## Guest OOM Hardening

Guest-memory failure modes (distro restart loop, reclaim livelock, high-order allocation / VM reboot), the `Memory·…` badge, earlyoom, standing memory consumers, and **guest↔host meter mismatch** (`free` calm while Windows `VmmemWSL` still ~30 GiB) live in [`guest-oom.md`](./guest-oom.md) ([Guest vs host memory meters](./guest-oom.md#guest-vs-host-memory-meters); helper `scripts/dev/wsl-host-mem.sh`). Read that doc when the whole WSL distro vanishes on an interval, cores pin with no OOM record, or vsock dies while swap still looks healthy. For WezTerm silent exit / VM reboot that may be **MCE** rather than OOM, start at [`development-environment-troubleshooting.md#the-whole-wsl-distro-disappears`](./development-environment-troubleshooting.md#the-whole-wsl-distro-disappears). Long-uptime **console** stickiness / OPPO Pad remote: [`remote-input-stickiness.md`](./remote-input-stickiness.md).

## Host Disk Space

Host volume headroom (`ext4.vhdx` growth, sparse-VHD trap, `fstrim` → shutdown → Optimize-VHD / compact, disk-guard `SystemDisk·…` / `WslDisk·…` badges, system-volume channel, `history` sparklines, OEM preinstalls, **C: triage playbook** via `scripts/dev/host-disk-triage.sh`) lives in [`host-disk.md`](./host-disk.md) ([system disk triage](./host-disk.md#system-disk-c-triage)).

WSL MSI/Store auto-upgrade that kills the guest (and often WezTerm): host-runtime heal + 倒查 files under `state/wsl-heal/` — [`development-environment-troubleshooting.md#wsl-upgrade-heal-host-runtime`](./development-environment-troubleshooting.md#wsl-upgrade-heal-host-runtime).

## Troubleshooting Notes

- If the host volume is full or nearly full, do **not** start by hunting for files on the Windows side — compare `df -h /` against the size of `ext4.vhdx` first. A large gap means the space is trapped in the vhdx and no host-side deletion will touch it; see [`host-disk.md`](./host-disk.md) for the trim-then-compact procedure and why `--set-sparse` is the wrong fix.
- If the whole distro disappears — or WezTerm "silently quits" with no Lua error — do **not** start in WezTerm config. First-triage is [`development-environment-troubleshooting.md#the-whole-wsl-distro-disappears`](./development-environment-troubleshooting.md#the-whole-wsl-distro-disappears): `dmesg` continuity (distro restart vs VM reboot), then `%LOCALAPPDATA%\Temp\wsl-crashes\kernel-panic-*.txt` (MCE / Fatal machine check — reference 2026-09-23), then the previous journal for `oom-kill` / memory peak. Memory-class hardening: [`guest-oom.md`](./guest-oom.md).
- If Windows drops to the Hello **PIN / “欢迎”** screen while you are mid-work and the desktop feels brand-new: check host uptime / Kernel-General Id=12 first (often **not** a reboot). Then Event Viewer around the stamp: Application Winlogon **4008**, System per-user **7031**, TerminalServices-LocalSessionManager arbitration, RemoteConnectionManager **1149** + RdpCoreTS `GetSessionIdFromArcInfo` (lid-close RDP auto-reconnect). Open item: [open-questions §21](#open-questions). Do not confuse with same-day WSL guest OOM (no PIN).
- If **console** typing/mouse feels sticky (or OPPO Pad remote feels bad) while guest CPU looks fine: split “console sticky” vs “Pad-only sticky”, check Windows uptime / `VmmemWSL` / long-lived WezTerm, and OPPO same-LAN vs home-LAN cross-net. Full playbook: [`remote-input-stickiness.md`](./remote-input-stickiness.md).
- **Sticky title says repo A, `Alt+l` lands on `…`, overflow shows browse.** Grep `level="warn".*inconsistent:` in `wezterm.log`. Messages: `sticky title/session mismatch`, `jump projected to overflow despite sticky-visible tab`, `overflow collision on ghost-visible session` (fields: `session` / `tab_title` / `titled_host_session` / `fought_recent_project`). Pair with `live-panes.json` (`tab_title` vs `tmux_session`) and `pane-session/<id>.txt`.
- **Sticky title says repo A, `Alt+l` lands on that tab, but the running agent is repo B (same workspace).** Same-workspace pane-id recycle: memory tier still maps the new sticky tab to the previous occupant's session while `pane-session/<id>.txt` already names the new one. Grep `healed title/session mismatch from file tier` (post-fix self-heal on the snapshot tick) or `inconsistent: sticky title/session mismatch` (unhealable). Confirm with `live-panes.json` showing two panes claiming one `tmux_session`, and `pane-session/<id>.txt` disagreeing with the live map for the titled tab. `activate_in_gui` also prefers the entry's stored pane when it still hosts the session, so a stale reverse hit cannot win.
- For Agent status missing in Web, run `scripts/dev/attention-health.sh` first (also advisory on every sync). It checks `attention.json` structure and counts without depending on a WezTerm window; then inspect the hook rows in `runtime.log`, the relay prune rows, and the Web session response.
- **Script still running in Claude but no `● running` (bg shell / long poll).** Check the journal for a `rev` drop to `1` with a shrunk roster (`attention-forensics.sh --around HH:MM`) — that was a false self-heal clobber (2026-10-16). Current writers refuse `state write refused; refuse to clobber newer on-disk rev`, keep the flock on WSL ext4, and retry unparseable DrvFS reads before healing. Confirm the live task with `lsof` on `/tmp/claude-*/…/tasks/*.output` and the sidecar under `…/agent-attention/bg-sidecar/`.
- For agent-attention "stuck running / done not clearing / right-status not refreshing" reports, **start with the forensics projector** (state semantics), then latency if the journal looks healthy:

  ```bash
  scripts/dev/attention-forensics.sh --around HH:MM          # or --session <uuid>
  scripts/dev/attention-forensics.sh --paths                 # journal / snapshots / wezterm.log
  scripts/dev/attention-latency-probe.sh --status running    # hook→tick waterfall
  ```

  Journal (`attention-transitions.jsonl`) carries `rev` + `roster` + `counts` per write; `wezterm.log` `state reloaded` / `tick received` carry the same `rev` and `disk_*` counts. Schema: [`agent-attention.md#observability-transition-journal`](./agent-attention.md#observability-transition-journal). If forensics shows disk already at `running=N` while `render_status` stayed lower until a later tick, treat it as a **reload/visibility** bug (open-questions below), not "hook never fired".

  Legacy latency check still applies: producer `grep "hook emitted agent status"` — `elapsed_ms` ~100–300 ms; pair `tick_ms` with WezTerm `tick received`. Long stretches of `hook resolved no-op` between `running` and `done` mean the agent really was mid-turn (Claude only status-updates on UserPromptSubmit/Stop).
- **Hook / wrapper self-check (no need to paste CLI "hook failed, ignored").** Agent CLI hooks and the Grok focus-filter wrapper write warn/error into `~/.local/state/wezterm-runtime/logs/runtime.log` (`attention` / `primary_pane`). When a hook aborts under `set -u` or ensure/theme heal fails, look here first:

  Managed agent startup rows (`message="agent resume boot"`) include
  `agent`, `mode`, and `permission_profile`; `permission_profile=base` means
  the agent's own default configuration, while a named value such as
  `full-access` records the resolved permission intent. The companion
  `permission_resolution=profile` field confirms that the tracked overlay was
  ensured before the provider adapter built its CLI argv.
  `permission_source` says where the mode came from: `inline` (a resume
  restart keeping the pane's own mode), `session_record` (the resumed
  conversation's recorded mode), `agent_setting` (我的 › 智能体) or `default`
  (Auto); the pane option `@wezdeck_agent_permission_profile` holds it and
  the relay copies it onto the chat in `sessions.json`
  (`session_bind outcome=permission`).

  ```bash
  LOG="${XDG_STATE_HOME:-$HOME/.local/state}/wezterm-runtime/logs/runtime.log"
  grep -E 'level="(error|warn)"' "$LOG" | tail -40
  grep -E 'hook aborted|adapter payload degraded|grok theme|focus-filter unhealthy|agent launcher failed|shell-env check' "$LOG" | tail -40
  ```

  Messages: `hook aborted` (emit non-zero exit), `adapter payload degraded` (JSON with no usable fields), `grok theme patch failed` / `grok theme patched`, `grok focus-filter unhealthy`, `agent launcher failed`, `shell-env check warning` (`category=sync`, advisory during publish). Intentional attention skips stay `info`. Interactive injection itself is `scripts/dev/check-shell-env.sh` (a gate inside `check-runtime.sh`).
- The tmux status bar now shows only the window name. Web reads Git changes directly; the retired shell prompt hook is no longer needed.
- If a managed tab’s layout looks wrong (uneven panes, content not filling the WezTerm window, status “too tall”) and `list-panes` already looks ~equal: **compare PTY `TIOCGWINSZ` to `tmux list-clients` size before trusting pane ratios.** WezTerm can grow the pts while `tmux attach` keeps a stale client size; `refresh-client -S` alone often does not converge. Check **every** work-tab client (background tabs can lag while the active sibling is already correct). `Ctrl+k r` / resize auto-heal now SIGWINCHes all drifted clients. Full symptom table, triage commands, and fix-layout steps: [`tmux-ui.md#layout-heal-fix-layout`](./tmux-ui.md#layout-heal-fix-layout).
- If text paste is fast but image-path paste stops working in `hybrid-wsl`, **first** confirm Windows drives are mounted (`findmnt /mnt/c` → `C:\`, not guest ext4). Shell spam of `wsl: Failed to translate 'C:\…'` is the same failure — see [`development-environment-troubleshooting.md#windows-drives-not-mounted-failed-to-translate`](./development-environment-troubleshooting.md#windows-drives-not-mounted-failed-to-translate). Only after `/mnt/c` is real: sync the runtime, reload WezTerm, and inspect the shared `trace_id` across the WezTerm and helper logs.
- In `hybrid-wsl`, WezTerm prewarms the WezDeck Runtime during GUI startup, then still falls back to on-demand ensure when the helper later goes stale or bootstrap state is missing.
- To reproduce the release fallback on a machine that already has Windows `dotnet`, run sync with `WEZDECK_RUNTIME_INSTALL_SOURCE=release` and inspect `helper-install-state.json` plus the `[helper-install]` terminal lines for `installed_source`, `release_version`, and the installed binary paths.
- If GitHub downloads are too slow, place the zip at `%LOCALAPPDATA%\wezterm-runtime\artifacts/wezdeck-runtime\<version>\<assetName>` or set `WEZDECK_RUNTIME_RELEASE_ARCHIVE`, then rerun sync and confirm `release_archive_source=preload_versioned|preload_flat|explicit_archive`.

## Open questions

Things left unverified or deliberately deferred, with how to close them. Dated so staleness is visible — a claim here older than the code it describes should be re-checked, not trusted.

Rules (checked by `skills/repo-hygiene/run.sh`, see [`daily-workflow.md#repo-hygiene`](./daily-workflow.md#repo-hygiene)):

- **An entry is `- **#N**` with a fixed number.** Other docs cite `#N`, so numbers are never reused or renumbered; a closed entry leaves a gap.
- **Closed means deleted**, in the commit that closes it — no ~~struck-through~~ entries. The finding goes into the owning topic doc first if it is worth keeping; git history keeps the rest.
- **Every entry ends with `Review by: YYYY-MM-DD`** (about a month out). At that date either it closed, its closing condition still stands and the date moves, or it is dropped.
- **Not ours to fix → not here.** Upstream bugs and machine / network quirks this repo can only watch go to [`known-external-issues.md`](./known-external-issues.md).


- **#1** **`agent-cleanup.sh --kill` on a stopped process group is unverified end to end** (2026-07-29). The `SIGCONT`-then-verify path was added after observing the same pgid "terminated" every 30 minutes for 38 hours, but the fix itself was never run against a live stopped group — the local auto-mode classifier blocks `kill`, and the one real specimen was cleaned up manually before the fix landed. Closes when a `lingering=` field or a `signalled … but it is still alive` line shows up in `runtime.log`, or by deliberately `kill -STOP`-ing a throwaway process group and running `--kill --min-age 0` against it. Until then, treat `killed=` in that script's logs as "signalled and confirmed gone" only for non-stopped groups. Review by: 2027-01-01.


- **#4** **Concurrent sessions share one MCP process, so they also share its page-selection state** (2026-07-29). Be precise about what changed, because concurrent interference is **not** new — every MCP instance, resident or uxc-managed, drives the same Chrome on 9222, so anything living in the browser (pages, DOM, login state) was always shared. What moved is the state that lives in the *MCP process*: the selected page and the snapshot `uid` map. The daemon keys sessions on `stdio:{endpoint}:{auth_fingerprint}` with no caller identity, so all agents land on one child and now share those too.

   | scenario | resident MCP | via uxc |
   |---|---|---|
   | two sessions driving the **same** page | already unsafe (browser-level) | unchanged |
   | two sessions driving **different** pages | safe | **can cross wires** |

   So the delta is exactly one case: work on separate pages, previously safe, can now silently mis-target — A selects page 2, B selects page 5, A's next `take_snapshot` returns page 5 without erroring. Wrong data, no failure signal. Do not read this as "uxc introduced concurrency problems"; the browser-level ones predate it and reverting to resident MCP would not fix them.

   The mitigation is `--experimentalPageIdRouting`, which removes the implicit selected-page: measured, it turns `take_snapshot` into `required: ['pageId']`, `click` into `required: ['pageId', 'uid']`, and leaves `list_pages` as the only page-scoped tool needing no id. Its cost is that it **breaks every example in upstream's skill** (`click uid=3_0` starts failing on a missing `pageId`), and upstream documents no such mode. A second option — a distinct endpoint string yields a distinct `session_key` and hence a separate process — isolates fully but gives back the single-instance win.

   `pageId` is safe to hold onto: it is a stable allocated id, not a list position. Verified by opening two scratch pages (6, 7), closing 6, and confirming 7 stayed 7 rather than sliding down — consistent with v1.6.0's `keep page ids unique across browser reconnects` (#2345). Ids do differ between *separate* MCP process instances, which is why two `list_pages` runs against different children can order the same tabs differently; within one child they are stable. So routing is a sound fix, not a partial one.

   Neither is applied yet: the collision needs two agents driving the browser inside the same 10-minute window, plausible here but not routine. Escalate to `--experimentalPageIdRouting` the first time a snapshot is observed returning the wrong page — do not wait for a second occurrence, since the failure is silent. Review by: 2027-01-01.

- **#10** **Reconnect cost is unmeasured, and it is the real argument against a short TTL** (2026-07-29). A freshly spawned session reached 1411 Mi within 6 minutes of being created against three open tabs (one of them a Grafana explore view) — the collectors appear to absorb the current pages' history on attach, not just events arriving afterwards. Against the old resident numbers (3.3 Gi over 37 h) that is a far steeper curve, so shortening the TTL trades accumulation for repeated re-absorption. Nothing here is wrong — the peak is reclaimed rather than kept — but if the TTL is ever tuned, measure how much a reconnect costs before assuming shorter is better. Review by: 2027-01-01.

- **#11** **The VS Code Z-order LRU fix ships only to `install_source=local` installs** (2026-08-08). It was verified by hand-dropping a locally built `wezdeck-runtime.dll` into `%LOCALAPPDATA%\wezterm-runtime\bin\`, previous binary kept beside it as `wezdeck-runtime.dll.bak-preZorderLru`. Two loose ends, and they point in opposite directions. **This machine is fine**: `helper-install-state.json` says `source: local`, so `install-wezdeck-runtime.ps1` rebuilds from the working tree and a reinstall carries the fix — but the bytes currently running came from a manual `cp`, not from that script, so `bin/` is not in a state the installer produced and the `.bak-` file is litter until someone reinstalls. **`install_source=release` installs are not fine**: `native/wezdeck-runtime/windows/release-manifest.json` still pins the pre-fix build, so they keep the old behaviour — the reused window locks onto whichever one the runtime recorded first — with no visible signal that the two disagree. Closes by cutting a WezDeck Runtime release per [`wezdeck-runtime-release.md`](./wezdeck-runtime-release.md), updating the manifest, and deleting the `.bak-preZorderLru` file. Until then, `decision_path="max_windows_reuse_zorder_lru_window"` in this machine's `helper.log` says nothing about what a release install does.

    Same commit also added the title-based already-open check (`max_windows_focus_window_showing_folder`) after the Z-order change alone produced a worse failure: it displaced a window for a folder VS Code then de-duped elsewhere, and wrote a registry key pointing at a window that never received the folder — `Alt+v` on that folder afterwards opened an unrelated project, permanently, since every later request hit the same bad key. Two known-fragile spots in the new check, neither yet observed failing: a custom `window.title` template stops the match (degrades to displacing, not to anything worse), and two folders with the same leaf name under the same distro would match each other. Closes by either accepting the heuristic or giving the helper a real folder→window source; revisit if `decision_path="max_windows_focus_window_showing_folder"` ever focuses a visibly wrong project. Review by: 2027-01-01.

- **#13** **What actually empties the overflow pane's in-memory session edge is inferred, not observed** (2026-08-19). The recycled-pane-id fix (see [`tab-visibility.md`](./tab-visibility.md), *Recycled pane ids*) is grounded in measured state: pane 6 (`…`, work) and pane 4 (`coco-forge`) both resolved to `wezterm_work_coco-forge_060820bd21` in `live-panes.json` while `tmux list-clients` had the placeholder on `wezterm_work_overflow`, and `pane-session/6.txt` was two weeks older than the pane. What is *not* observed is why the in-memory tier — seeded with the browse session by `spawn_overflow_tab` at 08-17 19:10 — was empty by the time the file was read; a config reload dropping the Lua state's `_G` is the plausible candidate, a spawn-time `set_pane_session` failure the other. It does not change the fix (the file tier is wrong for that pane either way), but it does decide whether the placeholder's post-reload badge amnesia is a real, frequent trade-off or a non-event. Closes by logging one line in `spawn_overflow_tab` after the seed and one in `window-config-reloaded` reporting `_G.__WEZTERM_PANE_TMUX_SESSION` size, then reading the ordering after the next sync-driven reload. Review by: 2027-01-01.

- **#19** **`live-panes.json` often publishes `sessions:{}` with only pane `0` — orphan mux clobber** (2026-10-09). While attention hooks were writing `running`/`done` normally, `write_live_snapshot` repeatedly emitted a panes map containing solely the default-workspace `wsl.exe` pane and an empty session reverse map — even though `pane-session/{1,3,4,5,…}.txt` and live managed tabs existed. That empty map made every `done`/`waiting` look unreachable; the old session-wide `forget_by_tmux_session` then wiped sibling `running` within ~1s (mitigated the same day: empty-map skip + per-entry `forget_entry` + refuse-to-clobber-richer-snapshot when `sessions:{}` would overwrite a &lt;30s non-empty map). **Partial cause:** `wezterm cli list` / `list-clients` against the default domain showed a single idle client on workspace `default` (pane 0, idle &gt;1h) while the interactive work/config tabs were clearly alive elsewhere — a second mux (or a detached leftover GUI) was the sparse writer. What is still open: **how that second mux is spawned and kept alive** (manual second WezTerm? canary probe left behind? domain mismatch so CLI attaches to the wrong server). Closes by identifying the process that owns pane 0 vs the process that owns panes 1/5 (Task Manager / `wezterm cli` with explicit `--config-file` / unix domain), then either killing the orphan or pointing both at one mux. Until then the clobber guard + empty-map skip keep badges alive. Review by: 2027-01-01.

- **#20** **Attention right-status can lag disk (`running` 1→3 after unrelated tick)** (2026-10-10; **partial close same day**). Observed on `dev-coco-platform` and re-confirmed on focused Grok: forensics showed `UserPromptSubmit→running` then focused `waiting` **focus_skip removed the running entry**, so ⟳ dropped for the pane the user was watching until the next prompt. **Fix landed:** focused `waiting` keeps a live `running` (`keep_running=1`); focused `done` still removes. Remaining open: (a) why hooks often pick **file** transport (`event_transport=file`) inside agent panes; (b) file-tick `pane_id=0` attribution; (c) `collect_buckets` waiting visibility when `entry_has_live_target` fails. Close with `attention-forensics.sh --around …` after the next odd 1→N jump. Review by: 2027-01-01.

- **#23** **Claude Code reply-language drift after English tool / compact context — L0 + trial L1/L2** (2026-11-04; **trial guard 2026-11-16**). Symptom: mid-session or cold-start replies flip to English (sometimes Japanese) despite the user-level profile's / `AGENTS.md` 简体中文 rule and project memory. **L0:** `"language": "简体中文"` in `~/.claude/settings.json`. **Trial L1/L2:** `scripts/claude-hooks/reply-language-guard.py` — binds to settings `language` (not hard-coded Chinese), `Stop` hard-block once + `PostToolUse` soft nudge, append-only NDJSON at `~/.local/state/reply-language-guard/events.ndjson`; `REPLY_LANGUAGE_GUARD_MODE=collect` for log-only; `--report` summarizes. Seeded from Adonis’s chinese-reply-check shape. **Operator / next-session commit scope:** [`tmux-ui.md#reply-language-guard-trial`](./tmux-ui.md#reply-language-guard-trial) (repo files + docs; machine `settings.json` stays local). **Still open:** Japanese-kana drift when preferred is zh (counts logged, not yet enforced); `PreCompact` Chinese-summary hint; measured before/after on badge flicker from parallel Stop hooks. Closes when a quiet stretch shows no drift, or thresholds are retuned from the events file. Review by: 2027-01-01.

- **#27** **Capabilities still in core after the plugin rollout** (2026-11-21). Helper request domains, the IME badge (fed by `ImeStateSampler` in the helper via `state.env`, not tied to key handling), the browser-slot badge (config shared with `Alt+b` actions / link-open / helper Chrome auto-start), hotkeys (manifest single source) and agent launch (`agent-launcher.sh` single site) are not plugins yet. Each row's reason and closing condition: [`plugin-architecture.md#not-pluginized-yet`](./plugin-architecture.md#not-pluginized-yet). Closes per row: IME after `producer` gains a `helper` kind; browser after plugin-contributed `commands` exist; hotkeys when `render-plugins.sh` merges plugin `commands` into the manifest render with a conflict check; agent launch when `agent` gains a `launch` contribution the launcher reads; helper domains only if a capability must ship without a helper release. Review by: 2027-01-01.

- **#28** **Cross-repo collab: codex never ran live; fe1 flows not on the core** (2026-11-21). P0–P3 of [`collab.md`](collab.md) are live (wezdeck CLI + web, Runtime `wezdeck-runtime-v2026.11.21.1`, fe1 local service v7 + `/collab` page). Two items stay open. (a) The codex backend's stream parsing and `exec resume` flags are only covered by a synthetic fixture — the codex gateway returned 503 during the probe. Closes with one `ticket create … --run --backend codex` against a scratch target, then replacing `scripts/dev/host-agent-invoke/tests/fixtures/codex.stream.jsonl` with the recorded stream. (b) P4 closed 2026-11-21 with the fe1 owner's decisions: fe1 flows' check step **defaults to `ticket research`** (fe1 `0a59749`; `FLOWS_ENGINE=local` or a missing `ticket` falls back) after read-only parity on five real flags (24, 21, 17, 25, 27: identical verdict and proposal, evidence verified on both engines); check proposal `agent` ("交给 Agent 改") opens a collab parent and the flow follows it each tick; fe1 web can reply / close / rerun via local-service jobs (fe1 `4c4fb05`, events carry `via=fe1-web`). "交给 Agent 改" was then run for real through fe1's own `startCollab` / `followCollab` with real Claude workers on scratch repos: run 1 committed `__pycache__/*.pyc` (the scratch repo had no `.gitignore`) and the fresh-session verify rejected it as out of contract scope, so the parent went to waiting-on-human and the flow surfaced the reason — the intended safety loop; run 2 (with the snapshot respecting the repo's `.gitignore`) finished in 67 s, verify passed, the flow saw `done` with the integration branch. Decision recorded: generated files are the target repo's `.gitignore` responsibility; ticket excludes only its own `.ticket/`. Still to watch: the first hand-off on a real flag in a team repo. Original deferral reasoning: flows' check step carries fe1-only system prompts, per-repo `git -C` allowlists, screenshots, a JSON reformat pass and cross-repo evidence verification, and already has its own events UI, so a migration would duplicate or drop features for little observability gain. The higher-value variant is "a flag that needs code changes opens a collab parent" — a product decision for the fe1 owner. (The authenticated production render of fe1 `/collab` was verified 2026-11-21 in the logged-in Ego browser: metrics, 83 live tickets, ticket detail.) **2026-12-01 convergence (`req-20261201-030036-a61fa1`, `c85a083a`):** WezDeck exposed the public `wezdeck ticket …` CLI + `--origin` back-links + archived tombstones, and `fe1` (`80505e95`) retired its duplicate `/collab` UI, local-service `collab.*` proxy, and `followCollab` polling — keeping only triage (`wezdeck ticket research`, results stored in `fe1`) and one-way handoff (`fanout plan --origin …` → `add` → `run --detach`) with a static WezDeck link. Review by: 2027-01-01.

- **#29** **Remote access MVP: phone on cellular, Access, Vercel URL retired** (2026-11-21). [`remote-access.md`](remote-access.md) is live on `wezdeck.yuns.love` and measured only on the home LAN (Windows Chrome → WSL host: WebRTC LAN 1 ms, WebSocket relay 85 ms). Open: (a) a real phone on carrier data — closes with the badge reading and `rtc_state` rows from one session; if WebRTC rarely opens there, add Cloudflare TURN; (b) auth is two shared tokens — put Cloudflare Access on `/console` + `/relay/client` and pin DTLS fingerprints at pairing; (c) the former `wezdeck.vercel.app` URL returned 404 on 2026-11-28 (project deletion remains unverified; the Runtime allowlist already dropped `*.vercel.app`); (d) writes shipped 2026-11-22 as device-signed requests (send / key / reply); close / re-run / new ticket and a DO-side offline queue are still open. Review by: 2027-01-01.

- **#33** **A web console message once present at the terminal and in the transcript but not drawn in the web console** (2026-11-23). 「我核对后发现两处问题…」 (queued mid-turn, written as a `user` line at 14:02:44) was in the transcript and in the relay's parse (index 362), yet the web console's long-open page (build `b0c21a7`) did not show it; a fresh page on the new build drew it, and replaying the transcript at the real pace into the test stack drew it too. Suspected: that page's one-at-a-time reveal stalled behind the reply just before it (`chat-thread.tsx` cursor / `chat-stream.ts`), unprovable after the fact — the old build could not report what it drew. Since `f953c51` the diagnostics snapshot carries `renderedChat` (drawn indices + reveal cursor) and `chat.loadedUsers`. Closes on the next sighting: `wezdeck-host diag` while the message is missing — absent from `loadedUsers` → fetch/merge bug; in `loadedUsers` but not `renderedChat.users` → reveal bug, with the cursor value to fix it; if 30 days pass with no sighting, drop it. Review by: 2027-01-01.

- **#37** **CDP tests and release gates that fail intermittently** (merged 2026-12-01 from #37, #39, #40, #42). Each part closes on its own; the entry goes when all four have.
  - *Session navigation stalls after an approved-device row click* (2026-11-26). On `dev/observablity`, `sessions.cdp.test.ts` and `composer-desktop.cdp.test.ts` timed out waiting for the detail URL even though the click reached the link, the row offset was zero, and the `session` RPC completed. Disabling the new local event collector, sync trace and row prefetch did not change it. An isolated unmodified `HEAD` got past that click but failed later in the same session test at the switcher lookup; the test stack and worktree path differ, so causality is still open. Close by reproducing both revisions against the same fresh fixture and recording the router's pending/error state at the click.
  - *React #418 hydration error in the L0 smoke* (former #39, 2026-12-01). The `4262261d` release (Go-only change, Web identical to the `884a40e1` build that passed at 12:14) failed `smoke-core.cdp.test.ts` once on `pageErrors` with `Minified React error #418` (HTML mismatch, log `~/.local/state/wezdeck/release/20261201-124814.3gpPwE/smoke.log`); the immediate rerun passed. Cause unknown — likely time- or data-dependent SSR text. Closes by capturing the non-minified message (dev build or source map) on the next occurrence and fixing the mismatching node; if it recurs without a Web change, treat it as a flaky gate to fix, not to retry past.
  - *`terminal-client.cdp.test.ts` fails only in full runs* (former #40, 2026-12-01). It counts one write after clicking WezTerm on 我的 › 外观, but in a full run an earlier file can leave WezTerm already selected, so the click writes nothing (`expected +0 to be 1`, `terminal-client.cdp.test.ts:94`). Alone it passes on master and on `c6d879d9`. **2026-12-03:** that explanation does not hold — the test routes `127.0.0.1:35791` per browser context and starts its own mock at Windows Terminal, so no earlier file can preselect WezTerm; 3 runs beside two other files on a loaded machine passed. Closes when a full run fails again with the request log at the click (was the POST routed, did the radio already read checked), or after a full run passes twice in a row.
  - *`sessions.cdp.test.ts` times out opening the composer image preview* (former #42, 2026-12-01). `getByTestId('image-viewer')` never shows after clicking 预览图片 (`sessions.cdp.test.ts:287`). While landing the queued → real handoff fix (`holdDeparted`) it failed 3 of 15 runs with the fix, all between 18:50 and 19:25 and each the first run after a web rebuild; 3 runs without the fix passed, and then 6 more with it passed (3 after a forced rebuild, 3 after a restart). No code path links the change to the preview, so it reads as load-dependent; unproven. Closes on the next failure: rerun with a screenshot and the composer DOM at the click (thumb count, open dialogs, focus) — a remounted or covered thumb names the cause — or after 30 days with no failure in release gates or affected runs.

  Review by: 2027-01-01.

- **#41** **A poll can drop the history a reader loaded by scrolling up** (2026-12-01). `mergeReply` (`web/src/lib/session-cache.ts`) replaces the cache with any reply that is not a contiguous `since` page, so a `full` window (the transcript got shorter than the page's `since`, e.g. a task notification deduplicated) throws away the earlier pages; the content above the reader vanishes and the scroll clamps to the bottom. Seen only in code so far, while chasing 「翻历史时突然到底」. Since 2026-12-01 the page traces it as `chat-history-reset` (and the clamp as `chat-jump source=external`, [`web-observability.md`](./web-observability.md#thread-jumps-to-the-bottom)). 2026-12-03: none of 1086 stored snapshots (`remote-uploads/diagnostics-*.json`) holds a `chat-history-reset`; the dozens of `external` jumps were all 300 → ~40 px glides with `userAgoMs` ≈ `travelMs` — the reader's own flings — and are traced as `source=reader` since, so `external` now means an instant pull only. Closes on the first snapshot that shows the pair: then keep the earlier pages across a `full` reply whose window still lines up with them; if 30 days pass with jumps traced only as other sources, drop it. Review by: 2027-01-01.


- **#45** **Web shape scale: small radii without a role; hand-rolled cards** (2026-12-01; narrowed 2026-12-03). The role radii (`rounded-control` / `card` / `panel` / `sheet`, `web/src/styles/tokens.css`), the square docks (`Dock`, `GlobalBanner`) and `Surface` / `ListGroup` landed, and base components use roles only. 2026-12-03: feature code moved every `rounded-lg` / `xl` / `2xl` / `3xl` onto its role (246 classes; the values are equal, so no pixel moved — checked against the old stylesheet's order for every class passed into a base component), `cn` learned the role names (it kept both `rounded-card` and an override, and the stylesheet's order decided), and the unused `Card` with its three unused callers was removed. Left: 31 `rounded-sm` / `rounded-md` (4 / 6 px, small chips and keys — no role that size; moving them to `control` is a visible 2–4 px change to decide on a page at a time), and ~43 files that hand-roll `rounded-card bg-brand-surface` cards instead of `Surface`. Closes when `FEATURE_SIZE_STEPS` in `web/tests/shape-scale.unit.test.ts` reaches 0; chat bubbles and list rows (Telegram tail corner, Discord hover actions) follow, measured with `web-frame-probe.sh`. Review by: 2027-01-01

- **#46** **`web/dist` was rebuilt under a running test stack by an unknown process** (2026-12-01). Mid-run the preview kept serving old chunk names, which then 500'd, and 9 files timed out test by test. No test, hook or release script in this repo builds a linked worktree's `web/dist`. The per-file stack check (`web/tests/stack-health.setup.ts`) now names it within ms instead of minutes. Closes when a `cdp stack: entry assets do not load` failure is traced to the process that built (`ps` / `build.json` `builtAt` against the run dir's start), or after a month without one. Review by: 2027-01-01

- **#49** **The 60 s window for an upgrade restart's exit Stop is sized from one Grok sample** (2026-12-02). The killed agent's Stop arrived 0.4 s after `session-restart.sh` finished; Claude, Codex and Agy exits were not timed. A later Stop turns an idle row into 完成 again and moves it to the top ([`session-identity.md`](./session-identity.md#phase-2-automatic-upgrade-restart)). Closes when a month of `agent_upgrade outcome=restarted` rows in relay.log shows no `idle`→`done` row for the same session in `attention-transitions.jsonl` within 5 minutes after it, across at least two agent families; if one shows up, widen `ATTENTION_RESTART_EXIT_MS` to cover it. Review by: 2027-01-02.

- **#51** **Two cdp tests fail only when the host is busy, cause not found** (2026-12-02). `pwa.cdp.test.ts` "g h opens the primary host page" hangs rather than runs slow (still timed out at 45 s); `g` arms a 1.2 s window (`console-jump-keys.ts`), unconfirmed as the cause. `host-file-viewer.cdp.test.ts` (desktop: its longtask / CLS budgets, or a 30 s `boundingBox`) joins it at load 20+, in trees with and without the 2026-12-03 back-layer change; 3/3 alone. (`chat-stream.cdp.test.ts`, the third, was test sampling and is fixed: read inside rAF, a busy frame's easing step ran first and the read caught the box grown before the scroller held it — 6–11 px never painted, ≤1 px measured after paint under CPU ×6.) Closes by catching one failure with frame data (URL, `document.activeElement` and the g→h gap for pwa; a Playwright trace for host-file-viewer), then fixing the code or the test. Review by: 2027-01-02.
- **#53** **`chat-copy.cdp.test.ts` times out on master, not only under load** (2026-12-03). "toggles the list block on touch and copies the visible list" hit its 15 s timeout in 4 of 4 runs on 2026-12-03, including a clean checkout of `6f9894c2` (no local edits) and again on `055c505d`; whether it times out at the first `tap()`, the `active` poll or the clipboard read is not known yet (the run logs only the timeout). On 2026-12-03 tapping a list began lighting the item under the finger instead of the whole list (runs of items, `chat-copy.tsx`), and the case became "builds a run of list items by tapping and copies them" — 10 of 10 alone that day, while other files failed at random under load 13–20. Closes after the new case stays green through a week of core and scenario runs (then delete this entry); a timeout in it → rerun alone with Playwright tracing on a quiet host and fix the step that never returns. Review by: 2027-01-03.

- **#55** **Only Claude replies show on the web while they stream; Codex, Grok and Agy show each message once it is complete** (2026-12-03). Claude has `MessageDisplay` (see the `session` row in [`remote-sessions.md`](./remote-sessions.md#session-rpcs)); the other three have no channel of the same cost, checked against official docs and source. **Codex 0.172**: none of its 14 hook events carries text before `Stop` (`last_assistant_message`, whole); the rollout never persists `AgentMessageContentDelta` (`codex-rs/rollout/src/policy.rs`); OTel `codex.sse_event` carries no delta text. Deltas exist only on app-server (`item/agentMessage/delta`): the pane would run `codex app-server --listen unix://…` plus the TUI on `--remote`, with the host as a second subscriber (`thread/resume` on a running thread) — two processes per pane, `--remote` still experimental, and which connection gets approval requests unverified; we run `--no-daemon` because the shared daemon bound web input to the wrong pane (`4701960a`). **Grok 1.0.98**: no streaming hook (`~/.grok/docs/user-guide/10-hooks.md`), `updates.jsonl` gets one `agent_message_chunk` per reply, `--include-partial-messages` is `-p` only; a leader / `features.shared_daemon` ACP second client might see chunks, unverified, and leader mode excludes sandbox. **Agy 1.5.21**: no hook carries reply text; `transcript.jsonl` is written per finished step. Orca (stablyai/orca) streams only in chats it hosts itself (its own app-server, stream-json, `agy acp`); for a TUI the user runs it also shows whole messages. Deliberately not built: phase A already pushes each message as it lands, and Codex's in-turn messages are mostly short. Reopen when Codex or Grok ships a display / message-delta hook like `MessageDisplay`, or Codex `--remote` leaves experimental with documented multi-client approval routing; then start with a PoC in an isolated tmux (second connection receives deltas, approvals still reach the TUI). Review by: 2027-01-05.

- **#56** **A queued bubble can show one frame a reply line too low** (2026-12-04). In `session-queued-handoff.cdp.test.ts` (history past one screen), about 2 runs in 12 paint one frame with the bubble 24 px down: the reply above grew a line, and the pinned follow (`chat-scroll.ts`) moved `scrollTop` a frame later, not before that paint. It is not the 41 px drop-and-glide or the 145 px collapse fixed the same day: those were a follow that glided and a first floor re-estimated from a long reply (`chat-progressive.ts`). The likely cause is the growth landing inside another ResizeObserver callback, so the shallower observer only runs next frame; not proven. Once in about 20 runs the real message also landed 52 px below the bubble it replaced (the test's settle check failed; not traced). The test lets lone frames (≤ 30 px) pass; under four parallel stacks two showed in one run. Closes when the frame is traced to its callback and the test goes back to no outlier, or when 20 straight runs show none. Review by: 2027-01-04.

- **#58** **Phone keyboard drops for ~0.1 s mid-typing while the field keeps focus** (2026-12-09). Android phone snapshots since 2026-11-23: the layout viewport goes 431 → 714 → 431 (or 367 → 431 → 714 → 650 → 367 with a taller IME) in 70–155 ms, no blur, in the session composer and the ask card's own-answer input alike; the person reports it often, during plain typing. No page event was traced before any of them, so IME rebuild vs a page write restarting the IME is not settled. `console-keyboard-hold.ts` now holds the shell's bottom edge for up to 250 ms while an editable keeps focus (`keyboard-hold` trace: `started` / `absorbed` / `released`), and `started` carries the 1.5 s before it — input types (`ime` = composing), key codes, attribute changes on the field or an ancestor (`attr`), and `scriptValue` (a value no input event produced). Closes when a few `started` rows show what precedes the drop: page writes → fix that write; only IME input → move the finding to [`known-external-issues.md`](./known-external-issues.md) and keep the hold. Review by: 2027-01-09.

- **#59** **Full `go test` runs of `native/wezdeck-host` fail now and then on tmux timing** (2026-12-16). Before the session-groups change, 2 of 6 full runs failed, each on a different test (`TestSwitchConversationReplacesIdleSourceAfterTargetReady`, `TestReadOnlyTmuxWriteStages`); after it, 6 of 6 passed, but the post-release run of 2f6e0ff2 and one local run failed `TestDeleteDormantSessionFollowsMovedPin` with `worktree_reason:in_use` (8 of 8 alone pass; not reproduced on the older code). Suspected: the tests read pane or process state before the killed process is gone. Closes when each of the three waits for the state it asserts and 20 full runs pass. Review by: 2027-01-16

- **#60** **A dormant session opened after a WSL restart showed read-only with no messages** (2026-12-23). After the 09:02 restart, `3b6dbf82…` (Claude, 91 MB transcript, NUL tail) restored dormant; the phone page showed it read-only and empty instead of the 休眠中 notice with history. Its diagnostics had 7 pushed reads for the visit and no `session-sync` row, so no detail reply was applied; the host side does not reproduce: a local `session` read of another dormant 122 MB transcript with a NUL tail returned `dormant`, `can_recover` and messages in 0.7 s, and the NUL tail is only a partial line `loadTranscript` waits on. Suspected: the page's cached detail from before the restart (old host's `messages_rev`) against the new host's reply. Closes on the next sighting: run `wezdeck-host diag` while the page is empty — a `session` read error or a reply that is never merged says which side; if 30 days pass with no sighting, drop it. Review by: 2027-01-23.

- **#61** **The Agy subagent filter keys on `rootConversationId`, but no subagent payload has been captured yet** (2026-12-30). The 2026-12-19 filter read `parentConversationId` only and never fired (zero `agy subagent hook skipped` rows in runtime.log; the yuns-love-apps pane still flipped to subagent `26d1f783…`, whose first transcript row names the main `441b974b…` as sender). A live capture of the main conversation's hooks showed `rootConversationId` equal to its own `conversationId` and no `parentConversationId`; the subagent side is inferred from the field name. Closes when `agy subagent hook skipped` with a `parent_id` appears in `runtime.log` after the next subagent run, and the pane's rows in `attention-transitions.jsonl` keep one session id. If a forked or resumed main conversation ever reports a foreign `rootConversationId`, its hooks would be dropped; check for a pane whose badge never moves. Review by: 2027-01-30.

- **#62** **Headless Chromium on this host stopped firing `requestAnimationFrame`** (2026-12-31). A blank page in Playwright's headless shell or `channel: 'chromium'` (153.0.8010.12, installed 2026-12-08) counted 0 frames a second, visible and focused, also with `--disable-gpu` or SwiftShader; timers ran. Every cdp test that waits on frames then fails: `chat-stream.cdp.test.ts` failed all three cases on HEAD and with the change (never saw `[data-growing]`), after passing through 2026-12-28. Earlier the same day some runs did paint (a real session page streamed at 1× DPR: 300–800 frames in 20 s), others painted nothing; load was 6–11. ego (Windows GPU) painted normally throughout, so the `--grow-fresh` check was made there. Tried without effect: the older headless shell binary, `--disable-gpu`, SwiftShader, `--disable-gpu-vsync` / `--disable-frame-rate-limit` (one launch painted 56 frames, the next three none); it also blocks `wezdeck-release.sh`'s L0 smoke. `web-jank-probe.sh` checks a blank page first and stops. Closes when the blank-page frame count is explained (a host state, a Chromium flag, or load) and `chat-stream.cdp.test.ts` passes again; check first with a one-page rAF count before reading any cdp failure as a product bug. Review by: 2027-01-07.
