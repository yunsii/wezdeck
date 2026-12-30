# Agent Attention

Use this doc when you need anything about the agent-attention pipeline: shared state file, Claude / Codex hook install or upgrade, status transitions, rendering, focus-based auto-ack, or provider integration. Terminal attention shortcuts and the Alt+/ picker are retired; the Web console is the user-facing attention surface.

The active layering is hooks → shared JSON → Web/relay; older OSC, Lua render and focus-ack sections below are historical. Relay runs the reachability/Agy permission prune once per minute without WezTerm.

Use `scripts/dev/agent-hooks.sh check --provider all` to inspect the
user-level Claude/Codex/Grok wiring without changing it. Runtime sync runs this
check in advisory mode and prints a repair command for missing, partial, stale,
or invalid configuration. `scripts/dev/agent-hooks.sh install --provider
claude|codex|grok|all` is the explicit write path: it merges the repo template
idempotently, preserves existing hooks, and backs up an existing file before
replacement (Grok → `~/.grok/hooks/wezdeck-attention.json`).
`scripts/dev/agent-hooks.sh probe` runs the offline adapter smoke suite. Codex
inline TOML hooks are reported for manual merge rather than being rewritten by
the installer.

## Hook installation

The agent-attention feature expects agent CLI lifecycle hooks to call a provider adapter. Adapters under `scripts/runtime/agent-attention/adapters/` normalize provider payloads into the shared emitter at `scripts/runtime/agent-attention/emit.sh`, which is keyboard-first: when it runs it only decorates the pane, so installing it globally is safe and a no-op in non-WezTerm terminals. The legacy Claude path `scripts/claude-hooks/emit-agent-status.sh` remains as a compatibility wrapper around the Claude adapter.

### OSC 133 pilot (tmux 3.8+, not used for Grok badges)

tmux 3.8 fires `pane-command-started` / `pane-command-finished` / `pane-shell-prompt` when a pane emits OSC 133. `osc133-tmux-hook.sh` can map those into `emit.sh` for `agent-cli:grok*` when `@wezdeck_osc133_attention=1`.

