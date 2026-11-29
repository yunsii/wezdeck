# Diagnostics

Use this doc when you need logs, smoke tests, or troubleshooting paths.

## Logging Defaults

- WezTerm-side diagnostics are configured in `wezterm-x/local/constants.lua` under `diagnostics.wezterm`.
- Runtime shell diagnostics are configured separately in `wezterm-x/local/runtime-logging.sh`, starting from `wezterm-x/local.example/runtime-logging.sh`.
- Both logging systems are enabled by default at the `info` level for control-plane events.

## Conventions for Emitting Logs

Author-facing rules — file placement, render-path discipline, category schema, levels, required fields, and the field-name dictionary — live in [`logging-conventions.md`](./logging-conventions.md). Read that doc before adding a new logger callsite, a new category, or a new log file.

## WezTerm Diagnostics

- When `diagnostics.wezterm.enabled = true`, WezTerm writes structured lines to the configured file and also shows them in the Debug Overlay.
- Current WezTerm-side diagnostics categories include `workspace`, `vscode`, `chrome`, `clipboard`, `command_panel`, `wezdeck_runtime`, `hotkey`, `latency`, `agent_cli`, `attention`, `tab_visibility`, `event_bus`, `keybindings`, `layout`, and `link`. When `diagnostics.wezterm.categories` is a non-empty allowlist, every category you care to grep later must be listed as `true` — otherwise those rows are filtered at emit time (this is how Ctrl+n / keybinding / layout warnings went missing before).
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
| `phase_tabvis_ms` | `tab_visibility.tick` + sample / overflow-collision / hot-reorder |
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
| `LoadAvg·12` | warn — amber; default `loadavg_1 >= 8` |
| `LoadAvg·23` | crit — red; default `loadavg_1 >= 16` |

Same "presence is the signal" contract as `WslDisk·` / `Memory·`. Classification is **CPU-only** (ignores mem `level`), so a pure CPU storm with memory still `ok` still lights the bar — the 2026-10-28 typing-stickiness shape. Stale-recorder `?` stays on `Memory·` (shared producer) so the bar does not grow a duplicate. Renderer: [`wezterm-x/plugins/load-guard/lua/badge.lua`](../wezterm-x/plugins/load-guard/lua/badge.lua). Thresholds: `warn_loadavg_1` / `crit_loadavg_1` in the `load-guard` plugin config (override in `wezterm-x/local/plugins.json`). Placement: after `Memory·`.

## Runtime Diagnostics

### Local Web events

- Local Web events: [`web-observability.md`](./web-observability.md).
- Agent token output rate (loopback OTLP collector `wezdeck-wsl otel` + transcript fallback, `scripts/dev/token-rate-report.sh`): [`agent-token-rate.md`](./agent-token-rate.md).

