#!/usr/bin/env bash
# Canonical WSL-native runtime path constants.
#
# Mirrors the role of windows-runtime-paths-lib.sh on the WSL side:
# every script that reads or writes a WSL-native state / cache / log
# file should source this and use the exported constants instead of
# re-deriving the XDG_STATE_HOME + wezterm-runtime/{state,logs,bin}
# layout per script.
#
# Layout intentionally mirrors %LOCALAPPDATA%/wezterm-runtime/
# {state,logs,bin}/ on the Windows side, so a file's role in the
# system is recognizable regardless of which FS it lives on. The
# cross-FS routing rule (docs/performance.md) decides WHICH side a
# file belongs to; this convention decides WHERE inside that side.
#
#   ~/.local/state/wezterm-runtime/         ← WSL_RUNTIME_STATE_ROOT (XDG_STATE)
#     ├── state/                            ← WSL_RUNTIME_STATE_DIR  (durable state)
#     │   └── hotkey-usage.json             ← WSL_HOTKEY_USAGE_FILE
#     ├── logs/                             ← WSL_RUNTIME_LOGS_DIR
#     │   └── runtime.log                   ← WSL_RUNTIME_LOG_FILE
#     └── bin/                              ← WSL_RUNTIME_BIN_DIR (reserved; picker
#                                              binary lives in repo for now)
#
#   ~/.cache/wezterm-runtime/               ← WSL_RUNTIME_CACHE_ROOT (XDG_CACHE,
#                                              files here are safe to lose)
#     └── windows-paths.env                 ← WSL_WINDOWS_PATHS_CACHE_FILE
#
# Adding a new WSL-native file means:
#   1. Decide state vs cache (data loss tolerance, not size).
#   2. Add a `WSL_<NAME>_FILE` constant here.
#   3. Consumer sources this lib + uses the constant.

WSL_RUNTIME_STATE_ROOT="${XDG_STATE_HOME:-$HOME/.local/state}/wezterm-runtime"
WSL_RUNTIME_STATE_DIR="$WSL_RUNTIME_STATE_ROOT/state"
WSL_RUNTIME_LOGS_DIR="$WSL_RUNTIME_STATE_ROOT/logs"
WSL_RUNTIME_BIN_DIR="$WSL_RUNTIME_STATE_ROOT/bin"
WSL_RUNTIME_CACHE_ROOT="${XDG_CACHE_HOME:-$HOME/.cache}/wezterm-runtime"

WSL_RUNTIME_LOG_FILE="$WSL_RUNTIME_LOGS_DIR/runtime.log"
WSL_HOTKEY_USAGE_FILE="$WSL_RUNTIME_STATE_DIR/hotkey-usage.json"
# User-access ledger for Alt+g / Alt+x recency + worktree focus restore.
# Pure WSL bash writer/reader — stays on ext4 (see docs/performance.md).
WSL_ACCESS_LEDGER_FILE="$WSL_RUNTIME_STATE_DIR/access-ledger.json"
# Pane-bound agent session pins (worktree cwd + primary|secondary → session id).
# Survives tmux kill-server; WSL-only ext4. See agent-session-resolve.sh.
WSL_AGENT_SESSION_PINS_FILE="$WSL_RUNTIME_STATE_DIR/agent-session-pins.json"
# Managed tmux window inventory for cold WSL startup. Commands are resolved
# from current launcher configuration at restore time, never stored here.
WSL_TMUX_SESSIONS_FILE="$WSL_RUNTIME_STATE_DIR/tmux-sessions.json"
# Alt+x overflow menu base TSV — WSL-only consumer (bash menu + builder).
# Lives on ext4 so press-time reads avoid /mnt/c (~5× slower). Builder still
# reads items/stats from the Windows tab-stats dir for Lua co-consumers.
WSL_OVERFLOW_BASE_TSV="$WSL_RUNTIME_STATE_DIR/overflow-base.tsv"
# Human-handoff run store: agent propose → human `x` peek/run.
# WSL-only (ext4); not for agent self-exec. See docs/agent-run.md.
WSL_AGENT_RUN_DIR="$WSL_RUNTIME_STATE_DIR/agent-run"
WSL_AGENT_RUN_HEAD_FILE="$WSL_AGENT_RUN_DIR/HEAD.json"
WSL_AGENT_RUN_ENTRIES_DIR="$WSL_AGENT_RUN_DIR/entries"
WSL_AGENT_RUN_AUDIT_FILE="$WSL_RUNTIME_LOGS_DIR/agent-run.jsonl"
# Derived day timeline for workflow forensics (recomputable; see
# scripts/dev/workflow-timeline.sh). Not a writer hot path.
WSL_WORKFLOW_DIR="$WSL_RUNTIME_STATE_DIR/workflow"
# Agent-attention transition journal + sparse desensitized snapshots.
# WSL-native (ext4): writers are bash hooks; must not ride /mnt/c with
# attention.json. See docs/agent-attention.md (observability).
WSL_ATTENTION_JOURNAL_FILE="$WSL_RUNTIME_LOGS_DIR/attention-transitions.jsonl"
WSL_ATTENTION_SNAPSHOTS_DIR="$WSL_RUNTIME_STATE_DIR/agent-attention/snapshots"
# Host-side agent token output-rate collector (wezdeck-host otel).
# WSL-native (ext4): loopback OTLP receiver writes samples + rolling status.
WSL_AGENT_TOKEN_RATE_DIR="$WSL_RUNTIME_STATE_DIR/agent-token-rate"
WSL_AGENT_TOKEN_RATE_STATUS_FILE="$WSL_AGENT_TOKEN_RATE_DIR/status.json"
WSL_AGENT_TOKEN_RATE_LOG_FILE="$WSL_RUNTIME_LOGS_DIR/agent-token-rate.jsonl"
WSL_WINDOWS_PATHS_CACHE_FILE="$WSL_RUNTIME_CACHE_ROOT/windows-paths.env"