**Do not rely on this for Grok.** Live Grok Build reports status via **OSC 7501** / native hooks, not OSC 133. Prefer [Grok (native hooks)](#grok-native-hooks--claude-compat) above. Keep the OSC 133 gate off unless diagnosing injection.

> **Upgrading from an earlier version of this doc** — the hook argument for `UserPromptSubmit` changed from `cleared` to `running`. If your existing `~/.claude/settings.json` still points at `... emit-agent-status.sh cleared`, swap it for `running`. Claude Code re-reads `settings.json` on every hook firing, so the change takes effect on the next event (send a fresh prompt to exercise `UserPromptSubmit`) — no Claude restart needed. Use the verification command at the bottom of this section to confirm the new command is firing.

> **Upgrading from a four-hook install** — a fifth hook, `SessionStart` with `matcher: "clear"`, was added to drop the discarded session's `running` entry when the user runs `/clear`. Without it, the ⟳ counter stays stuck for up to 30 minutes (or until the next `UserPromptSubmit` on the same tmux session triggers same-session eviction). Merge the `SessionStart` block from the template below; no Claude restart needed. To confirm it is wired, run `/clear` in a pane that currently shows a ⟳, and watch the badge drop within one WezTerm status tick.

> **Upgrading from a five-hook install** — a sixth hook, `PreToolUse → resolved`, was added to cover the **Monitor wake-up** path. After a prior turn's `Stop` writes `done`, an async event on a streaming Monitor subscription can wake the agent and its first tool call (auto-allowed, no `UserPromptSubmit`) needs to flip `done → running` so the counter reflects that Claude is mid-turn again. `PreToolUse` fires when the agent decides to call a tool, *before* any permission prompt or tool execution, so the wake-up flip lands sooner than waiting for `PostToolUse`. Merge the `PreToolUse` block from the template below; no Claude restart needed. To confirm, trigger an async Monitor event after a prior `Stop` (or run `scripts/dev/test-agent-attention.sh` and watch the `done → running` case pass) and watch the `done` entry flip back to `⟳` on the next tool call.
>
> **Correction (2026-04-27)** — earlier wording in this doc claimed `PreToolUse → resolved` would also flip `waiting → running` "the moment the approve keystroke lands". That was wrong. Per the [official Claude Code hook docs](https://code.claude.com/docs/en/hooks.md), `PreToolUse` fires **once, before** the permission prompt appears — there is *no* hook event when the user clicks Yes on a `permission_prompt`. The only signal that the user actually approved is `PostToolUse`, which fires only after the tool finishes executing. Consequence: for an approved Bash that runs for minutes, the badge stays on `⚠ waiting` (with the original "needs your permission" reason) for the entire execution window, until `PostToolUse → resolved` lands. See [*Limitation: no signal for permission approval*](#limitation-no-signal-for-permission-approval) below.

> **Removing retired status hooks** — `scripts/dev/agent-hooks.sh install` removes the old tmux status refresh command from `Stop` and `PostToolUse` while preserving other custom hooks. Web reads Git state directly.

### Claude install / update

Use `scripts/dev/agent-hooks.sh install --provider claude` to merge the repo template into `~/.claude/settings.json` (do not replace the file). The equivalent hook block is shown below for manual review; each hook event has one shell invocation:

```json
{
  "hooks": {
    "UserPromptSubmit": [
      {
        "hooks": [
          { "type": "command", "command": "/home/yuns/github/wezterm-config/scripts/claude-hooks/emit-agent-status.sh running" }
        ]
      }
    ],
    "Notification": [
      {
        "hooks": [
          { "type": "command", "command": "/home/yuns/github/wezterm-config/scripts/claude-hooks/emit-agent-status.sh waiting" }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          { "type": "command", "command": "/home/yuns/github/wezterm-config/scripts/claude-hooks/emit-agent-status.sh done" }
        ]
      }
    ],
    "PreToolUse": [
      {
        "hooks": [
          { "type": "command", "command": "/home/yuns/github/wezterm-config/scripts/claude-hooks/emit-agent-status.sh resolved" }
        ]
      }
    ],
    "PostToolUse": [
      {
        "hooks": [
          { "type": "command", "command": "/home/yuns/github/wezterm-config/scripts/claude-hooks/emit-agent-status.sh resolved" }
        ]
      }
    ],
    "SessionStart": [
      {
        "matcher": "clear",
        "hooks": [
          { "type": "command", "command": "/home/yuns/github/wezterm-config/scripts/claude-hooks/emit-agent-status.sh pane-evict" }
        ]
      }
    ]
  }
}
```

Substitute the absolute path for your clone if different. `jq` is optional — with it, the hook reads `.session_id` / `.sessionId` from the piped hook payload and extracts `.message` / `.stop_reason` / `.stopReason` / `.prompt` as the state entry's `reason`; without it, the hook still writes the entry but keys it to `pane:<WEZTERM_PANE>` and uses canned per-status labels. There is no Windows dependency; the hook publishes an `attention.tick` event through the [event bus](./event-bus.md) (OSC `we_attention_tick` when `/dev/tty` is a regular pane).

### What each hook does

- `UserPromptSubmit → running` lights the `⟳ N running` counter the moment a turn begins so the user can see at a glance which panes are mid-turn.
- `Notification → waiting` raises the `⚠ N waiting` counter **only** for an allowlisted user-action type: `permission_prompt`, `elicitation_dialog`, or Grok's `approval_required`. Everything else on the Notification path is ignored — including empty `notification_type`, Claude's `idle_prompt` / `auth_success`, and Grok's `turn_complete` / `task_complete` / `session_ready`. Stop owns turn-end (`done`); idle is not a turn-end signal (a Monitor subscription can stay mid-turn while idle). **Exception:** Claude `idle_prompt` upserts `done` with `done_kind=api_error` when the transcript's newest turn failed without Stop — either an `isApiErrorMessage` / synthetic `API Error:` assistant row (500 / verification_required / org can't receive replies / …), or a user prompt that only logged `api-request*` rows with no successful assistant (Kimi / gateway failures often print in the TUI and never write the assistant error row). A compaction's summary (`isCompactSummary` user row) is not a prompt: after an idle compaction it is followed by `api-request-route`, and counting it once re-finished an already-done session with a new `ts` (back in the 收件箱 as unread). Transcript lookup walks `$CLAUDE_CONFIG_DIR`, `~/.claude`, and `~/.config/claude-profiles/*/projects` so kimi-home sessions still match when the hook env omits `CLAUDE_CONFIG_DIR`. Without this the web console stays on Working…. Sticky: a second `waiting` on a session whose current status is already `waiting` is a no-op, so repeated prompts inside one turn do not oscillate the counter.
- `Stop → done` flips the entry to `done` when the turn ends **and no harness shell background tasks remain**, so the `✓ N done` counter surfaces work that finished while you were elsewhere. If Claude sidecar / Grok `backgroundTasks` still lists allowed types (default `shell`), Stop keeps `status=running` with `running_kind=background` instead — see [*Background running substate*](#background-running-substate).
- `PreToolUse → resolved` covers the **Monitor wake-up** path: after a prior turn's `Stop` wrote `done`, an async event delivered to a streaming Monitor subscription can wake the agent, and its first tool call needs to flip `done → running` so the counter reflects that Claude is mid-turn again. `PreToolUse` fires once when the agent decides to call a tool — *before* any permission prompt and *before* tool execution — so this is the earliest signal we have for "agent woke up". For the auto-allowed common case where the entry is already `running`, the hook short-circuits via the fast path (`running` is a no-op) and emits a single `hook resolved no-op` log line for the diagnostics trail. **Note**: `PreToolUse` does *not* signal "user approved a permission prompt" — see *Limitation: no signal for permission approval* below.
- `PostToolUse → resolved` is the only signal that flips `waiting → running` after the user has approved a permission prompt. The hook fires when the tool **completes**, not when it starts, so the badge stays on `⚠ waiting` for the entire tool-execution window — milliseconds for fast tools, minutes for long Bash. It also serves as a belt-and-suspenders for the Monitor wake-up `done → running` flip (PreToolUse usually beats it; the redundancy is free because the second firing short-circuits on `running`).
- `SessionStart (matcher: "clear") → pane-evict` drops every entry on the current `(tmux_socket, tmux_session, tmux_pane)` when the user runs `/clear`. Without this hook, the discarded session's `running` entry has no mechanism of its own to leave state.json — `/clear` does not fire `Stop` and the session_id resets, so the stale `⟳` sits until the 30-minute TTL or until the next `UserPromptSubmit` on the same pane triggers same-pane eviction. Eviction keys on `tmux_pane` (the firing pane), not the broader `tmux_session`, because split-pane setups can host more than one Claude in the same tmux session — keying on session alone caused `/clear` in pane B to silently archive pane A's still-live entry. tmux pane ids (`%N`) are server-internal monotonic identifiers that survive split-window / swap-pane / break-pane (only true pane destruction recycles them), so they are stable enough to be the key. The matcher is scoped to `clear` so `startup` / `resume` SessionStart variants do not touch session state; `PreCompact → compacting` and `SessionStart (matcher: "compact") → compacted` mark a context compaction (`running_kind=compacting`; Claude's idle auto compaction of a `done` session — PreCompact `trigger: auto` — writes nothing, so a finished session never shows 进行中; a manual `/compact` after the turn shows as compacting and goes back to that same done, its `ts` and `reason` restored from `compact_done`, so the 收件箱 — whose done event time is that `ts` — does not bring it back unread, and no second 已完成 push goes out), and every running / waiting entry carries `turn_started` — the web console's progress line, see [`remote-sessions.md#turn-progress`](./remote-sessions.md#turn-progress) (logic in `scripts/runtime/agent-attention/turn-lib.sh`).

Without `UserPromptSubmit → running` the `⟳ running` counter will never light up. Without `PreToolUse → resolved` the Monitor wake-up `done → running` flip waits for the slower `PostToolUse` (which fires only after the tool finishes). Without `PostToolUse → resolved` an approved `waiting` will *never* clear via the resolved path — only `Stop`, `Alt+/`, TTL, or same-session eviction would eventually drop it; the user would see a permanent `⚠` for the rest of the turn. Without `SessionStart → pane-evict`, `/clear` mid-turn will leave a stuck `⟳` for minutes.

### After editing settings.json

Claude Code re-reads `settings.json` on each hook firing, so an edit takes effect immediately — no Claude restart is required. Exercise the new hook by sending a prompt in each Claude pane, then verify from a WSL shell:

```bash
tail -200 ~/.local/state/wezterm-runtime/logs/runtime.log \
  | grep -a 'status="running"' \
  | sed -n 's/.*session_id="\([^"]*\)".*/\1/p' \
  | sort -u
```

You should see one UUID per active pane. If the list only shows `pane:<N>` entries (the script's fallback key when no Claude payload is piped in) or is empty, the `running` hook is not wired — double-check `~/.claude/settings.json` points at `... emit-agent-status.sh running` (not `cleared`) and that the hook script is executable.

#### Latency probe — investigating "status counter lags the visible prompt"

**Use this procedure whenever the status bar counter (`⚠ N waiting`, `✓ N done`, `⟳ N running`) is observably behind the visible UI by more than a frame.** It is the canonical diagnostic for "I see the permission prompt but the counter doesn't update for N seconds" and similar flavors.

Every hook invocation now writes:

- `entry_ts_ms` — captured at the very first line of the script, before any `case`/jq/tmux work. Closest available proxy for "hook handler entered".
- `elapsed_ms` — `entry → emit` in-script latency (jq + flock + git + DCS write). Healthy < 200 ms.
- `notification_type` — passed through from the hook payload so you can tell which `Notification` flavor fired (`permission_prompt`, `idle_prompt`, `auth_success`, …).

Two previously-silent paths now log so the hook-fire trail is complete:

- `notification ignored` — the `Notification → waiting` hook fired but the type was not on the waiting whitelist (empty type, `idle_prompt`, `auth_success`, `turn_complete`, …), so state was untouched. Use this to confirm the hook fired without a false ⚠, and to distinguish real permission prompts from Grok turn-complete toasts.
- `hook resolved no-op` — `PreToolUse` / `PostToolUse → resolved` fired on an entry that was already `running` (the common auto-allowed-tool fast path) or could not transition (e.g. the entry was missing and metadata was insufficient to upsert), so no OSC tick was emitted by design. PreToolUse fires before every tool call and almost always lands on a `running` entry, so this line is the dominant source of `attention` log volume — that is expected.

The Lua side's `tick received` log gains:

- `latency_ms` — gap between the shell-side OSC emit (`tick_ms`) and WezTerm dispatching `user-var-changed`. Subject to WSL/Windows clock skew, so treat sub-100 ms (including small negatives) as noise; signal is seconds-scale spikes.

A diagnostic-only `tick echo received` line also lands per OSC emit. The hook drops a sidecar `attention.tick.echo` via the file transport whenever the primary `attention.tick` picked OSC (see [event-bus.md](./event-bus.md) for the registration). Both lines carry the same `value=$tick_ms`, so pairing them disambiguates a missing OSC arrival: hook log present + `tick echo received` present + `tick received` absent ⇒ OSC was lost on the way (hook tty write → tmux DCS pass-through → wezterm user-var dispatch), not the hook itself. The handler logs only — it does **not** call `reload_state` — so an OSC drop still produces the user-visible "stale right-status / Alt+/ picker" symptom while you investigate.

##### One-shot waterfall

`scripts/dev/attention-latency-probe.sh` joins the WSL `runtime.log` and the Windows `wezterm.log` on `tick_ms` and prints a per-event waterfall with anomaly flags:

```bash
scripts/dev/attention-latency-probe.sh                  # last 20 events
scripts/dev/attention-latency-probe.sh --status waiting # waiting only
scripts/dev/attention-latency-probe.sh --pane %2        # one tmux pane
```

Anomaly markers:

- `⚠INSCRIPT>Nms` — in-script work was slow (> 200 ms; jq / flock / git contention).
- `⚠TICK>Nms` — OSC delivery (hook → wezterm) was slow (> 500 ms).
- `✗NO_TICK` — wezterm never logged a `tick received` for this emit's `tick_ms`. Fast path lost (DCS passthrough drop, wezterm event-loop stalled, tmux backpressure). Renderer falls back to the 250 ms periodic `update-status` tick — still works, just not within a frame.

##### Standing repro for the parallel-waiting issue

1. Open two tmux panes both running Claude in this repo.
2. In pane A, ask Claude to run a Bash command that needs permission.
3. While the prompt is up, in pane B, do the same.
4. Note wallclock when each visual prompt appears.
5. Note wallclock when the `⚠ N waiting` counter ticks `0 → 1 → 2`.
6. Run `scripts/dev/attention-latency-probe.sh --status waiting --last 10`.

Decision tree:

- **`entry_ts` lags noted UI wallclock by seconds** → upstream of us; Claude Code fired the `Notification` hook late. Nothing to fix in this repo. Confirm by checking whether the row was tagged `notification ignored` (Claude fired with `idle_prompt` first, only later with `permission_prompt`).
- **`entry_ts` matches the UI but `cross` (`latency_ms`) is seconds** → OSC pipeline. Look for tmux DCS drops, wezterm event-loop stalls, or `✗NO_TICK` rows that fell back to the periodic tick.
- **Both are tight but the counter still doesn't update** → renderer side. Check `render_status` log lines on the wezterm side — `attention.collect()` may be returning an unexpected list (TTL prune timing, focused-pane filter, sticky-waiting interaction, unreachable/paneless-orphan filter — see *Stale-entry recovery*).
- **Counter and `Alt+/` overlay disagree** (badge counts more than the picker lists, and `Alt+k` finds nothing) → the two surfaces are computing reachability differently. Both must agree by construction: badge counts come from `collect_buckets`→`entry_has_live_target`, picker rows/counts from `compute_picker_data`→`entry_reachable`. The classic cause is paneless-orphan entries (empty `tmux_session` + empty `wezterm_pane_id`) counted by one path but not the other — see *Stale-entry recovery*.

### Codex install / update

Codex now exposes lifecycle hooks in `~/.codex/hooks.json` or inline `[hooks]` tables in `~/.codex/config.toml` / project `.codex/config.toml`. WezDeck launches Codex with `--no-daemon` so lifecycle hooks inherit the terminal client's tmux pane instead of the first client that started the shared server. When starting Codex manually, pass `--no-daemon` to make the conversation writable from Web. The relevant events map cleanly onto the existing attention state machine: `UserPromptSubmit → running`, `PermissionRequest → waiting`, `Stop → done`, `PreToolUse` / `PostToolUse → resolved`, and `SessionStart` with matcher `clear → pane-evict`.

Use `scripts/dev/agent-hooks.sh install --provider codex` to merge the template into user-level `~/.codex/hooks.json`. The checked-in template uses a repo placeholder that the installer resolves to the current checkout. Prefer the user-level file for this machine: project-local `.codex/hooks.json` only applies after that project layer is trusted, while the attention counter is a terminal-wide operator surface.

```json
{
  "hooks": {
    "UserPromptSubmit": [
      {
        "hooks": [
          { "type": "command", "command": "/home/yuns/github/wezterm-config/scripts/runtime/agent-attention/adapters/codex.sh running" }
        ]
      }
    ],
    "PermissionRequest": [
      {
        "hooks": [
          { "type": "command", "command": "/home/yuns/github/wezterm-config/scripts/runtime/agent-attention/adapters/codex.sh waiting" }
        ]
      }
    ],
    "Stop": [
      {
        "hooks": [
          { "type": "command", "command": "/home/yuns/github/wezterm-config/scripts/runtime/agent-attention/adapters/codex.sh done" }
        ]
      }
    ],
    "PreToolUse": [
      {
        "hooks": [
          { "type": "command", "command": "/home/yuns/github/wezterm-config/scripts/runtime/agent-attention/adapters/codex.sh resolved" }
        ]
      }
    ],
    "PostToolUse": [
      {
        "hooks": [
          { "type": "command", "command": "/home/yuns/github/wezterm-config/scripts/runtime/agent-attention/adapters/codex.sh resolved" }
        ]
      }
    ],
    "SessionStart": [
      {
        "matcher": "clear",
        "hooks": [
          { "type": "command", "command": "/home/yuns/github/wezterm-config/scripts/runtime/agent-attention/adapters/codex.sh pane-evict" }
        ]
      }
    ]
  }
}
```

After editing Codex hook config, start a new Codex thread or restart the current Codex pane, then run `/hooks` in Codex and trust the new command hooks. Codex loads project-local hooks only when the project `.codex/` layer is trusted; user-level hooks remain independent of project trust.

Codex adapter identity resolution currently accepts `.thread_id`, `.threadId`, `.session_id`, and `.sessionId`, falling back to `pane:<WEZTERM_PANE>` when the hook payload lacks a stable id. The fallback is acceptable for the hybrid-wsl one-agent-per-pane layout, but mixing multiple agent CLIs in one WezTerm pane is not supported.

When `~/.codex/config.toml` or the active project `.codex/config.toml` sets `approvals_reviewer = "auto_review"`, the Codex adapter treats `PermissionRequest` as reviewer-owned and maps it to `resolved` instead of `waiting`. Auto-review means there is no human prompt for `Alt+j` to handle; `PostToolUse` / `Stop` still publish the real follow-up state. Set `WEZTERM_ATTENTION_CODEX_AUTO_REVIEW_WAITING=off` to force the older behavior for diagnosis.

Unlike the Claude path, Codex `PermissionRequest` does not currently spawn `attention-prompt-watcher.sh`; in manual approval mode it stays `waiting` until `PostToolUse` / `Stop` unless a future Codex-specific prompt anchor is verified.

### Grok (native hooks + Claude-compat)

**Preferred install** (native Grok hook file):

```bash
bash scripts/dev/agent-hooks.sh install --provider grok
bash scripts/dev/agent-hooks.sh check --provider grok
```

This writes `~/.grok/hooks/wezdeck-attention.json` from
`scripts/runtime/agent-attention/install/grok-hooks.json`, calling
`scripts/runtime/agent-attention/adapters/grok.sh` for
`UserPromptSubmit → running`, `Notification → waiting` (whitelist in
`emit.sh`), `Stop → done`, `Pre/PostToolUse → resolved`, and
`SessionStart` **`new`** / **`load`** → `pane-evict` (`/new`·`/clear` vs
`/resume`·`--resume`·`--continue`; Claude's `clear`/`resume` never match
on Grok — web follow-through in [`remote-sessions.md`](./remote-sessions.md)).

Grok still discovers Claude/Cursor settings by default. When it loads the
Claude install block, `adapters/claude.sh` may also run and set
`provider=grok` for camelCase payloads. The native file is the durable
source of truth for WezDeck attention; keep Claude-compat as a fallback
or set `[compat.claude] hooks = false` in `~/.grok/config.toml` if you
want only the native path.

That compatibility path caused a false `⚠ waiting` after successful turns:

1. Grok fires `Stop` → adapter writes `done` (correct).
2. Grok later fires `Notification` for terminal toast events such as `turn_complete` (message often `"Turn complete"`). Claude's hook command is still `… waiting`.
3. Grok payloads frequently use **camelCase** (`sessionId`, `hookEventName`, `notificationType`) and may omit Claude's `notification_type`. The old emitter only ignored `idle_prompt` / `auth_success` when `notification_type` was non-empty — **empty type fell through** and upserted `waiting`, overwriting the prior `done`.

Mitigations in this repo (no Grok config change required):

| Layer | Behavior |
|---|---|
| `adapters/claude.sh` | Reads snake_case **and** camelCase id/event/type fields; sets `provider=grok` when the payload is camelCase-only or `GROK_*` env is present (log separation). |
| `emit.sh` waiting gate | **Whitelist** on the Notification path: only `permission_prompt` / `elicitation_dialog` / `approval_required` raise ⚠. Empty type, `turn_complete`, `idle_prompt`, etc. log `notification ignored` and leave state alone. Non-Notification waiting (Codex `PermissionRequest`, `test-agent-attention.sh waiting`) still works. Completion-like reasons (`Turn complete`) are also rejected when they arrive without an allowlisted type (legacy unparsed path). |
| `emit.sh` Grok always-approve | When `provider=grok` and `~/.grok/config.toml` has `permission_mode = "always-approve"` (or `WEZTERM_ATTENTION_GROK_ALWAYS_APPROVE=1`), **ignore** `permission_prompt` only — Grok still fires that Notification per tool, then `PostToolUse → resolved` within ~300–900 ms, which flashed right-status `▲ N waiting`. Real human waits stay: `elicitation_dialog` (Ask) and `approval_required`. Override with `WEZTERM_ATTENTION_GROK_ALWAYS_APPROVE=0` to force the older waiting behavior for diagnosis. Log: `notification ignored` + `gate=grok_always_approve_permission`. |

Optional: install a dedicated `~/.grok/hooks/*.json` that maps only `approval_required` to waiting, or set `[compat.claude] hooks = false` in `~/.grok/config.toml` if you do not want Grok to share Claude hooks at all. The whitelist above keeps the shared Claude install safe either way.

#### Grok elicitation vs PostToolUse

`elicitation_dialog` (Grok Ask / `ask_user_question`) correctly raises `⚠ waiting`, but Grok then fires `PostToolUse → resolved` about **150–250 ms later while the Ask dialog is still on screen** (measured: 17 of 23 elicitation upserts were cleared this way). Treating that like Claude's permission `PostToolUse` ("user answered, tool finished") made `Alt+/` / `Alt+j` / the right-status `▲ waiting` counter go empty even though the pane still showed `Waiting on answers for …`.

Mitigation (no Grok config change):

| Layer | Behavior |
|---|---|
| `attention.json` entry | Waiting upserts store `waiting_kind` (`permission_prompt` / `elicitation_dialog` / `approval_required`). |
| `attention_state_transition_to_running` | Refuses to flip `waiting_kind=elicitation_dialog` unless `force=1`. Permission / legacy (no kind) still clear via PostToolUse. |
| `emit.sh` resolved | Logs `resolved skipped elicitation waiting` and exits without OSC when that kind is live. A Claude subagent's Pre/PostToolUse (payload has `agent_id`, same `session_id` as the parent) never clears any waiting either — logs `resolved skipped subagent hook`; a background code-review subagent's Bash flipped the parent's AskUserQuestion wait to running and the Web question card vanished (2026-12-23). The watcher still clears a subagent's own approved prompt. |
| `attention-prompt-watcher.sh` | Also spawned for `elicitation_dialog` / `approval_required` (not only Claude `permission_prompt`); Grok Ask anchors (`Waiting on answers for`, `Enter:submit`, `Tab:next answer`, `Shift+x:dismiss`) and plan-review chrome (`Waiting for approval`) join the Claude footers; flips with `force=1` once the dialog leaves the pane. Grok Ctrl+C writes `turn_completed` / `stop_reason=cancelled` but often skips `Stop` — when that is the newest updates signal, the watcher upserts `done` instead of `running` so the web console does not stick on Working…. Claude Esc / Ctrl+C on a prompt is the same shape: only a `[Request interrupted by user…]` transcript row, no `Stop`; when that row is the newest main-chain message the watcher also upserts `done` (`lib/claude-interrupt.sh`). |

Clearance paths for elicitation waiting: watcher (dialog gone → running, or Grok mid-turn cancel / Claude user interrupt → done), `Stop → done`, next `UserPromptSubmit → running`, `Alt+/` Ctrl+X clear (or clear-all), TTL. Not PostToolUse.

Regression coverage: `tests/hook-units/test_agent_attention_adapters.sh` (Grok camelCase session id, turn_complete must not overwrite `done`, `approval_required` still waits, elicitation sticky against resolved, always-approve ignores `permission_prompt` while keeping elicitation, env override) and `tests/hook-units/test_lifecycle.sh` case 6c.

## End-to-end walkthrough

One full turn — prompt submitted, permission asked + approved, tool runs, turn ends, user re-focuses the pane — exercises every hook, both writes to `attention.json`, the OSC 1337 nudge channel, and the focus-based auto-ack. The diagram below walks one such turn step by step. State diagram (every transition the state machine accepts, regardless of order) lives further down under [*Hook → status map*](#hook--status-map).

```mermaid
sequenceDiagram
  autonumber
  participant U as User
  participant C as Claude (agent CLI)
  participant H as emit-agent-status.sh
  participant J as attention.json
  participant W as wezterm.exe (Lua tick)
  participant B as Tab badge / right-status

  U->>C: types prompt + Enter
  C->>H: UserPromptSubmit  (running)
  H->>J: write entry status=running
  H-->>W: OSC 1337 attention_tick
  W->>J: re-read state (frame-aligned)
  W->>B: render ⟳ N running

  Note over C: agent decides to call a tool
  C->>H: PreToolUse  (resolved)
  Note over H,J: status=running already → no-op fast path<br/>(no OSC, no state change)

  Note over C: tool needs permission
  C->>H: Notification  (waiting)
  H->>J: upsert status=waiting
  H-->>W: OSC tick
  W->>B: render ⚠ N waiting + tab badge

  U->>C: approves prompt
  Note over C,H: ⚠ NO HOOK FIRES on approval —<br/>see "Limitation: no signal for permission approval"
  Note over W,B: ⚠ stays on screen for the<br/>entire tool-execution window

  Note over C: tool runs to completion
  C->>H: PostToolUse  (resolved)
  H->>J: waiting → running in place
  H-->>W: OSC tick
  W->>B: ⚠ drains into ⟳

  Note over C: turn ends
  C->>H: Stop  (done)
  H->>J: status=done
  H-->>W: OSC tick
  W->>B: render ✓ N done

  U->>W: focuses pane
  W->>W: next update-status tick<br/>maybe_ack_focused matches
  W->>J: spawn attention-jump.sh --forget --only-if-ts
  W->>B: optimistically hide ✓ in cache (same tick)
  J-->>W: ~50 ms later: subprocess landed, disk read confirms removal
```

Edge legend: solid arrows = synchronous bash/Lua calls or in-process state mutations; dashed arrows = OSC 1337 nudges across the WSL ⇄ Windows boundary; the `J-->>W` final hop is the dedup-map invalidation after the async `--forget` write completes.

Two non-obvious properties this picture makes visible:

- **There is a gap with no hook coverage between user approval and tool completion.** Claude Code does not expose a hook for "user clicked Yes on permission_prompt". `PreToolUse` already fired earlier (before the prompt), and `PostToolUse` fires only when the tool finishes. For a long-running approved Bash, this gap can be minutes long, during which the badge correctly says `⚠ waiting` (the agent *is* blocked, just on tool-completion rather than user input). See [*Limitation: no signal for permission approval*](#limitation-no-signal-for-permission-approval) for the full rationale.
- **Focus-based auto-ack does the optimistic hide before the disk write lands.** The user perceives the `✓` counter dropping in the same tick as their focus change, even though the actual subprocess takes ~50 ms. The `--only-if-ts` guard keeps a fresh entry that landed during that window from being wiped — the guard is what makes the optimism safe.

## State file

State lives in a shared JSON file at `$runtime_state_dir/state/agent-attention/attention.json` (Windows runtime tree via `/mnt/c/…` on hybrid-wsl — **not** the empty leftover under `~/.local/state/…/attention.json`). The writer flock lives on WSL ext4 (`~/.local/state/wezterm-runtime/state/agent-attention/attention.json.lock`) so bash hooks and relay subprocesses serialize even when the JSON itself stays on DrvFS for the Lua tick. A relay-supplied DrvFS lock override resolves to this same WSL lock. Top-level fields:

- `rev` — monotonic integer bumped on every successful write. Lua `state reloaded` / `tick received` log the same `rev` so UI can be aligned with the journal. A write whose bumped rev would not advance past a still-parseable on-disk document is **refused** (`state write refused; refuse to clobber newer on-disk rev`) — that is the guard against a false self-heal that once published `rev=1` over a live multi-entry file and wiped `running:background` siblings (2026-10-16). **Rich-sized unparseable disk** (≥`ATTENTION_STATE_RICH_MIN_BYTES`, default 200) is also refused at write time (`refuse to clobber rich-sized unparseable disk`), and an empty-default read (flag file, because `$(attention_state_read)` runs in a subshell) cannot publish over a parseable multi-entry file — sync-runtime DrvFS pressure otherwise produced `rev 4386→2` mid-sync (2026-10-27) with counters looking “遗漏” until hooks re-emitted. Tiny corrupt files still self-heal; `attention_state_read` retries longer for rich files before falling back to the empty default.
- `entries` — the active set, keyed by the provider session/thread id when available and by `pane:<WEZTERM_PANE>` otherwise. Each entry stores `wezterm_pane_id`, tmux `socket`/`session`/`window`/`pane`, optional `tmux_window_name` (worktree leaf from `#{window_name}`), a `status` of `running`, `waiting`, or `done`, a free-text `reason` (may be overwritten by Stop / waiting copy), sticky `last_user_prompt` (UserPromptSubmit first line — never cleared by Stop), optional `agent_name` (Claude `~/.claude/sessions/<pid>.json` `name` when resolvable; otherwise the normalized provider name such as `codex` or `claude`), optional `waiting_kind` while status is `waiting` (`permission_prompt` / `elicitation_dialog` / `approval_required`), the `git_branch` captured at hook-fire time (resolved from provider project dir env → tmux `pane_current_path` → `$PWD`), and an epoch-ms `ts`. Writes are serialized by flock and land via atomic tmp-rename; active entries **persist** (no 30-minute TTL reset) until an explicit transition, ack/clear, eviction, or dead-pane reachability sweep.
- `recent` — a tombstone array of entries that left `entries` via any exit path. Same sticky display fields as an entry (`last_user_prompt`, `agent_name`, `tmux_window_name`, `git_branch`) plus `last_status` (the status the entry held when archived), `last_reason`, `live_ts` (the entry's `ts` at archive time), and `archived_ts`. Disk dedup key is `(tmux_socket, tmux_session, tmux_pane)` — one tombstone per pane, so repeated `/clear`s or restarts in the same pane collapse into a single newest entry. Cap is 50 entries; TTL is 7 days. The Alt+/ picker further dedups **display** by `(tmux_socket, tmux_pane)` (one `○ RCNT` row per pane), sorts by activity (`live_ts` / `archived_ts`), and shows at most 20. See *Recent archive* below.

### Observability (transition journal)

Side-channel audit so status flips can be reconstructed without hand-joining two logs:

| Artifact | Path | Role |
|---|---|---|
| Journal | `~/.local/state/wezterm-runtime/logs/attention-transitions.jsonl` (WSL ext4) | One NDJSON row per successful write: `rev`, `op`, `prev_status`→`status`, `counts`, `roster`, `digest`, optional `op_detail` (`bg_defer` / `bg_bump_demote` / `bg_bump_recover` / `bg_bump_hold_shell` / `bg_bump_mixed` / `focus_skip` / …). Cross-session bg bump rows also carry `trigger_session_id` (which emit provoked the scan), `touched_session_ids`, and `bg_bump_actions` (`demote:<sid>` / `recover:<sid>` / `hold_shell:<sid>`). Pure keep / TTL ts refresh sets `AUDIT_SKIP` and does **not** append a journal row (state still updates). **No** `last_user_prompt`. |
| Sparse snapshots | `~/.local/state/wezterm-runtime/state/agent-attention/snapshots/<rev>-<digest>.json` | Desensitized full copy when `digest` changes (`WEZTERM_ATTENTION_SNAPSHOT=0` off, `=always` every write). Keep last 64. |
| UI align | `wezterm.log` `message="state reloaded"` / `tick received` | Carries `rev`, `digest`, `disk_running` / `disk_waiting` / `disk_done`. |

Operator entry: `scripts/dev/attention-forensics.sh --around HH:MM [--session <id>]`. Offline unit: `scripts/dev/test-attention-audit.sh`. Timeline prefers the journal when present (`workflow-timeline.sh --include-transitions`). Stuck-counter recipe and behavior open-questions: [`diagnostics.md`](./diagnostics.md).

## Transitions

- *Fail-open layers (not the same as product gates).* Agent CLIs (Claude / Grok) **ignore non-zero hook exits** (`user_prompt_submit hook … failed, ignored`) so a broken emitter never blocks a turn — that is the outer safety net. Inside `emit.sh`, `set -u` still applies: every optional sticky field (`prompt_summary`, …) must be initialized, and state/OSC steps soft-fail with `|| true`, otherwise a nounset abort skips the badge write for that event even though the agent continues. Non-zero exits leave `level="error" message="hook aborted"` in `runtime.log` (EXIT trap) so operators need not paste the CLI toast — see [`diagnostics.md`](./diagnostics.md) Hook / wrapper self-check. Product gates (waiting whitelist, tmux race, `AGENT_ATTENTION_SKIP`, no jumpable pane) are intentional `exit 0` skips, not crashes. Regression: `b411eab` referenced `prompt_summary` before assignment → UserPromptSubmit aborted under `set -u`.
- `scripts/runtime/agent-attention/emit.sh` is the sole state writer. Provider adapters map lifecycle events to statuses: `UserPromptSubmit` → `running` (a turn has begun), `Stop` → `done`, `PreToolUse` and `PostToolUse` → `resolved` (both go through the same conditional transition: `waiting` and `done` flip to `running` in place, a missing entry is upserted as `running`, and `running` is a no-op — see *Resolved transitions to running* below), `SessionStart` with matcher `clear` → `pane-evict` (see *SessionStart pane eviction* below). Claude/Grok `Notification` uses a **waiting whitelist** on `notification_type` — only `permission_prompt` / `elicitation_dialog` / `approval_required` → `waiting`; empty type, `idle_prompt`, `auth_success`, `turn_complete`, and other completion/idle flavors exit without touching state (see *Grok (Claude-compat hooks)* above). Codex `PermissionRequest` maps to `waiting` in manual approval mode, but maps to `resolved` when `approvals_reviewer = "auto_review"` is active because the reviewer agent owns that approval path. This gives three orthogonal meanings: `running` = "agent is mid-turn", `waiting` = "agent is blocked on human input", `done` = "turn finished, awaiting next prompt". The test-only `cleared` action is an explicit remove used by `scripts/dev/test-agent-attention.sh`; it is never wired to a provider hook.
- *Why both `PreToolUse` and `PostToolUse` fire `resolved`.* The two hooks fire at different points in the tool-call lifecycle and cover *different* transitions, not the same transition twice:
  - **`PreToolUse`** fires once when the agent decides to call a tool — *before* any permission prompt and *before* the tool starts executing. Per the [official Claude Code hook docs](https://code.claude.com/docs/en/hooks.md), there is no second firing on user approval. Its only useful transition is `done → running` for the **Monitor wake-up** case (a streamed event landed after a prior `Stop`, the agent woke and called a tool — first signal we have for "back to mid-turn"). For the common path where the entry is already `running`, the hook short-circuits as a no-op.
  - **`PostToolUse`** fires when the tool **completes**. For `waiting_kind=permission_prompt` (and legacy waiting with no kind) this is the only signal that flips `waiting → running` after the user has approved — Claude Code does not expose a hook for the approval keystroke itself, so that waiting necessarily persists for the full tool-execution window. **`waiting_kind=elicitation_dialog` is exempt**: Grok fires PostToolUse while the Ask dialog is still visible, so resolved leaves elicitation waiting alone; the prompt watcher (force=1) / Stop / next UserPromptSubmit clear it instead (see [*Grok elicitation vs PostToolUse*](#grok-elicitation-vs-posttooluse)). PostToolUse also catches the Monitor wake-up `done → running` flip as a belt-and-suspenders (PreToolUse usually beats it; if PreToolUse already flipped the entry, PostToolUse sees `running` and short-circuits via the fast path without lock, OSC tick, or log line).
  - The two hooks are *not* redundant for the same transition — removing either one loses real coverage. See *What each hook does* above and [*Limitation: no signal for permission approval*](#limitation-no-signal-for-permission-approval) below.
- *Tmux race guard.* `emit-agent-status.sh` skips the upsert (silent early exit, no state write, no OSC tick) when `TMUX` is set but `tmux display-message -F '#{pane_id}'` returns an empty pane id — typical during `tmux respawn-pane` after `session.refresh-current-session`, where the new agent process can race tmux's pane re-binding and the hook fires while only `socket_path` is resolvable. Without the guard, the entry would persist with `tmux_window=""` / `tmux_pane=""`, the Alt+/ picker would render the row's `tmux_seg` as `?`, and because the entry is `running` (focus-ack only clears `done` / `waiting`) it would survive until the 30-minute TTL prune. The skip is scoped to status mutations (`running` / `waiting` / `done`); `resolved` / `cleared` / `pane-evict` housekeeping still runs. The next hook from this session (typically within seconds — UserPromptSubmit, Stop, or PostToolUse) sees a fully-bound tmux pane and writes a clean entry. Logged under `category="attention" message="hook skipped on tmux race"`.
- *Waiting is sticky.* Inside `attention_state_upsert`, a `waiting` upsert on a session whose current status is already `waiting` is a no-op — `ts`, `reason`, and tmux coordinates all stay at their first-waiting values. Only a non-waiting upsert (normally `running` or `done`) transitions the entry out. This prevents the counter from oscillating when Claude fires multiple permission prompts inside a single turn, and it keeps the 30-minute TTL clock anchored to when the session first blocked for input instead of to the most recent prompt. `running` and `done` are not sticky — repeated upserts refresh `ts` and `reason`.
- *SessionStart pane eviction.* `/clear` does **not** fire a `Stop` hook for the discarded session, so the pre-clear session's `running` entry has no mechanism of its own to transition out — it sits in `state.json` until the 30-minute TTL or until the next `UserPromptSubmit` on the same pane triggers the same-pane eviction in `attention_state_upsert`. If the user waits several minutes before typing the next prompt (or `/clear`s a done/waiting session), the counter stays stuck on the stale status the whole time. The `SessionStart` hook with `matcher: "clear"` fires `emit-agent-status.sh pane-evict`, which calls `attention_state_evict_session` to drop every entry on the current `(tmux_socket, tmux_session, tmux_pane)` except the new session_id from the payload. The exception is defensive — at SessionStart time the new session has no entry yet, but it guards against a race where a UserPromptSubmit lands between the hook firing and `evict_session` acquiring the flock. No new entry is written; the new session's own `UserPromptSubmit` will produce the next `running` write. **Why pane (not session)** — split-pane setups can host more than one Claude in the same tmux session (worktree pane plus an auxiliary task pane), and an earlier (socket, session)-keyed sweep silently archived a sibling pane's still-live entry whenever any one of them ran `/clear`. Pane ids (`%N`) are server-internal monotonic identifiers that survive split-window / swap-pane / break-pane (only true pane destruction recycles them, which already invalidates the row), so they are stable enough to be the eviction key. This hook is a no-op outside tmux (the helper short-circuits when tmux coords are empty), and is matcher-scoped to `clear` so `startup`/`resume`/`compact` SessionStart variants do not touch session state — ghost entries from a WezTerm restart still rely on TTL or `Alt+/`, matching the pre-existing story in *Stale-entry recovery* below.
- *Resolved transitions to running.* The `PostToolUse` hook fires `emit-agent-status.sh resolved`, which calls `attention_state_transition_to_running`. A completed tool is treated as evidence that Claude is mid-turn — either the user resolved a permission prompt (`waiting`), or an async event woke the agent after a prior `Stop` (`done`). Branches by current status: (a) `waiting` flips to `running` in place (status and `ts` update, tmux coordinates preserved, reason cleared); (b) `done` flips to `running` in place using the same in-place update — this is the Monitor wake-up path: a persistent Monitor subscription can deliver a streamed event after the prior turn's Stop, and Claude's first tool call on that wake-up is the signal to flip the counter back; (c) *missing* upserts a fresh `running` entry using the hook-side tmux/wezterm metadata — this covers the focus-ack path, where `maybe_ack_focused` forgets the `waiting` row within one 250 ms tick, so by the time `PostToolUse` fires there is nothing to flip; (d) `running` is a no-op so auto-allowed tools do not spam OSC ticks on every call. Denied permission (tool never runs) leaves the `waiting` entry in place; it clears on focus-ack, or on the next `Stop` / `UserPromptSubmit` / TTL. The shell-side fast path peeks at the state file without the flock and short-circuits only on `running` so the hot path stays cheap; `done` intentionally takes the lock so the Monitor wake-up can actually transition. When the hook returns no-op, `emit-agent-status.sh` skips the OSC tick and the `attention` log entry entirely.
- After every write the hook publishes an `attention.tick` event through the unified [event bus](./event-bus.md) (`wezterm_event_send "attention.tick" "$tick_ms"` from `emit-agent-status.sh`). The bus picks OSC because the hook runs in a regular tmux pane with a writable `/dev/tty`, so the on-the-wire form stays `OSC 1337 SetUserVar=we_attention_tick=<base64(ms)>` (tmux DCS-wrapped when inside tmux). `wezterm-x/lua/titles.lua` registers `event_bus.on("attention.tick", …)` rather than handling the OSC directly, so when upstream eventually fixes popup DCS pass-through the same handler will fire from either transport without code changes. On tick the handler reloads `state.json` and re-renders the right-status segment in the same call, so the counter repaints within a frame rather than waiting up to `status_update_interval` (250ms) for the next periodic tick. A second file-transport event `attention.tick.echo` (same `tick_ms`) ships alongside every OSC tick: it logs receipt, and when the paired primary OSC value never arrives within ~30s it also drives a fallback `reload_state` + `refresh_right_status` so the badge still catches up within ~250ms instead of stalling on `running`. The OSC primary is unreliable specifically on Stop hooks (claude-cli's end-of-turn redraw appears to swallow the DCS sequence — empirically only ~1/10 `done` OSC ticks land), and without the fallback the `running` badge stays stuck until some other session's tick happens to trigger a reload. Echo log lines carry `osc_dropped=0|1 fallback_reload=0|1` to preserve the OSC-drop diagnostic signal. `update-status` stays the fallback refresher and owns the periodic housekeeping (TTL prune, focus-based auto-ack, draining file-transport events). The hook writes a sender-side trace to `$WEZTERM_RUNTIME_LOG_FILE` under category `attention` (fields `status`, `session_id`, `wezterm_pane`, `tmux_*`, `osc_emitted`, `event_transport`, `tick_ms`) so the bus pipeline can be diagnosed by pairing with `tick received` entries in the WezTerm log.
- *Exit paths.* Active entries **persist without time-based TTL expiration**; an entry leaves `entries` only through one of these paths (paths marked **[archived]** copy the departing entry into `recent[]`):
  1. **`Alt+/` clear-all sentinel** — wipes every entry. **[archived]** (the user is resetting active state, not erasing history.)
  1b. **`Alt+/` Ctrl+X per-entry clear** — archives+forgets the selected live `running` / `waiting` / `done` row only (`attention-jump.sh --forget <session_id>`). Popup stays open so multiple stuck rows can be cleared without reopening. Distinct from ◆ SB Ctrl+X soft-stop (same chord, different row kind). **[archived]**
  2. **Same-session overwrite** — a fresh `Stop` or non-waiting `Notification` on the same `session_id` (a `waiting` upsert against an existing `waiting` is a no-op; see *Waiting is sticky* above). Not an exit — the slot is reused for the same agent's next state, so nothing is archived.
  3. **Same-pane eviction by a different `session_id`** — an upsert from a *different* `session_id` that lands on the same `(tmux_socket, tmux_session, tmux_pane)`. A tmux pane hosts at most one active attention entry, so restarting an agent inside the same pane (e.g. a fresh `claude` invocation, or `/clear` racing the next prompt) evicts the prior one instead of double-counting. tmux_pane is part of the key so multi-pane tmux sessions (split-pane Claude setups) do not cross-evict each other; pane ids `%N` are server-internal monotonic identifiers that survive split-window / swap-pane / break-pane and only change on true pane destruction. **[archived]**
  4. **Jump-to-done forget** — a successful `Alt+k` / `Alt+/` jump to a `done` entry immediately spawns `attention-jump.sh --forget <session_id> --only-if-ts <ts>`. The `--only-if-ts` guard keeps a fresher `done` that reused the same `session_id` during the ~50 ms subprocess window from being wiped. **[archived]**
  5. **Periodic dead-pane reachability prune** — see *Periodic cleanup* below. **[archived]** (only when positive evidence shows the tmux pane is gone; live panes are never dropped by age.)
  6. **Focus-based auto-ack** — `done` only (`waiting` is intentionally excluded so a glance does not silently swallow a pending prompt). Uses the same `--forget` with `--only-if-ts` guard, gated by the `DONE_VISIBILITY_FLOOR_MS` window so the badge actually renders before it archives. See *Rendering* below. The web console no longer acks here: what was read there is its own 收件箱 record ([read on the web](./remote-sessions.md#read-on-the-web-收件箱)). **[archived]**
  7. **Test-only `cleared`** — `scripts/dev/test-agent-attention.sh cleared` or the `--clear-all` sentinel; never wired to a provider hook. **[archived]** (cleared goes through the same remove path as `--forget`.)
  8. **`pane-evict` on `/clear`** — `SessionStart` with `matcher: "clear"` wipes every entry on the current `(tmux_socket, tmux_session, tmux_pane)` except the new `session_id`. See *SessionStart pane eviction* above. **[archived]**
  9. **Overflow rotation forget** — when the overflow tab's pane stops hosting `prev_session` (Alt+x picks a different session, workspace re-attach lands on a new session), the `tab.activate_overflow` event handler in `wezterm-x/lua/titles.lua` calls `attention.forget_by_tmux_session(prev_session)`. Without this, attention entries on `prev_session` sit in `entries` even though no wezterm pane is hosting them anymore. The forget runs in the same tick as the rotation. **[archived]**
  10. **Reachability sweep on snapshot tick** — `write_live_snapshot` walks `state_cache.entries` and archives each unreachable `done` / `waiting` **entry** (via `forget_entry`, not session-wide) whose `tmux_session` has no wezterm host in the current `panes_map` / `sessions_map`. Catches every "slot stops hosting" path that doesn't go through `tab.activate_overflow` (spawn-cap eviction, workspace close, refresh-session). `running` is exempt. When `sessions_map` is empty the sweep is skipped entirely (incomplete mux walk ≠ "everything gone" — same keep posture as the shell prune's empty-alive-map rule); a prior session-wide `forget_by_tmux_session` here wrongly wiped sibling `running` on the same repo-family tmux session within ~1s (2026-10-09). Overflow rotation still uses `forget_by_tmux_session` on the event path. Runs every `LIVE_SNAPSHOT_INTERVAL_MS` (1s). **[archived]**
  11. **Tmux `session-closed` hook** — `tmux.conf` registers `set-hook -g session-closed` to spawn `attention-jump.sh --forget-session #{q:hook_session_name}`, which calls `attention_state_forget_session` and archives every entry on the dead tmux session. Zero-latency replacement for #10 when tmux can tell us the session is gone outright (kill-session, last client detach + destroy-unattached). #10 is the safety net for any path that destroys the host without notifying tmux. **[archived]**

  Note that the `resolved` transition (see *Resolved transitions to running* above) is **not** an exit path — it flips `waiting`/`done` to `running` in place (or upserts a fresh `running`) and the entry continues to occupy its slot until one of the paths above fires.
- *Recent archive.* Every exit path marked **[archived]** above pushes the departing entry onto `attention.json`'s top-level `recent[]` array via the shared `archive_into_recent` jq helper in `attention-state-lib.sh`. Each tombstone preserves the entry's tmux/wezterm coordinates plus sticky display fields (`last_user_prompt`, `agent_name`, `tmux_window_name`, `git_branch`), `last_status` (the status held at archive time), `last_reason`, `live_ts` (the entry's `ts` at archive time), and `archived_ts`. Disk dedup key is `(tmux_socket, tmux_session, tmux_pane)` so repeated archives of the same pane (e.g. multiple `/clear`s in pane A, overflow rotation back-and-forth) collapse into the newest tombstone instead of accumulating one row per `session_id`, while sibling panes in the same tmux session each keep their own slot. An earlier (socket, session)-only key let one pane's archive silently overwrite another pane's history; pane ids `%N` are server-internal monotonic identifiers stable enough to be the third dimension. The picker is tmux-only (`Alt+/` short-circuits outside tmux), so any rows the hook writes from non-tmux contexts aren't jumpable — the recent-row keep-filter in `tmux-attention-menu.sh` drops them from display by requiring `tmux_socket` and `tmux_window` to be non-empty *and* the recorded pane to still exist in its window. Older records without a pane use the window. Newer `archived_ts` wins on collision; the array is capped at 50 entries (`ATTENTION_RECENT_CAP`) and TTL'd at 7 days (`ATTENTION_RECENT_TTL_MS`), enforced on every archive call so the array stays bounded even when the picker never opens. The `Alt+/` picker shows recent entries under a `○ RCNT` band after the live waiting/done/running rows: Lua `compute_picker_data` dedups **display** by `(tmux_socket, tmux_pane)` (one row per pane), sorts by activity (`live_ts` / `archived_ts`), and caps at `PICKER_RECENT_CAP` (20). Row body prefers `agent_name · last_user_prompt` and never surfaces canned Stop copy (`task done` / `end_turn`) as the only text; label leaf prefers `tmux_window_name` over `git_branch`. Selecting a row drops the file trigger described in *Picker dispatch* below, with `kind="recent"` and a re-resolved WezTerm pane id (the picker queries `tmux show-environment WEZTERM_PANE` on the target session before writing the trigger so the stored id, which is whatever was live at archive time, is replaced with the currently-live one — WezTerm reassigns pane ids on restart while tmux survives, and trusting the stored id would silently land the activate on a phantom). The Lua-side dispatch attempts the in-process mux activate; if the WezTerm pane is gone, `activated=false` shows up in the trigger jump log and the user sees the tmux side jump but the GUI not follow. As a separate safety net the picker also runs a one-shot `tmux list-panes -a` per recent socket at popup-open time so rows whose recorded pane is gone are filtered out before the user can pick them, and the legacy `attention-jump.sh --recent --session <id> --archived-ts <ms>` path stays available as a fallback (it probes **window** existence, falls back to a live pane in that window when the archived pane id is gone, and removes the row from `recent[]` only when the window itself is dead).
- *Periodic cleanup & Agy permission probe.* `wezterm-x/lua/titles.lua`'s `update-status` handler calls `attention.maybe_prune()` on every tick, self-throttled to `PRUNE_INTERVAL_MS = 60s`, spawning `attention-jump.sh --prune`. Detached PostToolUse events require a pane target before publishing a running entry. Active entries **persist** (`attention.TTL_MS = 0`, no age cutoff); `--prune` only (1) archives entries whose tmux pane is positively gone (`attention_state_prune "$alive_panes_json"`; an entry whose session another pane still pins is kept, since a tmux restart renumbers panes), and (2) scans unfocused live `running` Agy panes via `scripts/runtime/agent-attention/lib/agy-permission-probe.sh` so Agy permission menus (Agy exposes no `PermissionRequest` hook) escalate to `waiting / permission_prompt` and spawn `attention-prompt-watcher.sh`. `nudge_wezterm_tick` fires only when `.rev` changed.

### Hook → status map

```mermaid
stateDiagram-v2
  [*] --> running: UserPromptSubmit
  running --> waiting: Notification\n(permission_prompt /\nelicitation_dialog)
  waiting --> waiting: Notification (same type)\n[sticky: ts / reason preserved]
  waiting --> running: PostToolUse only (resolved)\n[fires when tool completes —\nthe only signal that user\napproved a permission prompt]
  done --> running: PreToolUse (resolved)\n[Monitor wake-up — earliest signal]
  done --> running: PostToolUse (resolved)\n[Monitor wake-up — belt-and-suspenders]
  running --> done: Stop when bg empty
  running --> running: Stop with outstanding bg\n[sets running_kind=background]
  waiting --> done: Stop
  running --> running: PreToolUse / PostToolUse / PreCompact\n[no-op if already running;\nPreCompact sets running_kind=compacting]
  done --> [*]: focus-ack / Alt+k / dead pane /\nsame-session eviction
  waiting --> [*]: Alt+/ / dead pane /\nsame-session eviction
  note right of waiting
    waiting is *not* focus-acked:
    a glance at the pane is not
    the same as answering the
    prompt. Counter and tab badge
    keep showing the focused
    pane's waiting so pending
    input is never silently
    swallowed.
  end note
  note left of running
    idle_prompt / auth_success
    Notifications do not touch
    state — running stays running.
  end note
```

## Rendering

- `wezterm-x/lua/attention.lua` is render-only; it owns no mutation path. On `user-var-changed` for `attention_tick` (and as a fallback on every `update-status`) it re-parses state.json into an in-memory cache.
- A tab gets a badge whose color follows the **most recent** agent session hosted by that tab. A WezTerm tab hosts one tmux session = one **repo family**, and its tmux windows are that family's worktrees, so several agent sessions routinely land on the same tab; `tab_badge` picks exactly one — highest `ts`, regardless of status. The rejected alternative was status precedence first (`waiting` > `running` > `done`) with recency as the tiebreak: it survives the one case recency does not, a `waiting` that has sat unanswered for two minutes getting hidden the moment another worktree starts a turn. That case stays covered by the right-status `▲ N waiting` counter, `Alt+j`, and `Alt+/`, and "show the latest" is the stated intent for this surface, so recency wins; flipping back means ranking on `(status, ts)` instead of `ts` alone in `attention.tab_badge`. The badge renders by **recoloring the tab itself** — status background plus its matching text color, the same block pairing the right-status counters use. Tab colors resolve by priority: **focused > status > hover > inactive**. The focused tab always keeps the active pair and never wears a status: its background is the only thing saying which tab is focused (`use_fancy_tab_bar = false`), and the tab being looked at is the one whose status least needs announcing. Status outranks hover because the pointer is a secondary affordance in a keyboard-first strip and a status must not vanish under it. Nothing is added to the tab, so nothing about its width depends on whether a status is live. This replaced a prepended 1-cell `█` marker on 2026-08-19: a cell that exists only while a status is live re-flows the whole tab strip each time an agent starts or finishes a turn, and an agent flipping between `running` and `waiting` several times a minute made the titles twitch under the cursor. Reserving the cell on idle tabs also fixes the twitch but spends a column of every title on nothing; recoloring costs no width at all. Tinting only the foreground was tried in between and was too quiet to catch in peripheral vision, which is this surface's entire job. `attention.tab_badge` returns status alone — its `marker` field went away with the cell — and `attention.badge_colors` returns the block pair only; the `_glyph` slot belongs to the counter's leading mark, and the tab strip has no mark to tint. Note that `tab_badge`'s focus suppression (`waiting` / `done` hidden on the focused tab) no longer reaches the tab's color, since a focused tab is resolved before the badge is consulted; it still shapes what the render log reports. Naming the winning worktree in the title was built and reverted (2026-07-27): it ate the title's width budget at `tab_max_width = 24` and re-labeled the tab every time a different worktree became the newest. Which worktree it is belongs to `Alt+g`, which shows the whole family at once. Tab strip is dense, so this surface carries no glyph vocabulary at all and diverges from the right-status / picker set: amber for `waiting`, blue for `running`, green for `done` — Tailwind tokens described below — cyan focus, amber/green soft-action, sky ambient — so urgency and location separate them. Repo convention puts every WezTerm tab on a single pane (tmux owns splits), so all entries on a tab share one `wezterm_pane_id` and the active-pane filter is sufficient. The right-status segment renders three counters `▲ N waiting  ✓ N done  ● N running` unconditionally with one-cell gaps so the bar width stays stable. The glyphs are monochrome 1-cell text code points, not color emoji (swapped from `🚨` / `✅` / `🔄` on 2026-08-19): the neighbouring segments are typographic (`CDP·…`, `D·151G`, `M·88%`) and the emoji read as a foreign body next to them. Color still carries the status; the shape is what keeps the three slots apart once they all dim to zero. The same set is used by both pickers — `Alt+/` adds `○` recent, `◆` session-bridge watch, and `✕` for the clear-all sentinel (`native/picker/cmd_attention.go::coloredBadge`, mirrored in `scripts/runtime/tmux-attention/render.sh`). Change one surface and the other two have to move with it. The three counter glyphs are per-machine configurable through `attention.icons` in `wezterm-x/local/constants.lua` (`{ waiting = '▲', done = '✓', running = '●' }`; `''` renders that counter without a glyph, and a non-string value is ignored so a malformed override cannot paint `nil` into the bar). That key reaches the WezTerm surface only — the pickers hold their own copy and a machine that retunes the glyphs will read differently in `Alt+/`. The colors come from the palette instead (`tab_attention_{waiting,done,running}_{bg,fg}`), which the disk / memory warning states and the SB waiting state also read — retuning them moves all of those together. A third key per status, `tab_attention_{waiting,done,running}_glyph`, tints **only** the counter's leading mark so it separates from the near-black label sharing its block; it is a deeper shade of the block's own hue rather than a fourth color, because the mark has to read as part of the badge and not as a second status. **Palette policy (Tailwind-first).** Focus and the three attention statuses take their hexes from the [Tailwind default color palette](https://tailwindcss.com/docs/colors) — pick a named token (`cyan-500`, `amber-200`, …), then copy its published hex into `wezterm-x/lua/constants.lua` (and keep `appearance-presets.lua` / `local.example/constants.lua` in lockstep). Do **not** hand-mix OKLCh/RGB for these roles; the earlier equal-weight OKLCh ladder drifted and made mid-turn blue compete with focus. Shade carries weight: focus uses a saturated `*-500` chip; waiting/done/running use softer `*-200` fills with `*-900` label / `*-700` glyph text. Running stays on **sky** (not cyan) so it cannot be mistaken for the focused chip.

  | role | bg token | fg / glyph tokens | hex (bg) |
  | --- | --- | --- | --- |
  | focus (`tab_active_*`) | `cyan-500` / `white` | — | `#06b6d4` / `#ffffff` |
  | waiting | `amber-200` | `amber-900` / `amber-700` | `#fde68a` |
  | done | `green-200` | `green-900` / `green-700` | `#bbf7d0` |
  | running | `sky-200` | `sky-900` / `sky-700` | `#bae6fd` |

Reskin by swapping to another Tailwind token of the same role weight (e.g. focus → `cyan-600`, waiting → `amber-300`); keep the token name in the inline comment next to the hex so the next retune does not re-invent the source. This key is unique to the counters — nothing else reads it — and a palette that omits it falls back to `_fg`, rendering the counter exactly as it did before the split (2026-08-19). At zero the counter drops to `tab_bar_background` / `new_tab_fg` **including** the glyph: the dim state is meant to be quiet, and a mark still wearing its status color next to a `0` invites a double-take. Order leads with the action item (`▲`), followed by the recently-finished pile (`✓`), and ambient in-flight context (`●`) last. When a counter is zero, that slot dims to `tab_bar_background` / `new_tab_fg` at `Intensity = Normal` — the segment becomes visually quiet rather than disappearing, so locations in the status bar are predictable and the eye does not have to re-scan when a task completes.
- *Focused-pane behavior matrix.* The hook **and** the renderer apply the same focus-skip rule, so the badge / right-status / disk state stay coherent.

  | status   | unfocused pane                | focused pane                                           |
  | -------- | ----------------------------- | ------------------------------------------------------ |
  | running  | upserts, badge `● +1`        | **upserts, badge `● +1`** — informational counter, the user wants to see in-flight work even on the pane they are looking at |
  | waiting  | upserts, badge `▲ +1`        | hook focus-skips (no waiting upsert); **keeps** a live `running` entry so mid-turn ⟳ does not vanish while the permission UI is on the focused pane; renderer still drops waiting from the count |
  | done     | upserts, badge `✓ +1`        | focus-skip + **remove** prior entry (ack) + render-drop; tick fires so Lua cache drops the row |

  "Focused" means **both** signals agree: the firing tmux pane is the active pane in its session (`tmux-focus/<safe_socket>__<safe_session>.txt`), AND the hook's `WEZTERM_PANE` equals the wezterm-side currently-focused pane id (`live-panes.json.focused_wezterm_pane_id`, written by `titles.lua`'s `window-focus-changed` handler). Either signal missing or disagreeing → fall through to the normal upsert (over-noticing beats under-noticing). On a focus-skipped **done** (or waiting when there is no live running to keep), the hook fires an `attention.tick` so the Lua state_cache reloads after a remove.

  This makes "focus the pane = ack done / do not raise waiting" coherent, while keeping mid-turn `running` visible on the focused pane through permission prompts (2026-10-10: deleting running on focused waiting made ⟳ drop until the next UserPromptSubmit).

  Inactive tabs and tabs whose tmux-focused pane differs from the entry's `tmux_pane` still show their full badge set, so multi-pane tmux sessions keep their per-pane precision. The tmux-focus lookups share a `tmux_focus_cache` that resets on every `reload_state`, so one render tick costs one file read per `(socket, session)` instead of one per entry.
- *Third consumer: the `Alt+g` worktree picker.* The tab badge answers "does this repo family need me", and `Alt+g` answers "which worktree". `scripts/runtime/tmux-worktree-menu.sh` reads `attention.json` directly (one `/mnt/c` read + one jq at prefetch time, ~4-5 ms measured on a keypress path — the wezterm tick side is untouched, so the cross-FS rule in [`performance.md`](./performance.md) is unaffected) and joins entries onto worktree rows by `tmux_window`: a tmux window **is** a worktree, so the join is exact. It reads the state file rather than the `live-panes.json` snapshot that `Alt+/` consumes because the state file is the source of truth rather than a derived 1 Hz snapshot; cost is the same either way. **Live `.entries` only** — the same input the tab badge and the right-status counters use, so an empty status cell on a worktree row means exactly what an absent badge means: nothing is pending there right now. Live entries persist with no TTL cutoff, and rows are sorted by status precedence so the first row seen for a window wins when split panes inside one worktree window produce more than one. Archived `recent[]` tombstones were joined here too between 2026-07-27 and later the same day, rendered as a dimmed `last ✓ 3m`; they were dropped because on-disk tombstones live for **7 days** (the 30-minute TTL governs `.entries` only), so worktrees kept advertising `last ● 4h` / `last ✓ 10h` long after every WezTerm surface had gone quiet — and `last:running` is not even a result, it means the record was evicted mid-run. Restoring them means re-adding the `recent[]` branch to the jq *plus* a short TTL of its own and a `last_status == "running"` filter; the Go side has a regression lock (`TestWorktreeArchivedStatusRendersNothing`) that must be updated in the same change. Row shape: [`tmux-ui.md`](./tmux-ui.md).
- Multi-agent within one WezTerm pane is supported: each agent has its own `session_id`, so entries never collide. The right-status counter reflects real tasks, not panes.
- *Focus-based auto-ack.* `attention.maybe_ack_focused(window, pane)` runs every `update-status` tick. Whenever the tick's active WezTerm pane matches the `wezterm_pane_id` of a live `done` entry **and** tmux-pane-level focus also matches, it spawns `attention-jump.sh --forget <session_id> --only-if-ts <ts>` with no grace delay *and* optimistically drops the entry from the in-memory cache in the same tick, so the `✓` counter and the tab badge clear immediately rather than waiting for the ~50 ms subprocess to land the write on disk. `attention.reload_state` re-applies the hide (via the `hidden_entries` map, keyed by `session_id` → `ts`) until the next disk read confirms the entry is gone or has been replaced by a fresh `ts`, which prevents a counter bounce while the subprocess is in flight.
  - *Visibility floor for done* (`DONE_VISIBILITY_FLOOR_MS = 1500`). When the entry has been `done` for less than the floor, focus-ack is deferred to a later tick. Without this, the chain Stop hook → `attention.tick.echo` fallback reload (because OSC drops on `done` are routine, see [`docs/event-bus.md`](./event-bus.md)) → next update-status tick can complete inside one frame on the focused pane and the badge never visibly renders the transition — the entry slides straight from `running` to `recent[]` and the user sees `○ RCNT` where they expected `✓ done`. `waiting` is exempt: it is an action item, not a knowledge signal, and gating it would only postpone the inevitable ack without buying any clarity.

  - *Why `done` is removed on focus-skip, but focused `waiting` keeps `running`.* The user spec ("focused 的 tmux pane 不触发 waiting 和 done 的加一操作") means do not raise ▲/✓ on the pane you are already looking at. `done` focus-skip still **removes** the entry (focus is the ack). `waiting` focus-skip only skips the waiting upsert: a live `running` stays so ⟳ still counts the mid-turn work (permission UI is already on the pane). Removing running on focused waiting was the 2026-10-10 "当前窗口没有 running" failure mode.

  - *Why `--only-if-ts` matters.* During the ~50 ms subprocess window a fresh entry (same `session_id`, new `ts`) could land via a hook; the guard keeps the subprocess from wiping it. `reload_state` seeing a mismatched `ts` then clears the hide so the fresh entry surfaces in the next render.

  - *Why the tmux-pane check is needed.* A WezTerm pane commonly hosts a whole tmux session, so WezTerm pane id alone cannot distinguish "user is looking at the agent pane" from "user has moved to another tmux pane inside the same session". Both must match before auto-ack fires.

  - *Jump settle pin (`FOCUS_ACK_SETTLE_MS = 1500`).* `Alt+k` (and `Alt+j` / `Alt+l` / `Alt+/`) activate the WezTerm pane in-process, then spawn `attention-jump.sh --direct` for tmux `select-*`. The focus file is updated by that script **and** by tmux's `after-select-pane` hook (`run-shell -b`), both of which lag the next `update-status` tick. Without a pin, `maybe_ack_focused` still sees the **pre-jump** pane and can archive a sibling `done` on the same WezTerm tab — observed as `✓ 2 → 0` on one Alt+k (2026-10-13: jump to `%21`, focus-ack of `%48` ~77–190 ms later, `--direct` receipt only after ~300 ms). `note_jump` / `pin_focus_settle` record the landed `(tmux_session, tmux_pane)`; for the settle window `is_entry_focused` trusts that pin over the stale file for that session only, so the jumped entry is the only one eligible for focus-ack (and Alt+k already forgot it). Coverage: `tests/lua-units/test_focus_ack.lua` (stale-focus baseline + pin).

  - *Where tmux focus comes from.* `scripts/runtime/tmux-focus-emit.sh` writes the active `pane_id` into `<state_dir>/state/agent-attention/tmux-focus/<safe_socket>__<safe_session>.txt` (no flock — each session owns its file). `tmux.conf` wires it onto two hooks: `after-select-pane` covers in-tmux pane switches, and `client-focus-in` covers wezterm-side tab or workspace switches (wezterm OSC focus-in to the tmux client fires it with `#{pane_id}` resolving to the client's currently-active pane). Without the client hook the focus file would freeze at the last in-tmux switch (Alt+1 / Alt+p land back on a tab whose wezterm pane never changed and whose tmux client never called select-pane), and `is_entry_focused` would miss the agent pane the user just landed on. `pane-focus-in` is intentionally not used: tmux 3.4 silently ignores `set-hook -g pane-focus-in` because the hook only exists in pane scope, so a global binding never lands on the server. `attention-jump.sh` also calls `tmux-focus-emit.sh` synchronously after every successful `select-window` / `select-pane` (`--direct` and slow paths) so the file is correct as soon as the jump script returns — the Lua settle pin covers the gap *before* that return.

  - *Naming-key invariant.* Both sides of the focus file — the shell writer in `tmux-focus-emit.sh` and the Lua reader in `attention.cached_tmux_focus` — key the filename by `#{session_name}`, which is also what `emit-agent-status.sh` records as `tmux_session` in state.json. Using `#{session_id}` there instead would make `is_entry_focused` silently miss on every lookup because state entries carry the name, and that silent miss disables the focused-pane filter, the tab-badge suppression, and `maybe_ack_focused` all at once.

  - *Cost control.* Lua reads the focus file via a per-tick cache keyed by `(socket, session)`, so multiple candidate entries sharing the session cost one read. Each `(session_id, ts)` pair is scheduled at most once (dedup map is pruned against the live state), so the tick loop does not re-spawn the subprocess while focus stays put. On tmux-focus mismatch or missing focus file, the entry is skipped *and* dedup stays unset, so the next tick rechecks after the user's tmux pane switch fires `client-focus-in` / `after-select-pane` and the state file catches up. Entries without tmux coordinates (non-tmux panes, legacy rows) fall back to WezTerm-pane-only matching.

  - *Match by `tmux_session`, not `wezterm_pane_id`.* The hook records `wezterm_pane_id` from `$WEZTERM_PANE` at fire time, but a wezterm pane id is **mux-global and lifecycle-bound**: spawn-cap eviction, workspace close + reopen, refresh-session, and the overflow tab's switch-client rotation all change the pane id without changing the session identity. `is_entry_focused`, `activate_in_gui`, and `tab_badge` all resolve the focused wezterm pane to the tmux session it currently hosts (via `tab_visibility.session_for_pane`) and compare that to `entry.tmux_session`. One exception: the overflow placeholder (`…`) resolves in-memory only, because pane ids get recycled and the on-disk tier keeps answering for the tab that owned the id before — which put one agent's badge on two tabs at once; see [`tab-visibility.md`](./tab-visibility.md) *Recycled pane ids*. `wezterm_pane_id` on the entry remains as a hint (handy for diagnostics) but is not part of any matching decision.
    - **In-memory tier** of the pane→session map: `_G.__WEZTERM_PANE_TMUX_SESSION[pane_id] = session`, written by `spawn_overflow_tab` (initial browse session) and refreshed by `titles.lua`'s `tab.activate_overflow` event handler after each Alt+t pick. Covers the rotating overflow pane.
    - **On-disk tier**: `<state>/pane-session/<wezterm_pane_id>.txt` written by `scripts/runtime/open-project-session.sh` at managed-session creation. Covers visible managed tabs.
    - Reverse lookup (`tab_visibility.pane_for_session`) walks both tiers so `activate_in_gui` can find the wezterm pane currently hosting an entry's session, even when the entry's stored `wezterm_pane_id` points at a long-killed pane.
  - *All four jump entry points jump correctly through the same path.* `Alt+j` / `Alt+k` / `Alt+l` pass `opts.tmux_session` directly from the `attention.entries` row. The `Alt+/` picker payload appends the resolved tmux session as the trailing v1 field (`v1|jump|...|<session>` and `v1|recent|...|<session>`); both Go picker and bash-fallback producers resolve the name via `tmux -S <socket> display-message -t <window> '#S'`. Lua's `parse_jump_payload` is nil-tolerant — older payloads without the trailing field still parse, falling back to the literal `wezterm_pane_id` when the session hint is absent.

The full overflow-tab + spawn-cap layout that drives these stale-id cases is documented in [`docs/tab-visibility.md`](./tab-visibility.md).

## Keyboard

The four entry points share one rule: they require a tmux-backed pane, and outside tmux they show the standard `... is only available when the current pane is running tmux` toast (consistent with `Alt+v` / `Alt+g` / `Alt+o` / `Ctrl+k` / `Ctrl+Shift+P`).

- `Alt+j` / `Alt+k` / `Alt+l` / `Alt+Shift+l` are Lua `action_callback`s (not tmux forwarders). They call `attention.pick_next` on the current state (scoped to `waiting`, `done`, and `running` respectively; `Alt+Shift+l` is `running` with `opts.reverse`), then `attention.activate_in_gui` performs `SwitchToWorkspace` when needed, plus mux-level `tab:activate()` and `pane:activate()` so the target becomes visible even across WezTerm OS windows and workspaces. The tmux `select-window`/`select-pane` runs in the background via `scripts/runtime/attention-jump.sh --direct --tmux-socket … --tmux-window … [--tmux-pane …]` spawned through `wsl.exe` from Lua — the entry already carries the coordinates, so the fast path skips the state re-read, `jq` invocations, and the redundant `wezterm.exe cli activate-pane`. Entries without tmux coordinates (legacy / partial) fall back to `--session <id>`, which runs the full resolution path. Each `--direct` spawn carries `WEZTERM_ATTENTION_JUMP_DISPATCH_MS`; the completed receipt logs `lag_ms` / `queue_ms` / `in_script_ms`, and emits `attention jump direct slow` (warn) when end-to-end lag crosses `WEZTERM_ATTENTION_JUMP_SLOW_MS` (default 2000). Operator grep: [`diagnostics.md`](./diagnostics.md#attention-jump--claw-take-toast-only-gaps).
  - *`pick_next` filters by tmux pane, not wezterm pane, and walks the pool round-robin.* In this repo's split-pane layout a single wezterm pane commonly hosts a whole tmux session whose split panes have independent focus. Cursor precedence: (1) live `M.is_entry_focused` (wezterm pane hosts `tmux_session` AND tmux-focus file matches `entry.tmux_pane`); (2) **soft session cursor** — current wezterm pane hosts a session that still has a pool entry (covers manual `Alt+n` / click onto a mid-list `●` tab when the tmux-focus file lags: without this a stale `note_jump` at the pool tail wrapped to `pool[1]` and skipped every running tab to the right of the user); when the focus file names a sibling pane outside the pool, land on the first soft entry without stepping past; (3) per-kind cursor from `M.note_jump` after each successful Alt+j/k/l pick (keeps rapid `Alt+l` cycling alive when the focus file lags the jump); (4) leftmost of the current workspace. Legacy / non-tmux entries (no `tmux_session`) keep the historical wezterm-pane comparison. Order is one **global spatial ring**: workspaces by name, left→right by live tab index / pane left-top within each; `ts` is only a tiebreak. The ring does **not** rank the current workspace first — that re-based the ring on every hop, so with one `●` each in three workspaces Alt+l ping-ponged between two and never reached the third (repro 2026-11-17: fe1 in `work` unreachable, config ↔ opensource loop). "Finish the current workspace first" comes from the fresh-sweep start (cursor case 4: leftmost of the current workspace); local entries are contiguous in the ring, so the following presses sweep them before hopping out, then continue through every other workspace and wrap. **Sole-entry nil only on live focus:** when the pool has one entry, `pick_next` returns nil only if `is_entry_focused` says the user is already on it. A `note_jump` / soft-session cursor alone must not suppress — otherwise Alt+l to the sole `●`, manual workspace/tab switch away, then Alt+l again logs `alt-l jump running empty` while the counter still shows 1. Empty picks log `alt-l jump running empty` (and the j/k equivalents) so a "key did nothing" report can tell silent-nil from a missing binding. Coverage: `tests/lua-units/test_pick_next.lua` walks the multi-tmux-pane topology, the 3-entry round-robin case, the `note_jump` focus-lag case, the soft-session-beats-stale-last_jump mid-tab case, the sole-entry-after-leave case, the same-workspace-before-cross-workspace spatial case, the one-entry-per-workspace three-workspace ring (forward + reverse visit all), plus cross-wezterm-pane and legacy-fallback regressions.
- After `activate_in_gui` succeeds on a `done` entry (via either `Alt+k` or `Alt+/`), the Lua side additionally spawns a background `attention-jump.sh --forget <session_id> --delay 3 --only-if-ts <ts>` as a safety-net cleanup. In practice the focus-based auto-ack described under *Rendering* fires first (on the next `update-status` tick after the jump lands) with the zero-delay path and the optimistic in-memory hide, so the counter drops almost immediately — the three-second delayed forget only matters if focus-ack never ran (for example, the user jumped away before the next tick). `waiting` entries are *not* auto-acked by focus: jumping with `Alt+j` lands on the prompt but does not clear the counter — the user must actually answer (the badge clears later, when the approved tool finishes and `PostToolUse → resolved` fires; if the user denies, the badge clears on the next `Stop` / `UserPromptSubmit` / TTL) or press **`Ctrl+X` in `Alt+/`** to archive that one row. `running` entries are never forgotten by a jump (`Alt+l` / Enter): they stay informational until a real status transition — **except** the explicit `Alt+/` Ctrl+X clear (and clear-all / TTL / pane-evict), which is the recovery path when an agent died without firing `Stop` and left a stuck `●`.
- `Alt+/` is a forwarded shortcut: the WezTerm `attention.overlay` handler first calls `attention.write_live_snapshot(constants.attention.live_panes_file)` so a fresh `pane_id → {workspace, tab_index, tab_title}` JSON is on disk at `state/agent-attention/live-panes.json` (atomic temp + rename, payload includes `ts` epoch ms), then forwards `\x1b/` to the tmux pane. The same writer is also re-fired on every `update-status` tick, throttled to one rewrite per `LIVE_SNAPSHOT_INTERVAL_MS` (1s by default — tracked via `last_live_snapshot_ms`, which both writers share so an Alt+/ press resets the throttle). The tick refresh is what makes the read side trivial: `tmux-attention-menu.sh` just `jq -c '.panes // {}'`s the file with no freshness gate and no trace adoption, because the producer side maintains the snapshot continuously rather than coupling it to the press. The earlier press-time-only design was racy across the WSL/Windows mount — `os.rename` was not always visible to the bash reader before the forwarded `\x1b/` reached tmux, and the menu would then read a multi-minute-old file, fail a 5-second freshness gate, and render every label as `?/?/`. Tmux's `M-/` binding runs `scripts/runtime/tmux-attention-menu.sh`, which opens `tmux display-popup -E scripts/runtime/tmux-attention-picker.sh`. The picker reads state.json *and* the snapshot file directly — no `wezterm.exe cli list` round-trip from the popup pty, no dependency on `WEZTERM_UNIX_SOCKET` env propagating through tmux into the popup. After a WezTerm restart the snapshot may briefly carry pane-id keys from the previous instance; the first `update-status` tick after `wezterm.lua` reloads (≤250 ms) overwrites them, and a missing key still degrades to `?` per slot anyway. Rows are shaped: `<workspace>/<repo>/<tmux_window>_<tmux_pane>/<branch>  <marker> <reason>  (<age>[, no pane])`. Identity is the tmux session, so the tab segment is the **session repo** (parsed from `tmux_session = wezterm_<ws>_<repo>_<hex>`), not the wezterm tab index — a session keeps its label across spawn-cap eviction, workspace close+reopen, and overflow rotation, even though those events change the wezterm tab id. Slot separators are `/`; within the tmux slot the glue is `_` so no terminal-convention glyphs (`#`, `@`, `:`, `%`) leak into the label. Unknown components render as `?`; when all four are unknown the prefix is omitted entirely. Combined with the per-pane dedup at the write layer (`attention_state_upsert` drops other entries sharing the same `(tmux_socket, tmux_session, tmux_pane)`), this guarantees one row per active tmux pane.
  - **Type-to-filter input.** The popup mirrors the command palette UX: row 2 carries an always-visible `Search:` input (dim `Type to filter (Tab cycles status)…` placeholder when empty). Every printable ASCII keystroke goes straight into the substring filter — no `/` mode to enter — and the filter matches case-insensitively against the row body, which already contains `<workspace>/<tab>/<tmux>/<branch>  <reason>`. `Backspace` removes the last char; `Ctrl+U` clears the whole query in one keystroke. `Up`/`Down` navigate the filtered list, `Enter` dispatches via the file-trigger jump path (see *Picker dispatch* below). `Esc` clears a non-empty query first (popup stays open) and closes on the second press; `\x1b/` (a forwarded second `Alt+/`) and `Ctrl+C` are unconditional closes that work even with a non-empty query, preserving the open-shortcut-as-toggle contract. `j`/`k` vim shortcuts are intentionally not bound — they would otherwise eat printable keystrokes that the user wants to type into the filter.
  - **Status filter chip.** `Tab` cycles an orthogonal status filter `all → waiting → done → running → sb → all`, shown as a colored chip in the title (`[▲ waiting]` / `[✓ done]` / `[● running]` / `[◆ SB watch]`). Status filter and substring filter AND together — substring narrows whatever passes the status cycle. **`Ctrl+X`** clears the selected row without jumping (popup stays open): on live attention (`●` / `▲` / `✓`) it runs `attention-jump.sh --forget <session_id>` (archives into `recent[]`, nudges the counter); on **`sb`** rows (session-bridge Ctrl+K w watches injected by `scripts/runtime/session-bridge-watch-picker-rows.sh`) it soft-stops that watch (`active=false`, job file kept for audit — does **not** touch agent-attention entries). Plain `x` is always a search character so you can filter for “x”. **Enter** still jumps (attention or SB pane). The `clear all · N entries` sentinel is hidden whenever any filter is active so it cannot be confused with a real entry; it returns when both filters are at their default. When the combined filter excludes everything, the picker shows `No matches — Esc clears search, Tab cycles status, Backspace edits.` in place of the rows; the popup stays open so the user can recover without retyping.
  - The popup owns the keyboard while it is up — pressing `Alt+/` again sends `\x1b/` directly to the picker process, which exits — so the same chord opens and closes the overlay. Selecting the `——  clear all · N entries  ——` sentinel calls `attention-jump.sh --clear-all`; unlike the old InputSelector path, the popup cannot reach a WezTerm pane to inject an `attention_tick` OSC, so the badges/counter catch up on the next `update-status` tick (~1s) instead of in the same frame. Use it to recover from stale entries (WezTerm restart, agents killed without hooks firing).
  - **Picker dispatch (event bus).** Active and recent jumps publish an `attention.jump` event through the unified [event bus](./event-bus.md). The picker (Go in `cmd_attention.go`, bash fallback in `tmux-attention-picker.sh`) calls `wezbusSend("attention.jump", payload)` / `wezterm_event_send "attention.jump" "$payload"` with `v1|jump|<sid>|<wp>|<sock>|<win>|<pane>|<trace_id>` (active) or `v1|recent|<sid>|<archived_ts>|<wp>|<sock>|<win>|<pane>|<trace_id>` (recent). `tmux-attention-menu.sh` injects `WEZTERM_EVENT_FORCE_FILE=1` + `WEZBUS_EVENT_DIR=…` into the popup env so the bus reliably picks the file transport (the picker always runs inside a `display-popup -E` sub-pty whose DCS pass-through doesn't reach wezterm). The picker exits immediately; tmux tears down the popup. WezTerm's `update-status` tick (250ms cadence) calls `event_bus.poll_files`, which drains every pending event file and dispatches to the registered `attention.jump` handler in `titles.lua`. The handler calls `window:focus()` plus `attention.activate_in_gui` for the in-process mux activate and spawns `attention-jump.sh --direct` for the tmux side with the same trace id. The direct step records the post-select active window/pane. Worst-case latency 250 ms (next tick after Enter); typical 0–125 ms. Recent rows have one extra step before the picker publishes: it queries `tmux show-environment WEZTERM_PANE` on the target session and prefers that over the stored `wezterm_pane_id`, since a recent entry's stored id is whatever was live at archive time and WezTerm reassigns ids on restart while tmux survives. The clear-all sentinel still uses `tmux run-shell -b ... --clear-all` (no GUI focus to perform).
  - **Why a bus, not direct OSC or cli.** The picker can't reach wezterm directly: tmux's `display-popup -E` does not forward DCS pass-through up to the parent client tty (verified — a hand-crafted OSC SetUserVar from the popup never fires `user-var-changed` on the wezterm side, even with `set -g allow-passthrough all`), and `wezterm.exe cli activate-pane` is fragile across WSL/Windows + tmux ([wezterm#4456](https://github.com/wezterm/wezterm/issues/4456) / [#4439](https://github.com/wezterm/wezterm/issues/4439) / [#4417](https://github.com/wezterm/wezterm/issues/4417), all open — stale gui-sock-* pids reject every cli call). The event bus picks per-context: hooks running in regular panes ride OSC (sub-frame); the picker rides file (≤250 ms). Consumers don't see the difference. If upstream tmux fixes popup pass-through, dropping the `WEZTERM_EVENT_FORCE_FILE=1` injection in `tmux-attention-menu.sh` is enough to upgrade the picker to OSC — no schema or handler changes. Full design + how to add new events: [`event-bus.md`](./event-bus.md).

## WEZTERM_PANE propagation

The state entry's `wezterm_pane_id` comes from `$WEZTERM_PANE` in the hook's env. wezterm_pane_id is no longer used as identity (the tmux session is — see *Exit paths* path #4), but it is still recorded as a diagnostic hint for cross-process logs. For the value to survive the hybrid-wsl boundary, four links must line up — break any one and the entry records `pane:<N>` instead of the actual pane id, which makes diagnostic correlation harder (focus-based auto-ack still works because it matches via `tmux_session`):

```mermaid
flowchart LR
  W["wezterm.exe<br/>WEZTERM_PANE=&lt;id&gt;"] -->|"1 · WSLENV=...:WEZTERM_PANE/u"| WSL["wsl.exe child<br/>(login shell)"]
  WSL -->|"2 · tmux new-session -e<br/>(open-project-session.sh)<br/>+3 · default-workspace path<br/>(open-default-shell-session.sh)"| TS["tmux session env"]
  TS -->|"4 · update-environment<br/>(tmux.conf, last-resort on attach)"| AGT["agent process<br/>(claude / codex)"]
  AGT -->|"hook fires"| HK["emit-agent-status.sh<br/>reads $WEZTERM_PANE"]

  classDef link fill:#dafbe1,stroke:#1f6feb
  class W,WSL,TS,AGT,HK link
```

- Link 1 — `wezterm-x/lua/ui.lua` sets `WSLENV=TERM:COLORTERM:TERM_PROGRAM:TERM_PROGRAM_VERSION:WEZTERM_PANE/u` so `wsl.exe` forwards the variable into WSL.
- Link 2 — `scripts/runtime/open-project-session.sh` seeds `tmux new-session -e WEZTERM_PANE=$WEZTERM_PANE` on create and `tmux set-environment` on reuse.
- Link 3 — `scripts/runtime/open-default-shell-session.sh` does the same for the default-workspace fallback session.
- Link 4 — `tmux.conf` sets `update-environment WEZTERM_PANE` as a last-resort copy on client attach.

Existing agent processes do **not** inherit env changes retroactively. To pick up `WEZTERM_PANE` after configuring the chain, the agent (or its hosting pane) has to restart into a shell that inherits the refreshed session env.

## Stale-entry recovery

- When an entry's `wezterm_pane_id` is empty, `attention-jump.sh` falls back to `tmux -S <socket> show-environment -t <session> WEZTERM_PANE` to recover the pane id from session env. `Alt+/` rows mark such entries with a trailing `no pane` suffix so the user sees up front which ones will go tmux-only if fallback fails.
- Ghost entries from WezTerm restarts (stale pane ids) drift out on the 30-minute TTL or can be wiped immediately via the `Alt+/` clear-all sentinel. Agents that resume with the same `session_id` self-heal their entry on the next hook fire.
- *Sticky / overflow inconsistency alerts.* When a sticky tab still *names* a session (or sticky `visible_set` still claims it) but the jump must project into `…`, or collision immediately fights that project back to browse, Lua emits `level="warn"` lines whose `message` starts with `inconsistent:`. Grep recipe and field table: [`tab-visibility.md`](./tab-visibility.md) *Consistency alerts*.
- *Jump resolves by `tmux_session` first, then the stored pane id.* When a session moves WezTerm panes **without** a hook fire — promotion out of the overflow tab (`Alt+t` / auto-promote), spawn-cap eviction respawn, workspace close+reopen — the entry's `wezterm_pane_id` goes stale. `attention.activate_in_gui` therefore resolves the live pane from the entry's `tmux_session` (via the unified pane→session map that `write_live_snapshot` rebuilds from live mux each tick) **before** trusting the stored `wezterm_pane_id`; the stored id is only the pre-first-snapshot fallback (and is used only when it still hosts the entry's session). Without this ordering, promoting a folded repo out of overflow made `Alt+/` / `Alt+k` land on whatever now occupied the old pane — a sibling tab or the overflow placeholder (`…`). All four call sites (`titles.lua` picker dispatch, `Alt+j` / `Alt+k` / `Alt+l` in `action_registry.lua`) pass the `tmux_session` hint. Coverage: `tests/lua-units/test_activate_in_gui_stale_pane.lua` ("session promoted out of the overflow tab"). Note: the recent-row path in the Go/bash picker already re-resolves the live `WEZTERM_PANE` via `tmux show-environment`; active rows rely on this Lua-side session-first resolution instead.
- *Paneless orphans (no jump target anywhere).* An agent hook that fires outside any managed WezTerm/tmux pane — e.g. an OpenClaw-spawned agent with neither `WEZTERM_PANE` nor `TMUX_PANE` in scope — produces an entry with **empty `tmux_session` AND empty `wezterm_pane_id`**. Such an entry can never be jumped (`Alt+k`) or focus-acked, so it used to accumulate as a phantom that the right-status counter *counted* while the `Alt+/` picker *filtered* — the badge said `✓ 5 done`, the overlay listed one, and `Alt+k` had nothing to jump to. Two aligned guards close this:
  - **Write side** (`emit.sh`): `running`/`waiting`/`done` upserts are skipped when both `WEZTERM_PANE` and the resolved tmux pane are empty (logged as `hook skipped: no wezterm/tmux pane`). The "WezTerm pane but no tmux" case is a supported non-tmux jump target and is *not* skipped; housekeeping statuses (`resolved`/`cleared`/`pane-evict`) still run.
  - **Read side** (`attention.lua`): the badge predicate `entry_has_live_target` no longer short-circuits an empty `tmux_session` to "treat as live". It falls through to the `wezterm_pane_id` check, so an entry with neither a live session nor a stored pane returns `false` — matching `entry_reachable` (the picker predicate). Badge counts and picker rows therefore agree on paneless orphans. Regression coverage: `tests/lua-units/test_picker_data.lua` ("paneless orphan … is not counted"). Any orphans already on disk stop being counted on the next `update-status` tick after the config reload and are physically removed by the 30-minute TTL prune (or `Alt+/` clear-all).
- *Claude fork / bg-pty without `TMUX` (Alt+/ `done ?`).* Claude Code `fork-session` / `bg-pty-host` children often inherit `WEZTERM_PANE` from the parent TUI but strip `TMUX`. Before 2026-10-12 that produced live `done` rows with empty `tmux_session`/`tmux_window`/`tmux_pane`; `compute_label` then rendered `?/?/?/<git_branch>` in Alt+/ (operators shorthand this as "done ?"). Mitigation, in order:
  1. **Write side recovery** (`lib/tmux-coords.sh` → `attention_recover_tmux_coords`): when `TMUX` is unset and `WEZTERM_PANE` is set, read `pane-session/<WEZTERM_PANE>.txt`, then pick a pane in that session whose `pane_current_path` matches `CLAUDE_PROJECT_DIR` / `CODEX_PROJECT_DIR` / `$PWD` (else the session's active / first pane). Logged as `tmux coords recovered from pane-session`.
  2. **Write side skip**: if recovery still leaves `tmux_pane` empty *and* the process tree has a Claude fork/bg argv token (`--fork-session`, `--bg-pty-host`, …), skip the upsert (`hook skipped: claude fork/bg without tmux coords`) — same spirit as `AGENT_ATTENTION_SKIP`.
  3. **Read side label fallback** (`attention.compute_label`): remaining empty-tmux rows prefer `wp:<id>/<leaf>` over `?/?/?/<leaf>` so Alt+/ stays human-readable.
  Repro evidence lived in sparse snapshots (`snapshots/<rev>-<digest>.json`) with `tmux_session=""` + `git_branch=dev/investigation` and `runtime.log` `inside_tmux="0"`.
- *Delegated / non-interactive agents (invariant).* Anything that is **not** your interactive TUI session must **not** write the human attention badge. That includes OpenClaw C3 ACP (Claude-ACP / Codex-ACP), `agent-collab` workers, adversarial-review / brainstorm headless, and CI `claude -p` / `codex exec`. Layers:
  - **Spawner** sets `AGENT_ATTENTION_SKIP=1` (aliases: `WEZTERM_ATTENTION_SKIP`, `TICKET_HEADLESS`, `OPENCLAW_ACP`) and clears `WEZTERM_PANE` / `TMUX` / `TMUX_PANE`. Claude headless also passes `--settings '{"disableAllHooks":true}'` (still loads project `AGENTS.md`, unlike `--bare`).
  - **OpenClaw ACP wrappers** (`~/.openclaw/acpx/*-wrapper.mjs`) are patched by `openclaw/scripts/patch-acpx-attention-skip.sh` (re-run after `@openclaw/acpx` regenerates them).
  - **Write side** (`emit.sh`): skip when any skip env is truthy, or when `OPENCLAW_ACPX_LEASE_ID` is set (`hook skipped: AGENT_ATTENTION_SKIP` / `OPENCLAW_ACPX_LEASE_ID`).

## Limitation: no signal for permission approval

This is a fundamental constraint of Claude Code's hook surface, not a bug in this pipeline. Re-discovered enough times that it has its own section.

**The constraint.** Per the [official Claude Code hook docs](https://code.claude.com/docs/en/hooks.md), the hook events around a permission-prompted tool call are:

| Event              | Fires when                                                         | Available payload                       |
|--------------------|--------------------------------------------------------------------|-----------------------------------------|
| `PreToolUse`       | Agent decides to call a tool — *once*, before any prompt or run    | `tool_name`, `tool_input`, `tool_use_id` |
| `Notification`     | Permission UI / elicitation dialog appears                         | `notification_type`, `message`          |
| **(user clicks Yes)** | **No hook fires.**                                              | —                                       |
| `PostToolUse`      | Tool **completes** (only fires if the tool actually ran)           | `tool_name`, `tool_input`, `tool_response`, `duration_ms` |

There is no field on `PreToolUse` indicating "this is firing post-approval", and there is no separate `PermissionApproved` (or similar) event. `PermissionRequest` exists as a way to *bypass* the prompt programmatically (`behavior: "allow"`), but it does not surface the user's manual decision.

**Consequence for this pipeline.** A permission-prompted Bash that the user approves goes:

```
PreToolUse (no-op, already running)
  → Notification(permission_prompt) → status=waiting, reason="Claude needs your permission to use Bash"
  → [user clicks Yes — no hook, status untouched]
  → [bash runs for N seconds/minutes — no hook, status still waiting]
  → PostToolUse → status=running (waiting cleared)
  → Stop → status=done
```

Net effect: **the badge stays on `⚠ waiting` for the entire tool-execution window after approval**, even though the user has acted and the agent is no longer blocked on user input. The `waiting` semantics are accurate in spirit (the agent *is* blocked, on tool completion rather than user input), but the displayed reason ("needs your permission to use Bash") becomes stale — it does not reflect that the user has already responded.

**Why this is correct (or at least, the best available).** Several alternative designs were considered and rejected:

- **Schedule a polled `tmux capture-pane` to detect when the prompt UI leaves the screen.** Brittle (TUI re-render races), expensive (a polling loop per waiting entry), and tightly couples this pipeline to the agent CLI's TUI strings. Out of scope.
- **Wrap the agent process and inject our own `running` emit on approve.** Requires shimming the agent CLI, which violates the boundary that `emit-agent-status.sh` is a pure observer of Claude's hook stream.
- **Drop `waiting` immediately on approval optimistically.** Cannot — there is no signal of approval to optimize against.
- **Auto-allow more tools via `PermissionRequest` hook.** Reduces the number of times this lag is observable, but does not eliminate the case where the user *does* see a manual prompt.

**What this means in practice.**

- **For the user**: with the prompt-watcher mitigation below, the badge flips to `⟳ running` within ~1 second of the prompt leaving the screen. If the badge still sits on `⚠ waiting` for more than a few seconds after you press Yes, capture the pane (`tmux capture-pane -t <pane> -p | tail -20`) to confirm the prompt is actually gone — focus going to the wrong pane on approval is the most common cause.
- **For implementers**: do *not* re-add a "PreToolUse → resolved flips waiting → running" claim. It has been added and removed multiple times — every revision rediscovers the constraint above. If you find evidence Claude Code has added an approval hook upstream, update the table at the top of this section, drop the prompt-watcher in `scripts/runtime/attention-prompt-watcher.sh`, and remove its spawn from `emit-agent-status.sh` in the same PR.

### Local mitigation: prompt-watcher

`scripts/runtime/attention-prompt-watcher.sh` closes the gap by sniffing pane content. When `emit-agent-status.sh` upserts a `waiting` entry from `Notification(permission_prompt)`, it forks the watcher (detached via `setsid` + `disown`); the watcher polls `tmux capture-pane -t <pane> -p` once per second and, when the Claude TUI's prompt anchor is no longer visible, flips `waiting → running` via `attention_state_transition_to_running`. The wezterm side picks up the change on its next 250 ms `update-status` tick — total user-visible lag is ≤ 1.25 s.

**Anchor.** Three regex alternatives, any one matching means the prompt is still up: `Esc to cancel` (leftmost footer item, present in every permission_prompt and elicitation dialog regardless of tool type — the primary anchor), `Tab to amend` (middle footer of bash permission_prompt; bash-only but kept for redundancy) and `Yes, and don.t ask again` (option #2 row of the default prompt shape — not always present; any prompt variant whose option #2 is a tool-specific allow row drops it, which is why the `Esc to cancel` primary matters). All three are *footer / option-list* strings that the TUI only emits inside the prompt itself — they never appear in conversational text, so the watcher is not fooled by chat content that happens to discuss permission prompts in plain English. (An earlier draft used `Do you want to proceed?` as the anchor; that was abandoned during smoke-testing when it false-positived on a Claude pane whose chat history contained that exact phrase from a meta-discussion.) We deliberately do *not* match the rotating thinking-word indicators (`✽ Finagling…`, `✶ Cogitating…`, …) or the `Running… (… · timeout …)` line, because (a) those rotate / can change wording, and (b) the prompt-anchor approach already covers ctrl+b ctrl+b background mode (the prompt vanishes the same way whether the bash is foreground or backgrounded).

**Anchor-seen baseline + consecutive-miss debounce.** A single failed anchor match does *not* flip. Two layers gate the transition: (1) the watcher tracks whether the anchor has ever been observed since spawn — until at least one capture matches, every miss is dropped silently because `Notification` fires before the TUI finishes painting the prompt footer, so an early miss is meaningless (we don't know if a prompt was even drawn yet); (2) once a baseline sighting exists, `CONSECUTIVE_MISS_THRESHOLD` (default 2) requires that many polls in a row to all miss the anchor before flipping, with any matching capture resetting the streak. This shape keeps post-approve detection fast (≈ 2 s after the user clicks Yes, gated only by debounce — no separate time-based startup grace) while filtering one-frame redraw artifacts. The earlier single-miss design false-flipped at `elapsed_s` as low as 0–10 s while the prompt was still on screen (62 % of watcher runs flipped — many before the user could plausibly have responded). The "approve faster than the TUI paints" edge case (would require resolving in < 1 s of `Notification` firing, before the modal is laid out) safely falls through to PostToolUse, equivalent to the upstream-only behaviour you'd see with `WEZTERM_ATTENTION_WATCHER_DISABLED=1`.

**Approve vs cancel.** Approve, answer, or a deny that leaves the agent mid-turn (Claude tries another tool) all flip to `running`. A cancel that ends the turn (Esc / Ctrl+C) does **not** fire `Stop` — Claude only appends a `[Request interrupted by user…]` user row — so the watcher reads the transcript tail first and upserts `done` when that row is the newest main-chain message (`scripts/runtime/agent-attention/lib/claude-interrupt.sh`, log `watcher flipped waiting to done reason=claude_user_interrupt`). Before 2026-12-02 the watcher assumed a trailing `Stop` and the session stuck on running until the next prompt. Regression: `tests/hook-units/test_attention_prompt_watcher_interrupt.sh`. A terminal Esc on a plain running turn (no prompt, so no watcher) is settled by the host at read time instead: a busy Claude entry whose newest main-chain row is that interrupt, timestamped no earlier than `turn_started`, shows idle in Web lists and the session page like a Web interrupt marker; `attention.json` and tmux / WezTerm badges stay `running` until the next hook (`native/wezdeck-host/claude_interrupt.go`, log `session_interrupt … source=transcript`, test `TestTerminalInterruptSettlesRunningClaudeTurn`). Since 2026-12-29 an open prompt gets the same two nets even when the watcher never matched an anchor: the watcher settles on an interrupt row newer than the `waiting` entry (`anchor_seen=0` in the log), and the host does so at read time (`from=waiting`, `TestInterruptSettlesWaitingClaudePrompt`). Before that a declined question stayed `waiting` with the watcher polling forever, and the Web page could neither interrupt nor send.

**Lifecycle / safety.** Each watcher:

- Holds a per-pane `flock` on `${XDG_RUNTIME_DIR:-/tmp}/wezterm-attention-watcher/<sha>.lock` so a second spawn for the same pane (sticky waiting, repeat permission_prompt) exits silently.
- Self-exits when status ≠ waiting (PostToolUse / Stop / TTL prune / `/clear` pane-evict / `Alt+/` clear-all all set this), the tmux pane is gone, or the 30-minute hard cap fires (matches attention TTL).
- Calls `attention_state_transition_to_running` which re-checks status under flock — a concurrent PostToolUse that lands first short-circuits cleanly. `running` is a no-op.

**Logging.** Each watcher writes one of these lines to the runtime log:

- `watcher started` — at spawn (with `poll_s` / `max_s` / pane coords)
- `watcher flipped waiting to running` — when the anchor disappears and the transition succeeds (with `elapsed_s` from spawn)
- `watcher flip noop` — anchor disappeared but the transition was a no-op (PostToolUse beat us)
- `watcher exit status changed` — entry left waiting via another path
- `watcher exit pane gone` — tmux pane no longer exists
- `watcher exit timeout` — 30-minute hard cap

Pair these with the `hook emitted agent status` lines from `emit-agent-status.sh` to reconstruct any specific waiting cycle.

**Tunables (env vars).**

- `WEZTERM_ATTENTION_WATCHER_DISABLED=1` — suppress watcher spawn entirely (falls back to the upstream-only behaviour: waiting persists until PostToolUse).
- `WEZTERM_ATTENTION_WATCHER_POLL_S=<int>` — poll interval, default `1`.
- `WEZTERM_ATTENTION_WATCHER_MISS_THRESHOLD=<int>` — consecutive missing-anchor polls needed before flipping, default `2`. Lower = faster but more false-flips on TUI redraw; higher = slower detection of real approve/cancel.
- `WEZTERM_ATTENTION_WATCHER_MAX_S=<int>` — hard cap, default `1800` (30 min).

**Failure modes.**

- *Claude TUI changes the prompt question wording.* Anchor stops matching → next poll flips to running prematurely (the prompt may still be up). A cancel does not fire `Stop`, so if the user actually cancelled the entry waits for the next prompt; otherwise the user pressing Yes a moment later is harmless because the entry is already running. Update `PROMPT_ANCHOR` in `attention-prompt-watcher.sh` and `Local mitigation: prompt-watcher` here in the same PR.
- *TUI scrolls the prompt above the visible region.* Currently impossible — Claude TUI always anchors the prompt to the bottom of the visible area, and `tmux capture-pane -p` (no `-S`) reads exactly that area. If a future TUI release scrolls prompts off-screen, switch to `-p -S -<N>` with a generous N (and document the trade-off).
- *Watcher process killed externally (OOM, manual kill).* The flock is released, no state transition happens, badge stays on waiting until PostToolUse. Same fallback behaviour as `WEZTERM_ATTENTION_WATCHER_DISABLED=1`.

## Performance

The Alt+/ popup is the hottest chord on this surface (50-100+ presses/day) and the entire popup hot path has its own performance contract, bench harness, and cross-FS routing rule. See [`performance.md`](./performance.md).

## Background running substate

After `Stop`, harness-registered **shell** background tasks keep the entry on
`status=running` with `running_kind=background` (same `●` counter; reason
prefix `bg·shell:`). Long-lived servers stay on `●` while outstanding; emit reconciles live tasks and demotes finished shells, at most once per
`WEZTERM_ATTENTION_BG_BUMP_MIN_MS` (60000) unless the entry changed; a prune that drops nothing skips the write. Not a fourth status.

| Provider | Open account | Stop gate | Clear |
| --- | --- | --- | --- |
| Claude | `PostToolUse` Bash `backgroundTaskId` (run_in_background or user-backgrounded) → sidecar | sidecar after reconcile of `/tmp/claude-*/…/tasks/<id>.output` | `UserPromptSubmit`; task output `[exited with code…]`; promote on tool wake |
| Grok | optional sidecar + `Stop.backgroundTasks[]` | merge Stop payload ∪ sidecar; default `type=shell` only | `Notification` `task_complete`; empty outstanding → `done` |
| Agy | native `Stop.fullyIdle` (`adapters/agy.sh`) | `fullyIdle=false` (or omitted + `NO_TOOL_CALL`) → `running_kind=background` with the tasks its transcript names (`lib/agy_bg_tasks.py`: `status: RUNNING` rows opened, `[Message]` rows closed; none named, e.g. subagents → plain `running`) + logs `agy stop deferred; not fullyIdle` (`bg_count`); other sessions' bumps skip agy entries; abnormal `terminationReason` (`ERROR`/`USER_CANCELED`/`MAX_*`) still lands `done` | next `Stop` with `fullyIdle=true` → `done` (`PreInvocation` / `PostToolUse` fast-path skip while already fresh `running`; override `WEZDECK_AGY_FASTPATH=0` / `WEZDECK_AGY_RUNNING_REFRESH_MS`). Subagents run in the parent's process and pane under their own id: hooks whose `parentConversationId` (or, as real payloads carry, `rootConversationId`) ≠ `conversationId` are dropped (SessionStart logs `agy subagent hook skipped`); emitting them ran pane-evict as if `/clear`, and the Web jumped to the subagent's chat (2026-12-19; the parent-only filter never fired until 2026-12-30) |
| Codex | unsupported (Stop stays `done`) | — | — |

Env: `WEZTERM_ATTENTION_BG_TYPES` (default `shell`; comma-list may add `monitor` / `subagent`); `WEZTERM_ATTENTION_CLAUDE_TASKS_ROOT` (default `/tmp`, test hook); `WEZTERM_ATTENTION_CLAUDE_SESSIONS_DIR` (default `~/.claude/sessions`, test hook). A live Claude Monitor does not hold the entry on `running`; the relay lists it for the web ([remote sessions](remote-sessions.md), `bg_live.go`). Sidecar: `<state>/agent-attention/bg-sidecar/<session_id>.json`. Lib: `scripts/runtime/agent-attention/lib/bg-outstanding.sh`.

**Stability (2026-09-29):** `UserPromptSubmit` reconciles sidecar (does not
wipe live tasks). Cross-session `bg_bump_alive_entries` will not demote to
`done` while Claude `status=shell` or still-open `tasks/*.output` remain;
false demotes use `done_kind=bg_finished` and Lua **skips focus-ack** for that
kind so `Alt+l` onto the pane cannot erase ●. Task outputs ending in
`[exited with code…]` or `[killed]` (TaskStop) count as finished; so does an
unmarked one no process holds (Linux `/proc`): long foreground Bash calls get
one that is never marked (2026-12-11, `lib/bg_task_outputs.py`). `/clear` rotates the session id but output stays under the process's first id, so `tasks/` of the current id and every `formerNames[].sessionId` (`~/.claude/sessions/<pid>.json`, `bg_claude_tasks_dirs`) are read; the current id alone kept 41 finished tasks as 后台仍在运行 (2026-12-11). A session the user named has no `formerNames` after `/clear`, so a registered task missing from those dirs is looked up by its task id in every session (2026-12-17). Routine `bg bump kept` is silent to avoid log floods;
state-change lines remain: `stop deferred to bg-running` (+ `bg_recover`),
`bg sidecar reconciled on prompt`, `bg bump recover shell/live` /
`bg bump demote skipped` / `bg bump demoted`, `focus ack skipped bg_finished`.
Demote/recover/hold also land a journal row with `op_detail=bg_bump_*` plus
`trigger_session_id` / `touched_session_ids` / `bg_bump_actions` so
`attention-forensics.sh --around HH:MM` can show which foreign pane cleared a
● (2026-10-20).

Probe (dry-run / schema):

```bash
scripts/dev/attention-bg-probe.sh
scripts/dev/attention-bg-probe.sh --grok-capture-help
scripts/dev/attention-bg-probe.sh --provider grok \
  --validate-grok-stop /path/to/stop-stdin.json
```

## Smoke test

`scripts/dev/test-agent-attention.sh` drives the real hook end-to-end and asserts state-file + OSC tick behaviour. See [`diagnostics.md#smoke-tests`](./diagnostics.md#smoke-tests) for subcommands.

Operator health (sparse / orphan mux that empties `live-panes.json` while hooks still emit): `scripts/dev/attention-health.sh` — also runs advisory on every `sync-runtime.sh`. Lua unit lock for the wipe: `tests/lua-units/test_attention_reachability.lua`. Snapshot warns (`sessions_map empty` / `refuse to clobber`) are throttled to 60s in `wezterm.log`.