- When `WEZTERM_RUNTIME_LOG_ENABLED=1`, the runtime scripts append structured lines to `WEZTERM_RUNTIME_LOG_FILE`.
- `sync-runtime.sh` prints a one-line tmux reload result to the terminal, while the full structured detail still goes to `WEZTERM_RUNTIME_LOG_FILE`.
- `sync-runtime.sh` also prints `[sync] step=...` milestones for the chosen target, helper install, bootstrap refresh, and tmux reload status. Each gated step (`helper-install`, `helper-ensure`, `lua-precheck`, `deps-check`) emits an explicit `status=skipped reason=...` line when its skip-if-current check passed; full reasons + force-bypass envs are tabulated in [`daily-workflow.md#skip-if-current-and-force-overrides`](./daily-workflow.md#skip-if-current-and-force-overrides).
- Runtime logs rotate with `WEZTERM_RUNTIME_LOG_ROTATE_BYTES` and `WEZTERM_RUNTIME_LOG_ROTATE_COUNT`.
- Leave `WEZTERM_RUNTIME_LOG_CATEGORIES` empty to capture all runtime categories, or set a comma-separated list such as `vscode,workspace,worktree`.
- Current runtime categories include `vscode`, `workspace` (includes F5 `refresh-current-window` invoked/completed/failed), `worktree`, `managed_command`, `command_panel`, `task`, `provider`, `sync`, `agent_cli` (Ctrl+n `/new` vs Ctrl+Shift+n fresh respawn vs `clear` + pane role tag set/clear), `attention` (jump toast / empty / completed), `layout`, and `session_bridge` (`Ctrl+k w` claw take).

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
| `Ctrl+k w` claw take failed | `category="session_bridge"` — `session-bridge take failed` (toast alone used to evaporate) |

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
| Palette Refresh session / workspace / all “did nothing” | `category="workspace"` — `session refresh invoked` / `completed` / `failed` (`action=refresh-current-session\|…`, `outcome=refreshed_*`) plus `command_panel` item completed/failed |

```bash
grep -E 'pane close-current|session refresh ' ~/.local/state/wezterm-runtime/logs/runtime.log | tail
```

### Sync-side state files

Three small artifacts under `$WEZTERM_RUNTIME_STATE_DIR` (i.e. `%LOCALAPPDATA%\wezterm-runtime\` in hybrid-wsl) drive sync's skip-if-current decisions; deleting any of them forces the next sync to run the corresponding gate from scratch:

- `bin/helper-install-state.json` — written by the PowerShell installer at the end of every successful install. Its **mtime** is sync-runtime's "last successful helper install" marker; `find -newer` on `native/wezdeck-runtime/windows/src/**` and the `release-manifest.json` against this file decides whether `dotnet publish` runs again.
- `state/helper/state.env` — written by the running wezdeck-runtime every ~250ms. `ready=1` + filesystem mtime within ~10s of now is sync-runtime's "helper alive" signal that lets `helper-ensure` skip the PowerShell round-trip. CRLF line endings (PowerShell-written) — readers must strip `\r` before string-comparing values.
- To force-stop a helper during canary cleanup or recovery, run `scripts/dev/stop-wezdeck-runtime.sh --canary` (live helper: no flag; all helper managers: `--all`). The next WezTerm/helper ensure recreates the daemon.
- `lua-precheck.ok` — empty sentinel touched by `sync-runtime.sh` after each successful Lua precheck. `find -newer` on `~/.wezterm-x/lua/`, `~/.wezterm-x/repo-worktree-task.env`, and the precheck script itself against this file decides whether to re-run the precheck.

`sync-runtime.lock` + `.holder` (WSL `~/.local/state/wezterm-runtime/`) serialize syncs ([`daily-workflow.md`](./daily-workflow.md)); `runtime.log` rows `sync-runtime waiting for the sync lock` / `gave up waiting` / `windows runtime back after install` (`install_to_running_ms`) show contention and how long the runtime was away. The web console's status band reads 离线 once the local Runtime missed a couple of polls, marks a Runtime younger than 5 min 刚重启, and toasts when its `instance_id` changes under an open page (client trace `runtime-restart`, `gone_s`).

`logs/deps-check.log` is a separate artifact: it's both the deps-check output (since the check now runs detached, see daily-workflow.md) AND the daily-rate-limit gate (its mtime date is compared against today's date).

## Traceability

- Runtime and WezTerm log lines include a shared `trace_id` so related subprocesses can be correlated while debugging.
- In `hybrid-wsl`, `%LOCALAPPDATA%\wezterm-runtime\logs\wezterm.log` and `%LOCALAPPDATA%\wezterm-runtime\logs\helper.log` are the main diagnostics files.
- WezDeck Runtime reuse diagnostics emit explicit decision fields such as `decision_path`, `registry_hit`, `matched_process_count`, `matched_process_ids`, and `matched_window_found`.
- The helper installer prints and records its chosen source as `install_source=local|release`, and writes the last installed release metadata to `%LOCALAPPDATA%\wezterm-runtime\bin\helper-install-state.json`.
- Release installs also report `release_archive_source`, `release_archive_path`, and `release_download_url` so you can distinguish cache hits, manually preloaded archives, URL overrides, and direct manifest downloads.

## Hotkey Usage Counter

Aggregate press counts — no event log — for every WezTerm keymap entry and the tmux command-chord actions. The counter is meant for "do I press this often enough to deserve a better key" decisions, not forensics.

- Storage: `~/.local/state/wezterm-runtime/state/hotkey-usage.json` (WSL ext4 via `WSL_HOTKEY_USAGE_FILE` in `wsl-runtime-paths-lib.sh`). Pure WSL bash writer + reader — not under `%LOCALAPPDATA%`. Single JSON file, no rotation.
- File layout (versioned):

```json
{
  "schema_version": 1,
  "updated_at": "<ISO8601 UTC>",
  "hotkeys": {
    "<manifest.id>": {
      "count": <int>,
      "first_seen": "<ISO8601 UTC>",
      "last_seen":  "<ISO8601 UTC>"
    }
  }
}
```

- Writers (both take the same `<hotkey_id>` argument and share a file lock):
  - WezTerm side: [`wezterm-x/lua/usage.lua`](../wezterm-x/lua/usage.lua) spawns [`scripts/runtime/hotkey-usage-bump.sh`](../scripts/runtime/hotkey-usage-bump.sh) via `background_child_process` (fire-and-forget; no blocking on the keypress path).
  - tmux chord side: each `command-chord` binding in `tmux.conf` prefixes the action with `run-shell -b "bash .../hotkey-usage-bump.sh <id>"`.
- Ids are the manifest entry ids from [`wezterm-x/commands/manifest.json`](../wezterm-x/commands/manifest.json). Every hotkey should be registered there (enforced by the rule in [`AGENTS.md`](../AGENTS.md)); ad-hoc ids that ever slip through render with label `(unregistered)` in the report, which is the signal to add the missing manifest entry.
- Run [`scripts/dev/hotkey-usage-report.sh`](../scripts/dev/hotkey-usage-report.sh) for a sorted table (count, keys, id, label, first-seen, last-seen ages). `--json` dumps the raw counter, `--path` prints the resolved file path.
- For **recent-day intensity** (per-day `Alt+l` / peers, group mix, densest hours) prefer [`scripts/dev/habit-report.sh`](../scripts/dev/habit-report.sh) — see [Habit report](#habit-report). The aggregate counter alone understates short-lived high-frequency ids.
- Deleting the counter file is safe and resets all counts; the bump script recreates it on the next press.
- The counter is aggregate-only. For **per-press audit** of WezTerm-layer bindings, look at `category="hotkey"` rows in `%LOCALAPPDATA%\wezterm-runtime\logs\wezterm.log` (filtered via `diagnostics.wezterm.categories` — keep `hotkey = true` when using an allowlist):

  | message | Meaning |
  |---|---|
  | `pressed` | Keymap wrap entered — the binding fired (or at least reached Lua after any UI-thread queue) |
  | `dispatched` | `perform_action` returned — `ok="1"` means no Lua error; `duration_ms` is wrap wall time |

  Shared fields: `hotkey_id`, `workspace`, `pane_id`, `domain`. Nested action logs (for example `category="workspace" message="workspace open completed"`) carry the same `hotkey_id` when the open was driven by a hotkey wrap, so one grep correlates press → business logic:

  ```bash
  grep 'hotkey_id="workspace.switch-work"' \
    /mnt/c/Users/*/AppData/Local/wezterm-runtime/logs/wezterm.log | tail
  ```

  How to read a "key did nothing" report:
  1. **No `pressed`** — binding never reached Lua (IME swallow, wrong layer, focus elsewhere, or UI thread still blocked so the wrap has not run yet).
  2. **`pressed` but no `dispatched`** — handler still running / crashed before return (`ok="0"` on a later dispatched row).
  3. **`dispatched ok=1` but no matching action log** — wrap finished but the action was a no-op or lives outside logged code (built-in WezTerm action with no Lua side effect).
  4. **Both hotkey rows + action log** — logic ran; if the UI still felt stuck, look at preceding `slow status tick` / `phase_*` rows.

  tmux chord bumps do **not** emit these lines (the shell bump path has no pane context); only WezTerm keymap wraps do.

## Habit report

Personal **agent-efficiency, work-focus and intensity** metrics over recent
days, including configured work-repository commit paths; complementary to the workflow timeline.

- Entry: [`scripts/dev/habit-report.sh`](../scripts/dev/habit-report.sh)
  (orchestrator: `scripts/dev/habit-report.py`; plugins:
  `scripts/dev/habit_report/providers/{claude,grok,codex}.py`).
- **Primary (pluginized):**
  - Concurrent agents — `runtime.log` `hook emitted agent status`
    (`running` / `waiting` / `done`), **pane-scoped** (`tmux_socket|tmux_pane`)
    with **30m TTL** (same spirit as attention TTL). Raw `session_id`
    occupancy is only emitted as `raw_sid_max_running` (diagnostic): sids that
    never got `done` otherwise accumulate across days and inflate the peak.
  - Skills / MCP / CLI / **usage** — per-provider collectors into one schema
    (`skills`, `mcp`, `cli`, `tools`, `verify`, `session`, `usage` with `by_model`):
    | Provider | Source (current) |
    | --- | --- |
    | Claude | `~/.claude/projects/**/<session>.jsonl` — `tool_use` (`Skill`, `mcp__…`, `Bash`) **plus** user slash (`<command-name>`, `<forked-skill-launch>` for `/code-review` / `/goal` 类); session = turns/chars/images/urls + active-time/segments + Edit/Write rewrites; **usage** = last `cost-state` when session `startTime` (epoch ms) is in-window (skips `subagents/` and pre-window carryover lifetimes) |
    | Grok | `~/.grok/sessions/<cwd>/<session-id>/` updates+chat_history+events; slash via cwd-level `prompt_history.jsonl` (counts only — **not** for duration); `/goal` duration from `goal_updated.elapsed_ms`; **usage** = `usage.json` turns with `endedAt` in window (`costUsdTicks/1e9` ≈ USD estimate) |
    | Codex | `$CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl` — `function_call` (not `history.jsonl`); includes `.codex/skills/.system/<name>/SKILL.md` loads; light session timing from timestamps; **usage** = sum in-window `payload.info.last_token_usage` deltas (no native USD; short sessions without `token_count` stay 0) |
  - Session duration: **active minutes** (inter-message gaps capped at 15m) + **segments** (split on >2h idle). Wall-clock first→last is diagnostic only (resume / multi-day continue inflate it). `/goal` uses harness `elapsed_ms`, not session wall clock.
  - User feed: `user_chars` = human typed+paste; `typed_chars` / `paste_chars` split on ``` fences. Protocol/agent rows on the user channel go to `session.injected` **per kind**, and **per provider** under `by_provider.*.session.injected` (Skill body, system-reminder subtypes, compact continuation, task-notification, harness role, user_info envelope).
  - Keywords: jieba posseg + `stopwords_zh.txt` + synonyms (`keywords.example.json` / `~/.config/habit-weekly/keywords.json`) over cleaned feed with fences stripped; `session.keywords.top` only (no raw utterances).
  - Optional collectors (`habit_report/plugins/`): **auto-detect**. `--plugins auto|off|all|rime,git_churn`.
    - **rime**: enables when counter lua / `rime-commits.jsonl` exists; `plugins.rime` (+ alias `rime_commits`); join `host.foreground` from `helper.log` **+ rotations** `helper.log.N`, and `wezterm-pane-focus.jsonl` (from `tmux-focus-emit.sh` on pane focus change) into `wezterm.agent.*` / `wezterm.shell` (non-WezTerm buckets keep the OS process name, e.g. `Feishu` — not folded into `other`); also emits raw **`by_process`**. Pane jsonl must be newline-delimited (writer fixed; parser also accepts historical concatenated blobs). Install: [`scripts/dev/rime-commit-counter/`](../scripts/dev/rime-commit-counter/).
    - **git_churn**: enables on `workflow.device_profile = 'work'` or `~/.config/habit-weekly/git-churn.json`; scans `roots` with `git log --numstat`. `include_remote_hosts` limits origin hosts; `exclude_repos` / `exclude_repo_globs` / `exclude_path_globs` narrow results (example: [`git_churn.example.json`](../scripts/dev/habit_report/git_churn.example.json)). The standalone WezDeck work-focus section is omitted when this repo is outside the same output scope. No commit messages in payload.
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

## Smoke Tests

- Browser backend (`ego` \| `cdp`): `apply-browser-backend --set ego|cdp` writes
  `~/.config/shell-env.d/wezdeck-browser-agent.env` and OpenClaw MCP/skill links.
  Assert with `openclaw/scripts/smoke-readonly.sh` (checks backend, MCP presence/
  absence, `ego-browser` or CDP `:9222`). Workflow:
  [`browser-debug.md#browser-backends-ego--cdp`](./browser-debug.md#browser-backends-ego--cdp).
- For a repeatable live smoke test of the Windows runtime host, run [`scripts/dev/check-windows-runtime-host.sh`](../scripts/dev/check-windows-runtime-host.sh) from WSL.
- The Windows host smoke test validates both text and image clipboard IPC, including the tracked [`copy-test.png`](../scripts/dev/windows-runtime-host/cases/fixtures/copy-test.png) fixture.
- For the repo-local agent clipboard wrapper, run [`scripts/dev/check-agent-clipboard.sh`](../scripts/dev/check-agent-clipboard.sh) from WSL. It writes text through `scripts/runtime/agent-clipboard.sh`, reads it back through `resolve_for_paste`, then repeats the flow for the tracked image asset.
- For dependency drift (wezterm / tmux / go) against upstream latest and the repo's declared floors (tmux 3.7 in `scripts/runtime/tmux-version-lib.sh`, go 1.21 in `native/picker/go.mod`; wezterm has no floor), run [`scripts/dev/check-deps-updates.sh`](../scripts/dev/check-deps-updates.sh) from WSL. Read-only; skips `go` when no `go` binary is on PATH; degrades to `offline?` when GitHub or `go.dev` are unreachable. Exits non-zero on floor violation or "update available". Also runs automatically as the last `sync-runtime.sh` step in advisory mode (`--advisory --no-color --timeout 4 --prefix '[sync] '`); set `WEZTERM_SYNC_SKIP_DEPS_CHECK=1` to skip it during sync.
- For a visual flash in the web console's split (switching sessions / tickets), run `scripts/dev/web-frame-probe.sh sessions|tickets` (ego, frame by frame): [`remote-access.md#testing-locally`](./remote-access.md#testing-locally).
- For tmux reset regressions, prefer the isolated repo test suite:

```bash
bash tests/tmux-reset/run.sh
```

- For the agent-attention pipeline, run [`scripts/dev/test-agent-attention.sh`](../scripts/dev/test-agent-attention.sh) from inside a WezTerm pane. The default subcommand drives the real hook, asserts the shared state file reflects each transition, and polls `wezterm.log` for a `category="attention" message="tick received"` line per emission. State keys on `pane:<WEZTERM_PANE>` so the entry is scoped to the current WezTerm pane and the run ends with it removed.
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
- If **console** typing/mouse feels sticky (or OPPO Pad remote feels bad) while guest CPU looks fine: split “console sticky” vs “Pad-only sticky”, check Windows uptime / `VmmemWSL` / long-lived WezTerm, and OPPO same-LAN vs `<home-lan>` cross-net. Full playbook: [`remote-input-stickiness.md`](./remote-input-stickiness.md).
- **Sticky title says repo A, `Alt+l` lands on `…`, overflow shows browse.** Grep `level="warn".*inconsistent:` in `wezterm.log`. Messages: `sticky title/session mismatch`, `jump projected to overflow despite sticky-visible tab`, `overflow collision on ghost-visible session` (fields: `session` / `tab_title` / `titled_host_session` / `fought_recent_project`). Pair with `live-panes.json` (`tab_title` vs `tmux_session`) and `pane-session/<id>.txt`.
- **Sticky title says repo A, `Alt+l` lands on that tab, but the running agent is repo B (same workspace).** Same-workspace pane-id recycle: memory tier still maps the new sticky tab to the previous occupant's session while `pane-session/<id>.txt` already names the new one. Grep `healed title/session mismatch from file tier` (post-fix self-heal on the snapshot tick) or `inconsistent: sticky title/session mismatch` (unhealable). Confirm with `live-panes.json` showing two panes claiming one `tmux_session`, and `pane-session/<id>.txt` disagreeing with the live map for the titled tab. `activate_in_gui` also prefers the entry's stored pane when it still hosts the session, so a stale reverse hit cannot win.
- For agent-attention "never enters running / done vanishes / badge flickers", **run `scripts/dev/attention-health.sh` first** (also advisory on every sync). It flags `live-panes sessions={}` while entries or `pane-session/*.txt` still exist — the 2026-10-09 orphan-mux clobber. Then grep `wezterm.log` for `level="warn"` + `sessions_map empty` / `refuse to clobber` / `forget entry` (throttled to 60s). Close idle default-only WezTerm windows if `wezterm cli list` shows a single pane while managed tabs are clearly open elsewhere.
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

  ```bash
  LOG="${XDG_STATE_HOME:-$HOME/.local/state}/wezterm-runtime/logs/runtime.log"
  grep -E 'level="(error|warn)"' "$LOG" | tail -40
  grep -E 'hook aborted|adapter payload degraded|grok theme|focus-filter unhealthy|agent launcher failed|shell-env check' "$LOG" | tail -40
  ```

  Messages: `hook aborted` (emit non-zero exit), `adapter payload degraded` (JSON with no usable fields), `grok theme patch failed` / `grok theme patched`, `grok focus-filter unhealthy`, `agent launcher failed`, `shell-env check warning` (`category=sync`, advisory during publish). Intentional attention skips stay `info`. Interactive injection itself is `scripts/dev/check-shell-env.sh` (a gate inside `check-runtime.sh`).
- If the tmux status line still reflects stale branch or change counts after a local `git` command and only catches up on the next 30s poll, the recommended prompt hook is probably not installed. From an affected tmux pane run `typeset -f __tmux_status_prompt_refresh >/dev/null && echo ok || echo missing`; when it prints `missing`, add the source line documented in [`setup.md`](./setup.md#tmux-status-prompt-hook) to your shell rc and re-source it — existing shells will not pick up the hook until you do.
- If a managed tab’s layout looks wrong (uneven panes, content not filling the WezTerm window, status “too tall”) and `list-panes` already looks ~equal: **compare PTY `TIOCGWINSZ` to `tmux list-clients` size before trusting pane ratios.** WezTerm can grow the pts while `tmux attach` keeps a stale client size; `refresh-client -S` alone often does not converge. Check **every** work-tab client (background tabs can lag while the active sibling is already correct). `Ctrl+k r` / resize auto-heal now SIGWINCHes all drifted clients. Full symptom table, triage commands, and fix-layout steps: [`tmux-ui.md#layout-heal-fix-layout`](./tmux-ui.md#layout-heal-fix-layout).
- If text paste is fast but image-path paste stops working in `hybrid-wsl`, **first** confirm Windows drives are mounted (`findmnt /mnt/c` → `C:\`, not guest ext4). Shell spam of `wsl: Failed to translate 'C:\…'` is the same failure — see [`development-environment-troubleshooting.md#windows-drives-not-mounted-failed-to-translate`](./development-environment-troubleshooting.md#windows-drives-not-mounted-failed-to-translate). Only after `/mnt/c` is real: sync the runtime, reload WezTerm, and inspect the shared `trace_id` across the WezTerm and helper logs.
- In `hybrid-wsl`, WezTerm prewarms the WezDeck Runtime during GUI startup, then still falls back to on-demand ensure when the helper later goes stale or bootstrap state is missing.
- To reproduce the release fallback on a machine that already has Windows `dotnet`, run sync with `WEZDECK_RUNTIME_INSTALL_SOURCE=release` and inspect `helper-install-state.json` plus the `[helper-install]` terminal lines for `installed_source`, `release_version`, and the installed binary paths.
- If GitHub downloads are too slow, place the zip at `%LOCALAPPDATA%\wezterm-runtime\artifacts/wezdeck-runtime\<version>\<assetName>` or set `WEZDECK_RUNTIME_RELEASE_ARCHIVE`, then rerun sync and confirm `release_archive_source=preload_versioned|preload_flat|explicit_archive`.

## Open questions

Things left unverified or deliberately deferred, with how to close them. Dated so staleness is visible — a claim here older than the code it describes should be re-checked, not trusted.

1. **`agent-cleanup.sh --kill` on a stopped process group is unverified end to end** (2026-07-29). The `SIGCONT`-then-verify path was added after observing the same pgid "terminated" every 30 minutes for 38 hours, but the fix itself was never run against a live stopped group — the local auto-mode classifier blocks `kill`, and the one real specimen was cleaned up manually before the fix landed. Closes when a `lingering=` field or a `signalled … but it is still alive` line shows up in `runtime.log`, or by deliberately `kill -STOP`-ing a throwaway process group and running `--kill --min-age 0` against it. Until then, treat `killed=` in that script's logs as "signalled and confirmed gone" only for non-stopped groups.
2. **`uxc-session-reaper.sh` reports `reclaimed` slightly before it is true** (2026-07-29). `uxc daemon stop` returns once the daemon is down, but the stdio children exit asynchronously — a check immediately afterwards can still see `child_pid` alive, and a check a moment later finds it gone with no orphans. The outcome is correct, only the wording leads. Left alone deliberately: adding a poll loop would trade real complexity for a cosmetic fix. Revisit only if an orphan is ever actually observed.
3. **Next.js dev servers reach ~6 Gi of swap on their own** (2026-07-29). Independent of the MCP work: one `next dev` process was found holding 5.95 Gi of swap with `VmHWM` 6.8 Gi, was cleaned up, and a freshly started one reached 6.1 Gi again within hours. Nothing in this repo manages those processes; restarting them periodically is currently the only mitigation. Worth a decision on whether that belongs in `agent-cleanup.sh`'s scope or stays manual.
4. **Concurrent sessions share one MCP process, so they also share its page-selection state** (2026-07-29). Be precise about what changed, because concurrent interference is **not** new — every MCP instance, resident or uxc-managed, drives the same Chrome on 9222, so anything living in the browser (pages, DOM, login state) was always shared. What moved is the state that lives in the *MCP process*: the selected page and the snapshot `uid` map. The daemon keys sessions on `stdio:{endpoint}:{auth_fingerprint}` with no caller identity, so all agents land on one child and now share those too.

   | scenario | resident MCP | via uxc |
   |---|---|---|
   | two sessions driving the **same** page | already unsafe (browser-level) | unchanged |
   | two sessions driving **different** pages | safe | **can cross wires** |

   So the delta is exactly one case: work on separate pages, previously safe, can now silently mis-target — A selects page 2, B selects page 5, A's next `take_snapshot` returns page 5 without erroring. Wrong data, no failure signal. Do not read this as "uxc introduced concurrency problems"; the browser-level ones predate it and reverting to resident MCP would not fix them.

   The mitigation is `--experimentalPageIdRouting`, which removes the implicit selected-page: measured, it turns `take_snapshot` into `required: ['pageId']`, `click` into `required: ['pageId', 'uid']`, and leaves `list_pages` as the only page-scoped tool needing no id. Its cost is that it **breaks every example in upstream's skill** (`click uid=3_0` starts failing on a missing `pageId`), and upstream documents no such mode. A second option — a distinct endpoint string yields a distinct `session_key` and hence a separate process — isolates fully but gives back the single-instance win.

   `pageId` is safe to hold onto: it is a stable allocated id, not a list position. Verified by opening two scratch pages (6, 7), closing 6, and confirming 7 stayed 7 rather than sliding down — consistent with v1.6.0's `keep page ids unique across browser reconnects` (#2345). Ids do differ between *separate* MCP process instances, which is why two `list_pages` runs against different children can order the same tabs differently; within one child they are stable. So routing is a sound fix, not a partial one.

   Neither is applied yet: the collision needs two agents driving the browser inside the same 10-minute window, plausible here but not routine. Escalate to `--experimentalPageIdRouting` the first time a snapshot is observed returning the wrong page — do not wait for a second occurrence, since the failure is silent.
5. ~~**`goMemLimit: "6GiB"` is applied; the CPU benefit is still unproven**~~ → **closed 2026-08-04 19:31.** The fix is verified, and the diagnosis survived its falsification test. Reloaded at 17:03; 2 h 28 m later the `ai-video-collection` server sat at **RSS 3.55 Gi — past the old 3 GiB cliff — on 14 m 41 s of CPU (10.2 % average, and 4 of 6 instantaneous 10 s samples at 0 %)**. Under the old limit that same RSS meant a permanent 145 %, so this is the decisive comparison: **CPU −93 % at equal-or-higher memory**. `VmHWM` reached 5.21 Gi and RSS then fell back to 3.55 Gi, which the old configuration could never do — it could not get below 3.94 Gi. Swap 0.

   Two notes for whoever reads this later. **The tripwire is live heap, not peak RSS.** The 5.21 Gi peak is GC slack (`GOGC=100` grows the heap toward 2× live before collecting), and a soft limit only turns pathological when *live* heap exceeds it — live is ~2.9–3.6 Gi here, so the 6 GiB ceiling still has ~2× headroom despite the peak looking close. **And per-project cost is not a fixed number**: at the same moment, the `dev-web-cmdb` worktree of the *same* monorepo held 58 Mi on 2 s of CPU, 63× less, purely because no TS file had been opened in that window. tsgo's cost tracks which `tsconfig` projects get loaded by the files you actually open, not repository size — so "one resident cost per project" badly overestimates.
6. **Where the heap goes — and why it grows 2.82 → 3.94 Gi over a day — is unmeasured** (2026-08-04). Raising the limit stops the CPU burn but does not make the heap smaller. Two separate questions: whether ~2.8 Gi is a reasonable cold cost for this monorepo's type information, and whether the +1.1 Gi drift across 21 h of editing is legitimate working set or a leak. The second matters more, because a leak would eventually cross any limit and reinstate the burn. The extension exposes `js/ts.server.pprofDir` plus `dev.saveHeapProfile` / `dev.saveAllocProfile` commands, so a real heap profile is available — it needs a Go toolchain for `go tool pprof`, which is not installed here. Until someone looks, "3.9 Gi is just what this project costs" is an assumption, not a finding.
7. **`validate.enabled: false` looks honoured; the rest of the tuning block is still unverified** (2026-08-04, revised same day). The earlier reading here — "delivered but seemingly ignored, because `textDocument/diagnostic` keeps being handled" — was **too strong**. Latency settles it: 97.7 % of 9 631 diagnostic calls return under 5 ms (p50 0.23 ms), which cannot be real type checking, so the key stops the *checking* while VS Code's pull-diagnostics client keeps issuing *requests* on its own schedule. Part (a) of this is now **closed**: the slow tail was requests blocking behind project load, not checking — proved by the disabled `inlayHint` accumulating 13.3 s it cannot have spent working, and confirmed on a clean post-reload log where only 2 of 131 calls exceeded 500 ms, both inside the 5-second startup window. What remains open: `suggest.autoImports: false` is delivered yet `Built autoimport registry` still appears in the logs, and no latency argument has been made for it. Closes per key by dumping the `config:"…"` struct tags from the `tsgo` binary and matching them against observed behaviour, not against the settings schema.
8. **The tmux status poll fires at ~44s, not the configured 30s** (2026-08-05). Traced while fixing the concurrent-refresh drop described in [`tmux-ui.md`](./tmux-ui.md): two independent draw-path invocations decided to poll at `age=44` and `age=45` against `@tmux_status_poll_interval 30`. The poll is lazy — it only evaluates when tmux re-runs the `status-format[0]` `#()` job, so the real cadence is `status-interval` **plus** whatever the job scheduler adds under load, not the option value. It stopped being load-bearing now that a forced refresh waits for the lock instead of being dropped, but any future reasoning that treats 30s as the worst-case staleness bound is wrong by ~50%. Closes by timestamping consecutive `reason=poll` decisions for one session over a quiet hour and comparing against `status-interval`, or by moving the fallback poll off the draw path entirely.
9. **One option write repaints every attached client, so a single refresh forks ~3×N job processes** (2026-08-05). Same trace: each `tmux set-option -t <session> @tmux_status_line_*` made all 11 attached clients redraw their status, and each redraw ran all three `status-format` `#()` scripts — 33 short-lived bash processes per refresh, for a change that concerns exactly one session. With 11 sessions each polling on its own timer this is a standing background cost, and it is the most likely reason the poll cadence above degrades under load. Not fixed here: the change would be structural (collapse the three lines into one job, or stop having the draw path read options tmux itself just wrote). Closes by measuring `fork`s per refresh (`perf stat -e` or a wrapper counter) before and after collapsing the three `status-format` jobs into one.
10. **Reconnect cost is unmeasured, and it is the real argument against a short TTL** (2026-07-29). A freshly spawned session reached 1411 Mi within 6 minutes of being created against three open tabs (one of them a Grafana explore view) — the collectors appear to absorb the current pages' history on attach, not just events arriving afterwards. Against the old resident numbers (3.3 Gi over 37 h) that is a far steeper curve, so shortening the TTL trades accumulation for repeated re-absorption. Nothing here is wrong — the peak is reclaimed rather than kept — but if the TTL is ever tuned, measure how much a reconnect costs before assuming shorter is better.
11. **The VS Code Z-order LRU fix ships only to `install_source=local` installs** (2026-08-08). It was verified by hand-dropping a locally built `wezdeck-runtime.dll` into `%LOCALAPPDATA%\wezterm-runtime\bin\`, previous binary kept beside it as `wezdeck-runtime.dll.bak-preZorderLru`. Two loose ends, and they point in opposite directions. **This machine is fine**: `helper-install-state.json` says `source: local`, so `install-wezdeck-runtime.ps1` rebuilds from the working tree and a reinstall carries the fix — but the bytes currently running came from a manual `cp`, not from that script, so `bin/` is not in a state the installer produced and the `.bak-` file is litter until someone reinstalls. **`install_source=release` installs are not fine**: `native/wezdeck-runtime/windows/release-manifest.json` still pins the pre-fix build, so they keep the old behaviour — the reused window locks onto whichever one the runtime recorded first — with no visible signal that the two disagree. Closes by cutting a WezDeck Runtime release per [`wezdeck-runtime-release.md`](./wezdeck-runtime-release.md), updating the manifest, and deleting the `.bak-preZorderLru` file. Until then, `decision_path="max_windows_reuse_zorder_lru_window"` in this machine's `helper.log` says nothing about what a release install does.

    Same commit also added the title-based already-open check (`max_windows_focus_window_showing_folder`) after the Z-order change alone produced a worse failure: it displaced a window for a folder VS Code then de-duped elsewhere, and wrote a registry key pointing at a window that never received the folder — `Alt+v` on that folder afterwards opened an unrelated project, permanently, since every later request hit the same bad key. Two known-fragile spots in the new check, neither yet observed failing: a custom `window.title` template stops the match (degrades to displacing, not to anything worse), and two folders with the same leaf name under the same distro would match each other. Closes by either accepting the heuristic or giving the helper a real folder→window source; revisit if `decision_path="max_windows_focus_window_showing_folder"` ever focuses a visibly wrong project.
12. ~~**Repo hygiene debt queue — diagnostics split**~~ → **partially closed 2026-09-12.** `diagnostics.md` Guest OOM / Host Disk bodies moved to [`guest-oom.md`](./guest-oom.md) / [`host-disk.md`](./host-disk.md); hygiene L0/L1 gate is live. Remaining OVER-HARD allowlisted debt: `tab-visibility.md`, `attention.lua`, `openclaw/README.md`, etc. Closes fully by working that Top-N the same way. Not an adversarial-review item.
13. **What actually empties the overflow pane's in-memory session edge is inferred, not observed** (2026-08-19). The recycled-pane-id fix (see [`tab-visibility.md`](./tab-visibility.md), *Recycled pane ids*) is grounded in measured state: pane 6 (`…`, work) and pane 4 (`coco-forge`) both resolved to `wezterm_work_coco-forge_060820bd21` in `live-panes.json` while `tmux list-clients` had the placeholder on `wezterm_work_overflow`, and `pane-session/6.txt` was two weeks older than the pane. What is *not* observed is why the in-memory tier — seeded with the browse session by `spawn_overflow_tab` at 08-17 19:10 — was empty by the time the file was read; a config reload dropping the Lua state's `_G` is the plausible candidate, a spawn-time `set_pane_session` failure the other. It does not change the fix (the file tier is wrong for that pane either way), but it does decide whether the placeholder's post-reload badge amnesia is a real, frequent trade-off or a non-event. Closes by logging one line in `spawn_overflow_tab` after the seed and one in `window-config-reloaded` reporting `_G.__WEZTERM_PANE_TMUX_SESSION` size, then reading the ordering after the next sync-driven reload.
14. **Grok FocusGained full-clear flash — waiting on upstream gate narrow** (2026-08-20; macOS timing + WSL size A/B closed same day; **ops regression note 2026-09-04**). Primary cause and local fix: [`tmux-ui.md#grok-build-in-tmux`](./tmux-ui.md#grok-build-in-tmux). Stable **1.0.5** / alpha **1.0.7** still emit `\e[2J` on CSI FocusIn under any detected multiplexer; `/feedback` filed 2026-08-20 (GH Issues disabled). **Local mitigation verified** after `grok-with-focus-filter.sh --install` (`~/.grok/bin/grok` → wrapper, ELF at `grok.real`) with resume tree `python3 → grok.real` and no interactive flash. **Why macOS can look fine:** same heal fires; dingbo’s native WezTerm+tmux client redraw burst is typically **1–6 ms** (inside one 60 Hz / ~16.7 ms frame), so the cleared intermediate is not painted as its own frame — not an OS exemption. **WSL size A/B closed:** unfiltered `grok.real` in isolated WezTerm + `groknofilter`, Grok pane ~**31×15** in a ~**60×18** client, still whole-content flashes on `Alt+o` — shrinking is not an escape hatch on this hybrid stack (tmux/Grok in WSL, WezTerm on Windows); leading suspect remains **WSL interop fragmenting/delaying** the client burst. **Recurring local footgun (2026-09-04):** `grok update` left `~/.grok/bin/grok → downloads/grok-1.0.13-…` (bare ELF) while `~/.local/bin/grok` still pointed at the wrapper; login PATH hits `.grok/bin` first, so **direct shell `grok` flashed** even when some `agent-launcher` panes (now absolute-path wrapper) looked fine. Triage is `--check` → `--install` → exit/`--resume`, not a new WezTerm/focus-events theory. Close the upstream item when stock Grok stops clearing on FocusGained under plain tmux (`repro-grok-focus-flash.sh inject-real` → `no-clear`), then remove the wrapper. Until then keep `--install` after every `grok update`; cream `bg_base` patching is secondary only.
15. **WSL Fatal machine check (MCE) recurrence / host WHEA echo unverified** (2026-09-23). Guest dump proved `Kernel panic - not syncing: Fatal machine check` (CPU 14, bank `b200000080060001`) at 13:49:28; triage path recorded in [`development-environment-troubleshooting.md#fatal-machine-check-mce--reference-2026-09-23`](./development-environment-troubleshooting.md#fatal-machine-check-mce--reference-2026-09-23). What is *not* closed: whether Windows **WHEA-Logger** / Hyper-V-Worker logged a matching host event, and whether this was a one-off thermal/power glitch or a standing hardware path. Closes by pairing the next `kernel-panic-*.txt` MCE (or confirming none for a quiet month) with Event Viewer timestamps; escalate to memory diagnostic / XMP / undervolt review only on recurrence.
16. ~~**Cross-agent Auto / Full access profile parity was only implemented for Codex**~~ → **closed 2026-09-25**. `MANAGED_AGENT_PERMISSION_PROFILE` now maps Claude `full-access` to `--permission-mode bypassPermissions`, Grok `full-access` to `--always-approve`, and Codex to its native overlay. `auto` leaves each provider on its base permission configuration. Workspace/repo `permission_profile` overrides propagate through both Lua first-open and shell resume paths; launch logs record the resolved profile and resolution source.
17. ~~**Agent-attention background running substate**~~ → **closed 2026-09-29** (emit + lifecycle tests). `Stop` with outstanding shell bg keeps `status=running` + `running_kind=background` (Claude sidecar / Grok `backgroundTasks`; default type filter `shell`; long-lived servers bump `ts` via `bg_bump_alive_entries`). Probe remains for dry-run / Grok schema capture: `scripts/dev/attention-bg-probe.sh`. Codex still unsupported (no bg payload). Detail: [`agent-attention.md#background-running-substate`](./agent-attention.md#background-running-substate).
18. ~~**Disk-guard headroom-only classifier masked a dry host volume**~~ → **closed 2026-10-09.** Incidents 2026-07-25 (331 MB free) and 2026-10-09 (~dozen MB free → Kernel-Power 41) kept `level=ok` because `headroom = avail + gap - reserve` stayed high on a large gap. Fix: dual gate (headroom % **and** absolute host avail warn&lt;10G / crit≤5G), `badge_bytes`, `history.ndjson` ring. Detail: [`host-disk.md`](./host-disk.md). Remaining ops (not a code open question): `fstrim` + `wsl --manage … --compact` to reclaim the ~45G gap after the 10-09 expansion.
19. **`live-panes.json` often publishes `sessions:{}` with only pane `0` — orphan mux clobber** (2026-10-09). While attention hooks were writing `running`/`done` normally, `write_live_snapshot` repeatedly emitted a panes map containing solely the default-workspace `wsl.exe` pane and an empty session reverse map — even though `pane-session/{1,3,4,5,…}.txt` and live managed tabs existed. That empty map made every `done`/`waiting` look unreachable; the old session-wide `forget_by_tmux_session` then wiped sibling `running` within ~1s (mitigated the same day: empty-map skip + per-entry `forget_entry` + refuse-to-clobber-richer-snapshot when `sessions:{}` would overwrite a &lt;30s non-empty map). **Partial cause:** `wezterm cli list` / `list-clients` against the default domain showed a single idle client on workspace `default` (pane 0, idle &gt;1h) while the interactive work/config tabs were clearly alive elsewhere — a second mux (or a detached leftover GUI) was the sparse writer. What is still open: **how that second mux is spawned and kept alive** (manual second WezTerm? canary probe left behind? domain mismatch so CLI attaches to the wrong server). Closes by identifying the process that owns pane 0 vs the process that owns panes 1/5 (Task Manager / `wezterm cli` with explicit `--config-file` / unix domain), then either killing the orphan or pointing both at one mux. Until then the clobber guard + empty-map skip keep badges alive.
20. **Attention right-status can lag disk (`running` 1→3 after unrelated tick)** (2026-10-10; **partial close same day**). Observed on `dev-coco-platform` and re-confirmed on focused Grok: forensics showed `UserPromptSubmit→running` then focused `waiting` **focus_skip removed the running entry**, so ⟳ dropped for the pane the user was watching until the next prompt. **Fix landed:** focused `waiting` keeps a live `running` (`keep_running=1`); focused `done` still removes. Remaining open: (a) why hooks often pick **file** transport (`event_transport=file`) inside agent panes; (b) file-tick `pane_id=0` attribution; (c) `collect_buckets` waiting visibility when `entry_has_live_target` fails. Close with `attention-forensics.sh --around …` after the next odd 1→N jump.
21. **Windows PIN / “welcome” re-login while working — RDP auto-reconnect kicking the console session** (2026-10-19). Symptom: infrequent drop to the Windows Hello PIN screen; desktop / WezTerm / WSL work feel like a fresh boot. **Not** a host reboot (this host’s last Kernel-General boot was 2026-10-15 Windows Update; uptime ~112 h at incident). Mechanism: `Microsoft-Windows-Winlogon` Application **4008** (*failed to connect the user session*) with a burst of per-user service **7031**, after Terminal Services **session arbitration**. Reference timeline same day: **09:52** RDP `1149` from `<rdp-client-ip>` (operator had just connected from the work laptop after a meeting), then lid close; **17:11:27** same source IP, RdpCoreTS `GetSessionIdFromArcInfo` + `AuthenticateClientToSession` (auto-reconnect cookie; `1149` User/Domain empty), ~22 s then server tear-down, arbitration, **17:12:28** Winlogon 4008. Same 4008+7031 pattern earlier: 2026-10-09 (`<rdp-client-ip>`), 2026-09-01, 2026-08-17 — all private `192.168.*` sources, **no** public client IP in 90 d of `1149`. Working hypothesis: **laptop RDP left connected, lid-close sleep, later auto-reconnect steals/arbitrates the console**. Oppo 互联 is a confounder (PC `remoteControlSwitch=y`, paired Pad) but the afternoon `1149` source was **not** proven to be the Pad — see discovery notes in the 2026-10-19 write-up. Separate paths (do not merge): same-day WSL OOM (no PIN); later **2026-11** Pad remote lag vs long-uptime **console** stickiness — [`remote-input-stickiness.md`](./remote-input-stickiness.md). Mitigations: mstsc **disconnect** before lid close; disable client auto-reconnect; Oppo A/B only after RDP is ruled out. **Closes when** next `1149` source MAC is identified **and** a quiet month without 4008+7031 after disconnect/disable-auto-reconnect.

22. ~~**sync-runtime mid-flight attention wipe (`rev` 4386→2)**~~ → **closed 2026-10-27.** During canary sync, `wezterm.log` showed `state reloaded` dropping from `rev=4386 disk_running=3` to `rev=2 disk_running=1` within ~24s (again to `rev=3` near promote); counters looked “遗漏” until hooks re-emitted. Cause: DrvFS pressure made `attention_state_read` fall back to the empty default, then `$(attention_state_read)` (subshell) dropped in-memory flags so `attention_state_write` published a one-entry heal over the live multi-entry file. Fix: rich-sized unparseable disk refuse at write; empty-default flags via lock-adjacent flag file; longer read retries for rich files. Tests: `tests/hook-units/test_lifecycle.sh` cases 22b/22c. Detail: [`agent-attention.md`](./agent-attention.md) state writer guards.
23. **Claude Code reply-language drift after English tool / compact context — L0 + trial L1/L2** (2026-11-04; **trial guard 2026-11-16**). Symptom: mid-session or cold-start replies flip to English (sometimes Japanese) despite `agent-profiles` `[preferences-06]` / `AGENTS.md` 简体中文 hard rule and project memory. **L0:** `"language": "简体中文"` in `~/.claude/settings.json`. **Trial L1/L2:** `scripts/claude-hooks/reply-language-guard.py` — binds to settings `language` (not hard-coded Chinese), `Stop` hard-block once + `PostToolUse` soft nudge, append-only NDJSON at `~/.local/state/reply-language-guard/events.ndjson`; `REPLY_LANGUAGE_GUARD_MODE=collect` for log-only; `--report` summarizes. Seeded from Adonis’s chinese-reply-check shape. **Operator / next-session commit scope:** [`tmux-ui.md#reply-language-guard-trial`](./tmux-ui.md#reply-language-guard-trial) (repo files + docs; machine `settings.json` stays local). **Still open:** Japanese-kana drift when preferred is zh (counts logged, not yet enforced); `PreCompact` Chinese-summary hint; measured before/after on badge flicker from parallel Stop hooks. Closes when a quiet stretch shows no drift, or thresholds are retuned from the events file.
24. ~~**Live p50 of the `resolved` no-op hook is not yet shown to drop**~~ → **closed 2026-11-18.** After `b8b48aa` the live `hook resolved no-op` p50 / p90 / p99 went from 402 / 997 / 3770 ms (11-17 before the change) — and 258 / 328 / 575 on the best old day — to 122 / 245 / 397 ms on 11-18 (n=1206); fires over 3 s dropped from ~40 in one afternoon to 2. The 15:30–24:00 window on 11-17 read 203 ms p50 under heavier load; its one 22 s outlier coincided with a guest-wide stall (`attention-jump.sh` 2.6–5.4 s, 139-process renormalize), not hook logic. State-changing fires barely moved (~520 ms p50) — deliberately left alone. Method, table and what is left: [`performance.md` Attention hook hot path](./performance.md#attention-hook-hot-path-2026-11-17).
25. ~~**OPPO Pad remote stalls — which hop**~~ → **closed 2026-11-21: home router long uptime.** Stalls were stream backlog on the direct P2P path while office gateway / relay pings stayed flat (`blame=beyond-office`, PC freshly rebooted); router reboot took the next session from 78 % to 0 % stalled. Earlier (2026-11-10) incident with the same feel was host memory stickiness — different layer, see [`remote-input-stickiness.md#incident-history`](./remote-input-stickiness.md#incident-history). **Still open:** which router subsystem degrades (Wi‑Fi channel vs bufferbloat vs driver) and after how much uptime. Closes on the next `beyond-office` recurrence: switch channel first, reboot only if that fails, record router uptime.
26. ~~**Canary probe still evicts the live Windows helper during sync**~~ → **closed 2026-11-21.** Root cause: canary and live helpers shared the `Local\WezDeckRuntime` mutex, `\\.\pipe\wezdeck-runtime-v1`, HTTP `35791` and even `manager-config.json` / browser-agent / wsl-heal state, and `Stop-StaleProcesses` killed every `wezdeck-runtime.exe`; the post-promote re-ensure then trusted a <10 s old `state.env` of a dead pid, leaving IME `中?` / browser badges stale for 34 min. Fix: per-instance helper (pipe / port / mutex / config / state; canary has WSL heal + Chrome auto-start off — [`architecture.md#windows-host`](./architecture.md#windows-host)), instance-scoped kill, pid-liveness in `Test-HelperStateFresh`, forced ensure after promote and after a helper install. Verified by a real sync: live pid 12088 unchanged across the canary probe; canary helper ran standalone on `-v1-canary` / `35792` with `wsl heal disabled`. Expected noise: the canary's own `helper.log` may show `launcher timed out waiting for helper manager heartbeat` — the canary is healthy before its lazily-ensured helper finishes starting, and teardown kills it by design.
27. **Capabilities still in core after the plugin rollout** (2026-11-21). Helper request domains, the IME badge (fed by `ImeStateSampler` in the helper via `state.env`, not tied to key handling), the browser-slot badge (config shared with `Alt+b` actions / link-open / helper Chrome auto-start), hotkeys (manifest single source) and agent launch (`agent-launcher.sh` single site) are not plugins yet. Each row's reason and closing condition: [`plugin-architecture.md#not-pluginized-yet`](./plugin-architecture.md#not-pluginized-yet). Closes per row: IME after `producer` gains a `helper` kind; browser after plugin-contributed `commands` exist; hotkeys when `render-plugins.sh` merges plugin `commands` into the manifest render with a conflict check; agent launch when `agent` gains a `launch` contribution the launcher reads; helper domains only if a capability must ship without a helper release.
28. **Cross-repo collab: codex never ran live; fe1 flows not on the core** (2026-11-21). P0–P3 of [`collab.md`](collab.md) are live (wezdeck CLI + web, Runtime `wezdeck-runtime-v2026.11.21.1`, fe1 local service v7 + `/collab` page). Two items stay open. (a) The codex backend's stream parsing and `exec resume` flags are only covered by a synthetic fixture — the codex gateway returned 503 during the probe. Closes with one `ticket create … --run --backend codex` against a scratch target, then replacing `scripts/dev/host-agent-invoke/tests/fixtures/codex.stream.jsonl` with the recorded stream. (b) P4 closed 2026-11-21 with the fe1 owner's decisions: fe1 flows' check step **defaults to `ticket research`** (fe1 `0a59749`; `FLOWS_ENGINE=local` or a missing `ticket` falls back) after read-only parity on five real flags (24, 21, 17, 25, 27: identical verdict and proposal, evidence verified on both engines); check proposal `agent` ("交给 Agent 改") opens a collab parent and the flow follows it each tick; fe1 web can reply / close / rerun via local-service jobs (fe1 `4c4fb05`, events carry `via=fe1-web`). "交给 Agent 改" was then run for real through fe1's own `startCollab` / `followCollab` with real Claude workers on scratch repos: run 1 committed `__pycache__/*.pyc` (the scratch repo had no `.gitignore`) and the fresh-session verify rejected it as out of contract scope, so the parent went to waiting-on-human and the flow surfaced the reason — the intended safety loop; run 2 (with the snapshot respecting the repo's `.gitignore`) finished in 67 s, verify passed, the flow saw `done` with the integration branch. Decision recorded: generated files are the target repo's `.gitignore` responsibility; ticket excludes only its own `.ticket/`. Still to watch: the first hand-off on a real flag in a team repo. Original deferral reasoning: flows' check step carries fe1-only system prompts, per-repo `git -C` allowlists, screenshots, a JSON reformat pass and cross-repo evidence verification, and already has its own events UI, so a migration would duplicate or drop features for little observability gain. The higher-value variant is "a flag that needs code changes opens a collab parent" — a product decision for the fe1 owner. (The authenticated production render of fe1 `/collab` was verified 2026-11-21 in the logged-in Ego browser: metrics, 83 live tickets, ticket detail.)
29. **Remote access MVP: phone on cellular, Access, Vercel URL retired** (2026-11-21). [`remote-access.md`](remote-access.md) is live on `wezdeck.yuns.love` and measured only on the home LAN (Windows Chrome → WSL host: WebRTC LAN 1 ms, WebSocket relay 85 ms). Open: (a) a real phone on carrier data — closes with the badge reading and `rtc_state` rows from one session; if WebRTC rarely opens there, add Cloudflare TURN; (b) auth is two shared tokens — put Cloudflare Access on `/console` + `/relay/client` and pin DTLS fingerprints at pairing; (c) the former `wezdeck.vercel.app` URL returned 404 on 2026-11-28 (project deletion remains unverified; the Runtime allowlist already dropped `*.vercel.app`); (d) writes shipped 2026-11-22 as device-signed requests (send / key / reply); close / re-run / new ticket and a DO-side offline queue are still open.
30. **WSL mirrored mode re-syncs the `vgate0` Wintun adapter every ~2 s** (2026-11-21). On Windows the adapter ("Rust Wintun Tunnel", WireGuard driver, `172.30.193.135/32`) is stable; in WSL `ip monitor address` shows `eth1` deleted and re-added ~14 times per 30 s, with WSL's synthesized `169.254.73.249` gateway route (table 128). Chromium inside WSL then fails in-flight loads with `ERR_NETWORK_CHANGED`, which is why `web/tests/remote.cdp.test.ts` flakes in WSL (it reloads up to 3 times); the release test gate reruns files that failed only with it once (`scripts/dev/web-affected-tests.sh`), after two releases in a row were stopped by it on 2026-11-23. Closes by disconnecting that VPN and rerunning `timeout 30 ip monitor address | grep -c '^Deleted .*eth1'`: 0 → file a WSL issue with `collect-wsl-logs.ps1`; still churning → look elsewhere.
31. **Firefox for Android PWA: back on the first entry leaves a blank window** (2026-11-23). On Firefox 162 the installed WezDeck unloads its page on the first back press (no `popstate`, just `hidden` + `pagehide`) and keeps a blank gray window until a second back; the app's history is correct (boot `length:1 index:0`). Matches Mozilla bug 1967825, fixed in 140 and apparently back. Decision: use Chrome for the installed app ([`web-pwa.md`](web-pwa.md#supported-browser-2026-11-23)). Closes when a newer Firefox, installed as a PWA, leaves the app on a single back press from 现在 (no blank window); until then Chrome is the supported install.
32. **Claude Code drops reply text between thinking blocks from the transcript** (2026-11-23). A reply shaped thinking → text → thinking → tool_use is written to the session `.jsonl` as thinking, thinking, tool_use only: the TUI shows the text, the file never has it, so the web console (which only reads the transcript, `agent_claude.go`) can never show it — not a relay or web bug. Seen on Claude Code 2.1.330: one session had 87 of 364 replies with 2+ thinking blocks and no text, and none with 2+ thinking blocks *and* text; replies with one thinking block keep their text. Upstream and widely reported, still open as of 2026-11-24 (Claude Code 2.1.331): [#74260](https://github.com/anthropics/claude-code/issues/74260), [85443](https://claudeissues.com/issue/85443-bug-text-block-streamed-between-two-thinking-blocks-is-never-written-to-the-sess), [88274](https://claudeissues.com/issue/88274-assistant-text-block-dropped-ui-transcript-when-followed-by-an-interleaved-think) (suspected: the writer coalescing thinking blocks drops the text between them; reported not to reproduce with `claude -p`); our feedback draft is queued (`/feedback`). Nothing to recover from disk. Workarounds weighed and **deferred (low ROI, 2026-11-24)**: tools that mirror the terminal (Orca) or own the process through the SDK (Happy's remote mode) never read the transcript, so they do not lose it — but that means giving up the structured thread or running web console sessions differently from the TUI; a cheaper patch would mark suspected drops (`transcript-text-gaps.py` heuristic) and show the pane capture (`screen`, last 60 lines, so scrolled-off text is gone). Revisit only if upstream stays broken and the gaps hurt. Closes when, after a Claude Code upgrade, `scripts/dev/transcript-text-gaps.py` on a fresh session reports 0 suspected drops (or some replies with 2+ thinking blocks and text).
33. **A web console message once present at the terminal and in the transcript but not drawn in the web console** (2026-11-23). 「我核对后发现两处问题…」 (queued mid-turn, written as a `user` line at 14:02:44) was in the transcript and in the relay's parse (index 362), yet the web console's long-open page (build `b0c21a7`) did not show it; a fresh page on the new build drew it, and replaying the transcript at the real pace into the test stack drew it too. Suspected: that page's one-at-a-time reveal stalled behind the reply just before it (`chat-thread.tsx` cursor / `chat-stream.ts`), unprovable after the fact — the old build could not report what it drew. Since `f953c51` the diagnostics snapshot carries `renderedChat` (drawn indices + reveal cursor) and `chat.loadedUsers`. Closes on the next sighting: `wezdeck-wsl diag` while the message is missing — absent from `loadedUsers` → fetch/merge bug; in `loadedUsers` but not `renderedChat.users` → reveal bug, with the cursor value to fix it; if 30 days pass with no sighting, drop it.
34. **Diagnostics still accept the old `phone` field** (2026-11-24). The page id in `diag.submit` was renamed `phone` → `client` (with `phones` → `clients` in the reply, the log rows and `wezdeck-release.sh`; to-do source `phone` → `web`, migrated in `todo.py`). A page left open from an older build still answers a release's reload with `phone`, so `relay_diag.go` takes it and logs `event=diag_legacy_field field=phone want=client`. Closes when `grep -c diag_legacy_field ~/.local/state/wezterm-runtime/logs/relay.log` stays at 0 across a week of releases: then drop the `Phone` field and its branch in `diagSubmit` (and `TestDiagSubmitLegacyPhoneField`).
35. **~~`wezdeck-wsl diag` cannot reach the host's own web console~~ — closed 2026-11-25**: local-mode pages poll `diag.pending` and submit through the Runtime ([`remote-sessions.md`](remote-sessions.md) diagnostics). Was: The desktop browser on the host runs the console in local mode (reads and writes through the loopback Runtime, never the relay), so `diag` — which pushes `diag.request` to relay clients only — answers `clients 0` while the person is looking at it; two desktop reports that day ("the list renders nothing while loading", "a dark bubble behind the header") had to be rebuilt in a headless Chromium on the production site with local network checks off (`--disable-features=LocalNetworkAccessChecks,…`, real data through the Runtime). Close it by routing `diag.request` to local-mode pages too (the Runtime's `/events` socket already reaches them; answers back through `POST /api/v1/remote/diag.submit` to the bridge), then verify with a query step against the host browser.
36. ~~**Fan-out split proposals are only reviewable from chat / CLI**~~ → **closed 2026-11-25** (same day): `ticket api show` carries `proposals` (schema + `validate_api.py`), the ticket page renders them with 确认并开始 / 驳回 (`web/src/features/ticket-proposals.tsx`), and the tap rides on the `reply` write (`replyArgv`, `native/wezdeck-wsl/remote_writes.go`). Verified end to end on the test stack by `web/tests/ticket-proposals.cdp.test.ts` (keyboard reject, confirm → children + faked dispatch).
37. **Web CDP session navigation can stall after an approved-device row click** (2026-11-26). On `dev/observablity`, `sessions.cdp.test.ts` and `composer-desktop.cdp.test.ts` timed out waiting for the detail URL even though the click reached the link, the row offset was zero, and the `session` RPC completed. Disabling the new local event collector, sync trace and row prefetch did not change it. An isolated unmodified `HEAD` got past that click but failed later in the same session test at the switcher lookup; the test stack and worktree path differ, so causality is still open. Close by reproducing both revisions against the same fresh fixture and recording the router's pending/error state at the click.
