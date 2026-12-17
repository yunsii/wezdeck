#!/usr/bin/env bash
# Background-task bookkeeping (scripts/runtime/agent-attention/lib/
# bg-outstanding.sh + bg_task_outputs.py): which Claude task outputs still
# run, and what the sidecar records. Split from test_lifecycle.sh, which keeps
# the hook-level bg cases (29–32).
#
# Drive: scripts/dev/test-lua-units.sh (or run this file directly).
set -u
unset WEZDECK_ATTENTION_STATE_PATH

guard_sandbox_paths() {
  local p="$1"
  if [[ -z "$p" || "$p" == /mnt/c/* ]]; then
    echo "SAFETY ABORT: sandbox path resolves to live state ($p)" >&2
    exit 99
  fi
}

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
. "$repo_root/scripts/runtime/posix-compat-lib.sh"
# shellcheck disable=SC1091
. "$repo_root/scripts/runtime/attention-state-lib.sh"
# shellcheck disable=SC1091
. "$repo_root/scripts/runtime/agent-attention/lib/bg-outstanding.sh"

pass=0
fail=0
assert_eq() {
  local label="$1" expected="$2" actual="$3"
  if [[ "$expected" == "$actual" ]]; then
    echo "  ✓ $label"; pass=$((pass+1))
  else
    echo "  ✗ $label"
    echo "    expected: $expected"
    echo "    actual:   $actual"
    fail=$((fail+1))
  fi
}

# Case 1 — an unmarked output nobody holds is finished: Claude Code opens an
# output for a long foreground Bash call too and never marks it, and one such
# file showed as 后台 1 个仍在运行 for twelve hours (2026-12-11).
sandbox="$(mktemp -d)"
guard_sandbox_paths "$sandbox/wezterm-runtime"
tdir="$sandbox/claude-1000/-home-u-proj/sid-fg/tasks"
mkdir -p "$tdir" "$sandbox/proc/4242/fd" \
  "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar"
printf '20:  cases: 197,\n' > "$tdir/fg.output"
printf 'serving on :3018\n' > "$tdir/run.output"
printf 'ok\n\n[exited with code 0]\n' > "$tdir/done.output"
# a fake /proc: process 4242 holds run.output open
ln -s "$(cd "$tdir" && pwd -P)/run.output" "$sandbox/proc/4242/fd/3"
# the sidecar sits beside the state file: pin it inside the sandbox
export WEZDECK_ATTENTION_STATE_PATH="$sandbox/wezterm-runtime/state/agent-attention/attention.json"
export WEZTERM_ATTENTION_CLAUDE_TASKS_ROOT="$sandbox"
export WEZTERM_ATTENTION_PROC_ROOT="$sandbox/proc"
assert_eq "live scan: only the held, unmarked output" '["run"]' \
  "$(bg_live_task_outputs_json sid-fg | jq -c 'map(.id)')"
assert_eq "entry filter drops the unheld foreground output, keeps a missing one" \
  '["not-yet","run"]' \
  "$(bg_collect_outstanding_rich sid-fg '' \
      '[{"id":"fg"},{"id":"run"},{"id":"not-yet"},{"id":"done"}]' | jq -c 'map(.id) | sort')"
bg_sidecar_write sid-fg \
  '{"tasks":{"fg":{"type":"shell","summary":"grep cases","ts":1},"run":{"type":"shell","summary":"vite preview","ts":1}}}'
assert_eq "sidecar reconcile drops the foreground output" '["run"]' \
  "$(bg_reconcile_claude_sidecar sid-fg | jq -c 'map(.id)')"
export WEZTERM_ATTENTION_PROC_ROOT="$sandbox/no-proc"
assert_eq "without /proc the marker alone decides" '["fg","run"]' \
  "$(bg_live_task_outputs_json sid-fg | jq -c 'map(.id)')"
unset WEZTERM_ATTENTION_PROC_ROOT WEZTERM_ATTENTION_CLAUDE_TASKS_ROOT WEZDECK_ATTENTION_STATE_PATH
rm -rf "$sandbox"

# Case 2 — the sidecar records a background Bash by its real id. Until
# 2026-12-11 the type check never matched (unterminated last line), so the
# sidecar stayed empty while the hook logged "bg sidecar opened from tool".
sandbox="$(mktemp -d)"
guard_sandbox_paths "$sandbox/wezterm-runtime"
tdir="$sandbox/claude-1000/-home-u-proj/sid-bg/tasks"
mkdir -p "$tdir" "$sandbox/proc/77/fd"
export WEZDECK_ATTENTION_STATE_PATH="$sandbox/wezterm-runtime/state/agent-attention/attention.json"
export WEZTERM_ATTENTION_CLAUDE_TASKS_ROOT="$sandbox"
export WEZTERM_ATTENTION_PROC_ROOT="$sandbox/proc"
bg_type_allowed shell && r=0 || r=1
assert_eq "default type list allows shell" 0 "$r"
WEZTERM_ATTENTION_BG_TYPES="shell, Monitor" bg_type_allowed monitor && r=0 || r=1
assert_eq "listed last type is allowed" 0 "$r"
bg_type_allowed subagent && r=0 || r=1
assert_eq "unlisted type stays out" 1 "$r"
pre='{"tool_name":"Bash","tool_input":{"command":"sleep 30","run_in_background":true}}'
post='{"tool_name":"Bash","tool_input":{"command":"sleep 30","run_in_background":true},"tool_response":{"backgroundTaskId":"bgreal"}}'
fg='{"tool_name":"Bash","tool_input":{"command":"grep -n cases x"},"tool_response":{"stdout":"20: cases"}}'
bg_track_from_tool_payload sid-bg "$pre" && r=0 || r=1
assert_eq "PreToolUse (no id yet) records nothing" '1 []' "$r $(bg_sidecar_list_json sid-bg | jq -c 'map(.id)')"
bg_track_from_tool_payload sid-bg "$fg" && r=0 || r=1
assert_eq "foreground Bash records nothing" '1 []' "$r $(bg_sidecar_list_json sid-bg | jq -c 'map(.id)')"
bg_track_from_tool_payload sid-bg "$post" && r=0 || r=1
assert_eq "PostToolUse records the real id" '0 ["bgreal"]' "$r $(bg_sidecar_list_json sid-bg | jq -c 'map(.id)')"
printf 'tick\n' > "$tdir/bgreal.output"
ln -s "$(cd "$tdir" && pwd -P)/bgreal.output" "$sandbox/proc/77/fd/1"
assert_eq "running task stays after reconcile" '["bgreal"]' \
  "$(bg_reconcile_claude_sidecar sid-bg | jq -c 'map(.id)')"
rm "$sandbox/proc/77/fd/1"
printf '\n[exited with code 0]\n' >> "$tdir/bgreal.output"
assert_eq "finished task leaves the sidecar" '[]' \
  "$(bg_reconcile_claude_sidecar sid-bg | jq -c 'map(.id)')"
unset WEZTERM_ATTENTION_PROC_ROOT WEZTERM_ATTENTION_CLAUDE_TASKS_ROOT WEZDECK_ATTENTION_STATE_PATH
rm -rf "$sandbox"

# Case — /clear rotates the session id, but Claude keeps writing task output
# under the id it started with (sessions/<pid>.json formerNames). Looking at
# the current id only kept 41 finished tasks as 仍在运行 (2026-12-11).
sandbox="$(mktemp -d)"
guard_sandbox_paths "$sandbox/wezterm-runtime"
old="$sandbox/claude-1000/-home-u-proj/sid-first/tasks"
mkdir -p "$old" "$sandbox/claude-1000/-home-u-proj/sid-now" "$sandbox/proc/9/fd" \
  "$sandbox/sessions" "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar"
printf 'ok\n[exited with code 0]\n' > "$old/t-done.output"
printf 'bye\n[killed]\n' > "$old/t-killed.output"
printf 'tick\n' > "$old/t-live.output"
printf 'stale\n' > "$old/t-unheld.output"
ln -s "$(cd "$old" && pwd -P)/t-live.output" "$sandbox/proc/9/fd/1"
printf '%s\n' '{"pid":1,"sessionId":"sid-now","formerNames":[{"name":"a","sessionId":"sid-mid"},{"name":"b","sessionId":"sid-first"}]}' \
  > "$sandbox/sessions/1.json"
# another process that lists sid-now as former must not lend its ids
printf '%s\n' '{"pid":2,"sessionId":"sid-other","formerNames":[{"name":"c","sessionId":"sid-now"}]}' \
  > "$sandbox/sessions/2.json"
export WEZDECK_ATTENTION_STATE_PATH="$sandbox/wezterm-runtime/state/agent-attention/attention.json"
export WEZTERM_ATTENTION_CLAUDE_TASKS_ROOT="$sandbox"
export WEZTERM_ATTENTION_CLAUDE_SESSIONS_DIR="$sandbox/sessions"
export WEZTERM_ATTENTION_PROC_ROOT="$sandbox/proc"
assert_eq "session ids: current, then formerNames" \
  "sid-now sid-mid sid-first" "$(bg_claude_session_ids sid-now | xargs)"
assert_eq "tasks dirs: the first id's dir" "$old" "$(bg_claude_tasks_dirs sid-now)"
assert_eq "no sessions file: current id only" "sid-x" "$(bg_claude_session_ids sid-x | xargs)"
entry='[{"id":"t-done"},{"id":"t-killed"},{"id":"t-live"},{"id":"t-unheld"}]'
assert_eq "rotated id: finished entry tasks drop, the running one stays" '["t-live"]' \
  "$(bg_collect_outstanding_rich sid-now "" "$entry" | jq -c 'map(.id)')"
assert_eq "rotated id: live scan reads the first id's dir" '["t-live"]' \
  "$(bg_live_task_outputs_json sid-now | jq -c 'map(.id)')"
bg_sidecar_add sid-now t-done shell x
bg_sidecar_add sid-now t-live shell y
assert_eq "rotated id: sidecar reconcile drops the finished one" '["t-live"]' \
  "$(bg_reconcile_claude_sidecar sid-now | jq -c 'map(.id)')"
# A session the user named keeps its name over /clear, and Claude then writes no
# formerNames: the task stopped by TaskStop stayed 仍在运行 (2026-12-17). The
# output is found by the task's own id instead.
printf '%s\n' '{"pid":3,"sessionId":"sid-named","nameSource":"user"}' > "$sandbox/sessions/3.json"
entry='[{"id":"t-done"},{"id":"t-killed"},{"id":"t-live"},{"id":"t-unheld"},{"id":"t-new"}]'
assert_eq "no formerNames: finished entry tasks drop, running and not-yet-written stay" \
  '["t-live","t-new"]' \
  "$(bg_collect_outstanding_rich sid-named "" "$entry" | jq -c 'map(.id)')"
bg_sidecar_add sid-named t-killed shell x
bg_sidecar_add sid-named t-live shell y
assert_eq "no formerNames: sidecar reconcile drops the killed one" '["t-live"]' \
  "$(bg_reconcile_claude_sidecar sid-named | jq -c 'map(.id)')"
mkdir -p "$sandbox/claude-1000/-home-u-proj/sid-named/tasks"
assert_eq "no formerNames, own tasks dir present: same verdict" '["t-live","t-new"]' \
  "$(bg_collect_outstanding_rich sid-named "" "$entry" | jq -c 'map(.id)')"
unset WEZTERM_ATTENTION_PROC_ROOT WEZTERM_ATTENTION_CLAUDE_TASKS_ROOT \
  WEZTERM_ATTENTION_CLAUDE_SESSIONS_DIR WEZDECK_ATTENTION_STATE_PATH
rm -rf "$sandbox"

echo
if (( fail > 0 )); then
  echo "$pass passed, $fail failed"
  exit 1
fi
echo "$pass passed, $fail failed"
