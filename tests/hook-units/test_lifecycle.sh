#!/usr/bin/env bash
# Full-lifecycle coverage for attention state transitions. Sister to
# tests/hook-units/test_focus_skip_upsert.sh (focus-skip path) and
# tests/hook-units/test_pane_scoped_eviction.sh (pane-scoped eviction
# key). This suite exercises every status transition documented in
# docs/agent-attention.md "Hook → status map" against the hook layer
# and the lib helpers, and asserts the recent[] cap / TTL bookkeeping.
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
# date +%s%3N fixtures on macOS
. "$repo_root/scripts/runtime/posix-compat-lib.sh"
hook="$repo_root/scripts/claude-hooks/emit-agent-status.sh"
lib="$repo_root/scripts/runtime/attention-state-lib.sh"

pass=0
fail=0

# Run the hook with a per-test sandbox. Mocks tmux so the hook reads
# our supplied (socket, session, window, pane) instead of whatever
# host tmux session this test runs inside.
run_hook_in_sandbox() {
  local sandbox="$1" status="$2" notification_type="$3"
  local wezterm_pane="$4" tmux_socket="$5" tmux_session="$6" tmux_pane="$7"
  local tmux_window="${TMUX_WINDOW_OVERRIDE:-@1}"

  guard_sandbox_paths "$sandbox/wezterm-runtime"
  mkdir -p "$sandbox/wezterm-runtime/state/agent-attention" "$sandbox/bin"
  cat > "$sandbox/bin/tmux" <<TMUX_EOF
#!/usr/bin/env bash
case "\${1:-}" in
  display-message)
    fmt=""; want_fmt=0
    for arg in "\$@"; do
      if (( want_fmt == 1 )); then fmt="\$arg"; want_fmt=0
      elif [[ "\$arg" == "-F" ]]; then want_fmt=1
      fi
    done
    out="\$fmt"
    out="\${out//#\\{socket_path\\}/${tmux_socket}}"
    out="\${out//#\\{session_name\\}/${tmux_session}}"
    out="\${out//#\\{window_id\\}/${tmux_window}}"
    out="\${out//#\\{pane_id\\}/${tmux_pane}}"
    out="\${out//#\\{pane_current_path\\}/\$HOME}"
    printf '%s\n' "\$out"
    ;;
  *) exit 0 ;;
esac
TMUX_EOF
  chmod +x "$sandbox/bin/tmux"

  env \
    HOME="$HOME" USER="$USER" SHELL="$SHELL" LANG="${LANG:-C}" \
    PATH="$sandbox/bin:$PATH" \
    TMUX="dummy" \
    WINDOWS_RUNTIME_STATE_WSL="$sandbox/wezterm-runtime" \
    WEZDECK_ATTENTION_STATE_PATH="$sandbox/wezterm-runtime/state/agent-attention/attention.json" \
    WINDOWS_LOCALAPPDATA_WSL="$sandbox" \
    WINDOWS_USERPROFILE_WSL="$sandbox" \
    WEZTERM_NO_PATH_CACHE=1 \
    WEZTERM_PANE="$wezterm_pane" \
    TMUX_PANE="$tmux_pane" \
    NOTIFICATION_TYPE="$notification_type" \
    bash "$hook" "$status" <<<"${MOCK_HOOK_STDIN:-}" >/dev/null 2>&1 || true
}

# Direct lib invocation — used for transitions the hook layer wraps
# (transition_to_running, prune, evict_session, etc.) so each branch
# can be exercised without first staging full hook env.
run_in_sandbox_lib() {
  local sandbox="$1"; shift
  guard_sandbox_paths "$sandbox/wezterm-runtime"
  mkdir -p "$sandbox/wezterm-runtime/state/agent-attention"
  env \
    HOME="$sandbox" XDG_STATE_HOME="$sandbox/.local/state" \
    WINDOWS_RUNTIME_STATE_WSL="$sandbox/wezterm-runtime" \
    WEZDECK_ATTENTION_STATE_PATH="$sandbox/wezterm-runtime/state/agent-attention/attention.json" \
    WINDOWS_LOCALAPPDATA_WSL="$sandbox" \
    WINDOWS_USERPROFILE_WSL="$sandbox" \
    WEZTERM_NO_PATH_CACHE=1 \
    bash -c '. "$1"; shift; "$@"' _ "$lib" "$@"
}

state_file_in() {
  printf '%s/wezterm-runtime/state/agent-attention/attention.json' "$1"
}

seed_state() {
  local sandbox="$1" payload="$2"
  guard_sandbox_paths "$sandbox/wezterm-runtime"
  mkdir -p "$sandbox/wezterm-runtime/state/agent-attention"
  printf '%s\n' "$payload" \
    > "$sandbox/wezterm-runtime/state/agent-attention/attention.json"
}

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

# Read a single field from entries[<sid>]. Returns "" when missing.
field_for() {
  local sandbox="$1" sid="$2" field="$3"
  jq -r --arg s "$sid" --arg f "$field" \
    '.entries[$s][$f] // ""' "$(state_file_in "$sandbox")" 2>/dev/null \
    || printf ''
}

recent_count_for_sid() {
  local sandbox="$1" sid="$2"
  jq --arg s "$sid" '[.recent // [] | .[] | select(.session_id == $s)] | length' \
    "$(state_file_in "$sandbox")" 2>/dev/null || printf 0
}

socket="/tmp/tmux-1000/default"
session="wezterm_test_x_aaaaaaaaaa"

# Seeded entries need a fresh ts so the hook's `attention_state_prune
# 1800000` (30 min TTL) does not archive them out from under the
# transition we are testing.
existing_ts="$(date +%s%3N)"

echo "▸ entries lifecycle: UserPromptSubmit / Stop / Notification"

# Case 1 — UserPromptSubmit on a fresh sandbox creates a running entry.
sandbox="$(mktemp -d)"
MOCK_HOOK_STDIN='{"session_id":"sid-life-1","prompt":"hello world\nsecond line"}' \
  run_hook_in_sandbox "$sandbox" "running" "" "1" "$socket" "$session" "%5"
assert_eq "UserPromptSubmit upserts running" "running" "$(field_for "$sandbox" "sid-life-1" "status")"
assert_eq "reason captures prompt's first line" "hello world" "$(field_for "$sandbox" "sid-life-1" "reason")"
rm -rf "$sandbox"

# Case 2 — Notification permission_prompt → waiting.
sandbox="$(mktemp -d)"
MOCK_HOOK_STDIN='{"session_id":"sid-life-2","message":"needs permission to use Bash"}' \
  run_hook_in_sandbox "$sandbox" "waiting" "permission_prompt" "1" "$socket" "$session" "%5"
assert_eq "permission_prompt → waiting" "waiting" "$(field_for "$sandbox" "sid-life-2" "status")"
rm -rf "$sandbox"

# Case 3 — Notification idle_prompt is ignored (does not flip running → waiting).
# notification_type travels through stdin JSON, not env, so it has to be
# in the MOCK_HOOK_STDIN payload to actually exercise the branch.
sandbox="$(mktemp -d)"
MOCK_HOOK_STDIN='{"session_id":"sid-life-3","prompt":"first"}' \
  run_hook_in_sandbox "$sandbox" "running" "" "1" "$socket" "$session" "%5"
MOCK_HOOK_STDIN='{"session_id":"sid-life-3","notification_type":"idle_prompt"}' \
  run_hook_in_sandbox "$sandbox" "waiting" "idle_prompt" "1" "$socket" "$session" "%5"
assert_eq "idle_prompt does not touch state" "running" "$(field_for "$sandbox" "sid-life-3" "status")"
rm -rf "$sandbox"

# Case 4 — Notification auth_success is ignored.
sandbox="$(mktemp -d)"
MOCK_HOOK_STDIN='{"session_id":"sid-life-4","prompt":"first"}' \
  run_hook_in_sandbox "$sandbox" "running" "" "1" "$socket" "$session" "%5"
MOCK_HOOK_STDIN='{"session_id":"sid-life-4","notification_type":"auth_success"}' \
  run_hook_in_sandbox "$sandbox" "waiting" "auth_success" "1" "$socket" "$session" "%5"
assert_eq "auth_success does not touch state" "running" "$(field_for "$sandbox" "sid-life-4" "status")"
rm -rf "$sandbox"

# Case 5 — Stop → done (user not focused on this pane, so focus-skip
# does not eat the upsert; we drive that by leaving the focus file
# absent so the wezterm-side check fails closed).
sandbox="$(mktemp -d)"
MOCK_HOOK_STDIN='{"session_id":"sid-life-5","prompt":"first"}' \
  run_hook_in_sandbox "$sandbox" "running" "" "9" "$socket" "$session" "%5"
MOCK_HOOK_STDIN='{"session_id":"sid-life-5","stop_reason":"finished"}' \
  run_hook_in_sandbox "$sandbox" "done" "" "9" "$socket" "$session" "%5"
assert_eq "Stop flips running → done" "done" "$(field_for "$sandbox" "sid-life-5" "status")"
assert_eq "Stop's reason is captured" "finished" "$(field_for "$sandbox" "sid-life-5" "reason")"
rm -rf "$sandbox"

echo
echo "▸ resolved transitions (PreToolUse / PostToolUse)"

# Case 6 — waiting → running via resolved (PostToolUse after permission).
# Legacy rows without waiting_kind still flip (permission-shaped default).
sandbox="$(mktemp -d)"
seed_state "$sandbox" '{
  "version":1,
  "entries":{
    "sid-life-6":{"session_id":"sid-life-6","wezterm_pane_id":"1","tmux_socket":"'"$socket"'","tmux_session":"'"$session"'","tmux_window":"@1","tmux_pane":"%5","status":"waiting","reason":"perm","ts":'"$(date +%s%3N)"'}
  },
  "recent":[]
}'
MOCK_HOOK_STDIN='{"session_id":"sid-life-6"}' \
  run_hook_in_sandbox "$sandbox" "resolved" "" "1" "$socket" "$session" "%5"
assert_eq "resolved flips waiting → running" "running" "$(field_for "$sandbox" "sid-life-6" "status")"
assert_eq "resolved clears the stale reason" "" "$(field_for "$sandbox" "sid-life-6" "reason")"
rm -rf "$sandbox"

# Case 6b — permission_prompt waiting_kind still clears via resolved.
sandbox="$(mktemp -d)"
seed_state "$sandbox" '{
  "version":1,
  "entries":{
    "sid-life-6b":{"session_id":"sid-life-6b","wezterm_pane_id":"1","tmux_socket":"'"$socket"'","tmux_session":"'"$session"'","tmux_window":"@1","tmux_pane":"%5","status":"waiting","waiting_kind":"permission_prompt","reason":"perm","ts":'"$(date +%s%3N)"'}
  },
  "recent":[]
}'
MOCK_HOOK_STDIN='{"session_id":"sid-life-6b"}' \
  run_hook_in_sandbox "$sandbox" "resolved" "" "1" "$socket" "$session" "%5"
assert_eq "resolved flips permission_prompt waiting → running" "running" "$(field_for "$sandbox" "sid-life-6b" "status")"
rm -rf "$sandbox"

# Case 6c — elicitation_dialog waiting is sticky against PostToolUse
# (Grok Ask fires PostToolUse while the dialog is still on screen).
sandbox="$(mktemp -d)"
seed_state "$sandbox" '{
  "version":1,
  "entries":{
    "sid-life-6c":{"session_id":"sid-life-6c","wezterm_pane_id":"1","tmux_socket":"'"$socket"'","tmux_session":"'"$session"'","tmux_window":"@1","tmux_pane":"%5","status":"waiting","waiting_kind":"elicitation_dialog","reason":"ask","ts":'"$(date +%s%3N)"'}
  },
  "recent":[]
}'
MOCK_HOOK_STDIN='{"session_id":"sid-life-6c"}' \
  run_hook_in_sandbox "$sandbox" "resolved" "" "1" "$socket" "$session" "%5"
assert_eq "resolved does NOT clear elicitation_dialog waiting" "waiting" "$(field_for "$sandbox" "sid-life-6c" "status")"
assert_eq "elicitation waiting_kind preserved after resolved" "elicitation_dialog" "$(field_for "$sandbox" "sid-life-6c" "waiting_kind")"
# Watcher path: force=1 must clear it.
run_in_sandbox_lib "$sandbox" attention_state_transition_to_running \
  "sid-life-6c" "1" "$socket" "$session" "@1" "%5" "" "1"
assert_eq "force=1 clears elicitation_dialog waiting" "running" "$(field_for "$sandbox" "sid-life-6c" "status")"
assert_eq "force=1 drops waiting_kind" "" "$(field_for "$sandbox" "sid-life-6c" "waiting_kind")"
rm -rf "$sandbox"

# Case 7 — done → running via resolved (Monitor wake-up).
sandbox="$(mktemp -d)"
seed_state "$sandbox" '{
  "version":1,
  "entries":{
    "sid-life-7":{"session_id":"sid-life-7","wezterm_pane_id":"1","tmux_socket":"'"$socket"'","tmux_session":"'"$session"'","tmux_window":"@1","tmux_pane":"%5","status":"done","reason":"task done","ts":'"$(date +%s%3N)"'}
  },
  "recent":[]
}'
MOCK_HOOK_STDIN='{"session_id":"sid-life-7"}' \
  run_hook_in_sandbox "$sandbox" "resolved" "" "1" "$socket" "$session" "%5"
assert_eq "resolved flips done → running (Monitor wake-up)" "running" "$(field_for "$sandbox" "sid-life-7" "status")"
rm -rf "$sandbox"

# Case 8 — missing entry: resolved upserts a fresh running.
sandbox="$(mktemp -d)"
MOCK_HOOK_STDIN='{"session_id":"sid-life-8"}' \
  run_hook_in_sandbox "$sandbox" "resolved" "" "1" "$socket" "$session" "%5"
assert_eq "resolved on missing entry upserts running" "running" "$(field_for "$sandbox" "sid-life-8" "status")"
rm -rf "$sandbox"

# Case 9 — running entry: resolved is a no-op (does not bump ts/reason).
sandbox="$(mktemp -d)"
seed_state "$sandbox" '{
  "version":1,
  "entries":{
    "sid-life-9":{"session_id":"sid-life-9","wezterm_pane_id":"1","tmux_socket":"'"$socket"'","tmux_session":"'"$session"'","tmux_window":"@1","tmux_pane":"%5","status":"running","reason":"existing","ts":'"$existing_ts"'}
  },
  "recent":[]
}'
MOCK_HOOK_STDIN='{"session_id":"sid-life-9"}' \
  run_hook_in_sandbox "$sandbox" "resolved" "" "1" "$socket" "$session" "%5"
assert_eq "resolved on running keeps reason intact (no-op)" "existing" "$(field_for "$sandbox" "sid-life-9" "reason")"
assert_eq "resolved on running keeps ts intact (no-op)" "$existing_ts" "$(field_for "$sandbox" "sid-life-9" "ts")"
# Hot path: nothing to prune, nothing to transition → the state file is not
# rewritten at all (seed has no rev; any write would stamp rev=1).
assert_eq "resolved on running does not write state (rev untouched)" "none" \
  "$(jq -r '.rev // "none"' "$(state_file_in "$sandbox")")"
rm -rf "$sandbox"

echo
echo "▸ waiting is sticky"

# Case 10 — second waiting on an existing waiting must NOT bump ts/reason.
# Earlier code rewrote the entry on every waiting hook so a second
# permission_prompt mid-turn re-set the TTL clock and overwrote the
# original prompt-anchor reason.
sandbox="$(mktemp -d)"
seed_state "$sandbox" '{
  "version":1,
  "entries":{
    "sid-life-10":{"session_id":"sid-life-10","wezterm_pane_id":"1","tmux_socket":"'"$socket"'","tmux_session":"'"$session"'","tmux_window":"@1","tmux_pane":"%5","status":"waiting","reason":"original perm","ts":'"$existing_ts"'}
  },
  "recent":[]
}'
MOCK_HOOK_STDIN='{"session_id":"sid-life-10","message":"second perm","notification_type":"permission_prompt"}' \
  run_hook_in_sandbox "$sandbox" "waiting" "permission_prompt" "1" "$socket" "$session" "%5"
assert_eq "second waiting keeps original reason" "original perm" "$(field_for "$sandbox" "sid-life-10" "reason")"
assert_eq "second waiting keeps original ts" "$existing_ts" "$(field_for "$sandbox" "sid-life-10" "ts")"
rm -rf "$sandbox"

echo
echo "▸ persistent state (no TTL expiration)"

# Case 11 — aged entries (>30 min / >24 h) persist across prune; no-op prune
# must not rewrite the file or bump rev.
sandbox="$(mktemp -d)"
old_ts=$(( $(date +%s%3N) - 90000000 ))     # > 24 h in the past
fresh_ts=$(( $(date +%s%3N) - 60000 ))      # 1 min ago
seed_state "$sandbox" '{
  "version":1,
  "entries":{
    "sid-old-running":{"session_id":"sid-old-running","wezterm_pane_id":"1","tmux_socket":"'"$socket"'","tmux_session":"'"$session"'","tmux_window":"@1","tmux_pane":"%5","status":"running","reason":"old","ts":'"$old_ts"'},
    "sid-old-done":{"session_id":"sid-old-done","wezterm_pane_id":"1","tmux_socket":"'"$socket"'","tmux_session":"'"$session"'","tmux_window":"@1","tmux_pane":"%6","status":"done","reason":"finished","ts":'"$old_ts"'},
    "sid-fresh":{"session_id":"sid-fresh","wezterm_pane_id":"1","tmux_socket":"'"$socket"'","tmux_session":"'"$session"'","tmux_window":"@1","tmux_pane":"%7","status":"running","reason":"new","ts":'"$fresh_ts"'}
  },
  "recent":[]
}'
rev_before_prune="$(jq -r '.rev // 0' "$(state_file_in "$sandbox")")"
alive_all='{"'"$socket"'": ["%5", "%6", "%7"]}'
run_in_sandbox_lib "$sandbox" attention_state_prune "$alive_all"
assert_eq "24h running entry persists" "running" "$(field_for "$sandbox" "sid-old-running" "status")"
assert_eq "24h done entry persists" "done" "$(field_for "$sandbox" "sid-old-done" "status")"
assert_eq "fresh entry kept" "running" "$(field_for "$sandbox" "sid-fresh" "status")"
assert_eq "aged entries not archived to recent" "0" "$(recent_count_for_sid "$sandbox" "sid-old-running")"
assert_eq "no-op prune does not bump rev" "$rev_before_prune" \
  "$(jq -r '.rev // 0' "$(state_file_in "$sandbox")")"
# Legacy 2-arg call (`<ttl_ms> <alive_json>`) must also keep aged alive panes.
run_in_sandbox_lib "$sandbox" attention_state_prune 600000 "$alive_all"
assert_eq "legacy 2-arg prune still persists aged alive entry" "running" "$(field_for "$sandbox" "sid-old-running" "status")"
rm -rf "$sandbox"

echo
echo "▸ reachability prune"

# Case 12 — alive map shows pane %5 alive on socket; pane %6 missing →
# entry on %6 is archived, entry on %5 kept.
sandbox="$(mktemp -d)"
fresh_ts=$(( $(date +%s%3N) - 60000 ))
seed_state "$sandbox" '{
  "version":1,
  "entries":{
    "sid-alive":{"session_id":"sid-alive","wezterm_pane_id":"1","tmux_socket":"'"$socket"'","tmux_session":"'"$session"'","tmux_window":"@1","tmux_pane":"%5","status":"running","reason":"alive","ts":'"$fresh_ts"'},
    "sid-dead":{"session_id":"sid-dead","wezterm_pane_id":"1","tmux_socket":"'"$socket"'","tmux_session":"'"$session"'","tmux_window":"@1","tmux_pane":"%6","status":"running","reason":"dead","ts":'"$fresh_ts"'}
  },
  "recent":[]
}'
alive='{"'"$socket"'": ["%5"]}'
run_in_sandbox_lib "$sandbox" attention_state_prune "$alive"
assert_eq "alive pane kept" "running" "$(field_for "$sandbox" "sid-alive" "status")"
assert_eq "dead pane archived from entries[]" "" "$(field_for "$sandbox" "sid-dead" "status")"
assert_eq "dead pane lands in recent[]" "1" "$(recent_count_for_sid "$sandbox" "sid-dead")"
rev_after_dead="$(jq -r '.rev // 0' "$(state_file_in "$sandbox")")"
run_in_sandbox_lib "$sandbox" attention_state_prune "$alive"
assert_eq "repeat reachability prune is no-op" "$rev_after_dead" \
  "$(jq -r '.rev // 0' "$(state_file_in "$sandbox")")"
rm -rf "$sandbox"

# Case 13 — socket NOT in alive map (e.g. tmux server unreachable):
# entries on it must be kept, not archived. Conservative — we only
# archive on positive evidence of pane death.
sandbox="$(mktemp -d)"
fresh_ts=$(( $(date +%s%3N) - 60000 ))
seed_state "$sandbox" '{
  "version":1,
  "entries":{
    "sid-unknown":{"session_id":"sid-unknown","wezterm_pane_id":"1","tmux_socket":"/tmp/some/other-socket","tmux_session":"'"$session"'","tmux_window":"@1","tmux_pane":"%5","status":"running","reason":"unknown","ts":'"$fresh_ts"'}
  },
  "recent":[]
}'
alive='{"'"$socket"'": ["%5"]}'    # other-socket NOT in map
run_in_sandbox_lib "$sandbox" attention_state_prune "$alive"
assert_eq "unknown-socket entry kept (no false-positive archive)" "running" "$(field_for "$sandbox" "sid-unknown" "status")"
rm -rf "$sandbox"

# Case 14 — empty alive map ({}) skips the reachability sweep entirely.
sandbox="$(mktemp -d)"
fresh_ts=$(( $(date +%s%3N) - 60000 ))
seed_state "$sandbox" '{
  "version":1,
  "entries":{
    "sid-keep":{"session_id":"sid-keep","wezterm_pane_id":"1","tmux_socket":"'"$socket"'","tmux_session":"'"$session"'","tmux_window":"@1","tmux_pane":"%5","status":"running","reason":"keep","ts":'"$fresh_ts"'}
  },
  "recent":[]
}'
run_in_sandbox_lib "$sandbox" attention_state_prune '{}'
assert_eq "empty alive map: no reachability sweep" "running" "$(field_for "$sandbox" "sid-keep" "status")"
rm -rf "$sandbox"

# Case 15 — entry without tmux coords (non-tmux context): reachability
# sweep must NOT touch it, regardless of alive map content.
sandbox="$(mktemp -d)"
fresh_ts=$(( $(date +%s%3N) - 60000 ))
seed_state "$sandbox" '{
  "version":1,
  "entries":{
    "sid-no-tmux":{"session_id":"sid-no-tmux","wezterm_pane_id":"1","tmux_socket":"","tmux_session":"","tmux_window":"","tmux_pane":"","status":"running","reason":"no tmux","ts":'"$fresh_ts"'}
  },
  "recent":[]
}'
alive='{"'"$socket"'": ["%5"]}'
run_in_sandbox_lib "$sandbox" attention_state_prune "$alive"
assert_eq "no-tmux entry kept by reachability sweep" "running" "$(field_for "$sandbox" "sid-no-tmux" "status")"
rm -rf "$sandbox"

echo
echo "▸ recent[] cap and TTL"

# Case 16 — recent[] is capped at ATTENTION_RECENT_CAP=50; pushing a
# 51st archive overwrites the oldest. Use distinct (socket, session,
# pane) tuples per archive so the dedup key doesn't collapse them.
sandbox="$(mktemp -d)"
seed_state "$sandbox" '{"version":1,"entries":{},"recent":[]}'
# Use lib's evict_session helper as the archive driver. Each call
# archives one synthetic entry with a unique tmux_pane.
inject_archive() {
  local sb="$1" sid="$2" sock="$3" sess="$4" pane="$5"
  local now="$6"
  jq --arg s "$sid" --arg sock "$sock" --arg sess "$sess" --arg pane "$pane" --argjson now "$now" \
    '.entries[$s] = {session_id:$s, wezterm_pane_id:"1", tmux_socket:$sock, tmux_session:$sess, tmux_window:"@1", tmux_pane:$pane, status:"running", reason:"r", ts:$now}' \
    "$(state_file_in "$sb")" > "$(state_file_in "$sb").tmp" \
    && mv "$(state_file_in "$sb").tmp" "$(state_file_in "$sb")"
  # archived_ts is "now"; pin it so a CI clock step cannot reorder the cap.
  WEZDECK_ATTENTION_NOW_MS="$now" \
    run_in_sandbox_lib "$sb" attention_state_evict_session "$sock" "$sess" "" "$pane"
}
ts0=$(date +%s%3N)
for i in $(seq 1 55); do
  inject_archive "$sandbox" "sid-cap-$i" "$socket-$i" "session-$i" "%$i" "$((ts0 + i))"
done
recent_total="$(jq '.recent | length' "$(state_file_in "$sandbox")" 2>/dev/null)"
assert_eq "recent[] is capped at 50 after 55 archives" "50" "$recent_total"
# Newest should be present, oldest should be gone.
assert_eq "newest archive (55) survived" "1" "$(recent_count_for_sid "$sandbox" "sid-cap-55")"
assert_eq "oldest archive (1) evicted by cap" "0" "$(recent_count_for_sid "$sandbox" "sid-cap-1")"
rm -rf "$sandbox"

# Case 17 — recent[] entries older than the 7-day TTL are dropped on
# the next archive. We seed an "ancient" recent and trigger any
# archive — the prune inside archive_into_recent's TTL filter wipes
# stale tombstones regardless of whether the new archive collides.
sandbox="$(mktemp -d)"
ancient_ts=$(( $(date +%s%3N) - 7 * 86400 * 1000 - 60000 ))   # > 7 days
seed_state "$sandbox" '{
  "version":1,
  "entries":{
    "sid-trigger":{"session_id":"sid-trigger","wezterm_pane_id":"1","tmux_socket":"'"$socket"'","tmux_session":"'"$session"'","tmux_window":"@1","tmux_pane":"%5","status":"running","reason":"r","ts":'"$(date +%s%3N)"'}
  },
  "recent":[
    {"session_id":"sid-ancient","wezterm_pane_id":"1","tmux_socket":"'"$socket"'","tmux_session":"sess-old","tmux_window":"@1","tmux_pane":"%99","git_branch":"","last_status":"done","last_reason":"old","live_ts":'"$ancient_ts"',"archived_ts":'"$ancient_ts"'}
  ]
}'
run_in_sandbox_lib "$sandbox" attention_state_evict_session "$socket" "$session" "" "%5"
assert_eq "ancient recent (>7d) evicted by TTL on next archive" "0" "$(recent_count_for_sid "$sandbox" "sid-ancient")"
rm -rf "$sandbox"

echo
echo "▸ tmux race guard (regression — hook must skip when pane id is empty)"

# Case 18 — explicit cross-status check that the race guard catches
# every status mutation. test_focus_skip_upsert.sh covers this for
# new sandboxes; here we additionally assert the hook does not stomp
# an *existing* well-formed entry when a transient empty-pane race
# fires for the same session_id.
for skip_status in running waiting done; do
  sandbox="$(mktemp -d)"
  seed_state "$sandbox" '{
    "version":1,
    "entries":{
      "sid-race":{"session_id":"sid-race","wezterm_pane_id":"1","tmux_socket":"'"$socket"'","tmux_session":"'"$session"'","tmux_window":"@1","tmux_pane":"%5","status":"running","reason":"good","ts":'"$existing_ts"'}
    },
    "recent":[]
  }'
  notif=""
  [[ "$skip_status" == "waiting" ]] && notif="permission_prompt"
  MOCK_HOOK_STDIN='{"session_id":"sid-race"}' \
    run_hook_in_sandbox "$sandbox" "$skip_status" "$notif" "1" "$socket" "$session" ""
  assert_eq "race-guard preserves $skip_status entry on empty pane race" "running" "$(field_for "$sandbox" "sid-race" "status")"
  assert_eq "race-guard preserves reason ($skip_status)" "good" "$(field_for "$sandbox" "sid-race" "reason")"
  rm -rf "$sandbox"
done

echo
echo "▸ end-to-end happy path"

# Case 19 — full natural lifecycle: UserPromptSubmit → resolved (no-op
# while running) → Stop → done → next UserPromptSubmit reuses sid →
# running, reason refreshed, no archived double.
sandbox="$(mktemp -d)"
MOCK_HOOK_STDIN='{"session_id":"sid-e2e","prompt":"first turn"}' \
  run_hook_in_sandbox "$sandbox" "running" "" "9" "$socket" "$session" "%5"
MOCK_HOOK_STDIN='{"session_id":"sid-e2e"}' \
  run_hook_in_sandbox "$sandbox" "resolved" "" "9" "$socket" "$session" "%5"
assert_eq "happy path: still running after resolved no-op" "running" "$(field_for "$sandbox" "sid-e2e" "status")"
assert_eq "happy path: reason kept" "first turn" "$(field_for "$sandbox" "sid-e2e" "reason")"
MOCK_HOOK_STDIN='{"session_id":"sid-e2e","stop_reason":"finished"}' \
  run_hook_in_sandbox "$sandbox" "done" "" "9" "$socket" "$session" "%5"
assert_eq "happy path: Stop → done" "done" "$(field_for "$sandbox" "sid-e2e" "status")"
MOCK_HOOK_STDIN='{"session_id":"sid-e2e","prompt":"second turn"}' \
  run_hook_in_sandbox "$sandbox" "running" "" "9" "$socket" "$session" "%5"
assert_eq "happy path: next prompt → running again" "running" "$(field_for "$sandbox" "sid-e2e" "status")"
assert_eq "happy path: reason refreshed" "second turn" "$(field_for "$sandbox" "sid-e2e" "reason")"
assert_eq "happy path: same-sid replacement is not an exit (recent stays empty)" "0" "$(recent_count_for_sid "$sandbox" "sid-e2e")"
rm -rf "$sandbox"

echo
echo "▸ self-healing read (corrupt state file recovers on next write)"

# Case 20 — file truncated to 1 byte (the exact regression from the
# `${2:-{\}}` prune bug + empty-payload write before guards landed).
# attention_state_read MUST parse-check first and fall back to the
# default empty state, so the next jq pipeline gets valid input.
sandbox="$(mktemp -d)"
mkdir -p "$sandbox/wezterm-runtime/state/agent-attention"
printf '\n' > "$sandbox/wezterm-runtime/state/agent-attention/attention.json"
fresh_ts="$(date +%s%3N)"
MOCK_HOOK_STDIN='{"session_id":"sid-heal","prompt":"after corruption"}' \
  run_hook_in_sandbox "$sandbox" "running" "" "1" "$socket" "$session" "%5"
assert_eq "self-healing: hook upserts running on top of corrupt file" "running" "$(field_for "$sandbox" "sid-heal" "status")"
assert_eq "self-healing: state file is valid JSON post-recovery" "0" "$(jq -e . "$(state_file_in "$sandbox")" >/dev/null 2>&1; echo $?)"
rm -rf "$sandbox"

# Case 21 — file containing garbage / partial JSON. Same path as Case
# 20 but with a non-empty unparseable buffer to make sure the parse
# check (not just the empty-string check) is what protects us.
sandbox="$(mktemp -d)"
mkdir -p "$sandbox/wezterm-runtime/state/agent-attention"
printf '{"version":1,"entries":{"sid-X":{"sess' > "$sandbox/wezterm-runtime/state/agent-attention/attention.json"   # truncated mid-object
MOCK_HOOK_STDIN='{"session_id":"sid-heal-2","prompt":"after garbage"}' \
  run_hook_in_sandbox "$sandbox" "running" "" "1" "$socket" "$session" "%5"
assert_eq "self-healing: garbage state file recovers" "running" "$(field_for "$sandbox" "sid-heal-2" "status")"
assert_eq "self-healing: garbage discards the broken half" "" "$(field_for "$sandbox" "sid-X" "status")"
rm -rf "$sandbox"

# Case 22 — direct attention_state_read call on a corrupt file must
# return the default empty state, not the corrupt content.
sandbox="$(mktemp -d)"
mkdir -p "$sandbox/wezterm-runtime/state/agent-attention"
printf '\n' > "$sandbox/wezterm-runtime/state/agent-attention/attention.json"
read_out="$(run_in_sandbox_lib "$sandbox" attention_state_read 2>/dev/null || printf '')"
echo "$read_out" | jq -e '.entries == {} and .recent == []' >/dev/null 2>&1
rc=$?
if (( rc == 0 )); then
  echo "  ✓ direct read on corrupt file returns default empty state"
  pass=$((pass+1))
else
  echo "  ✗ direct read on corrupt file returns default empty state"
  echo "    actual: $read_out"
  fail=$((fail+1))
fi
rm -rf "$sandbox"

# Case 22b — rich-sized unparseable file: hook must NOT wipe it (sync-time
# DrvFS false-heal, 2026-10-27 rev 4386→2). ≥200 bytes of garbage trips
# ATTENTION_STATE_RICH_MIN_BYTES; write refuses and leaves the file alone.
sandbox="$(mktemp -d)"
mkdir -p "$sandbox/wezterm-runtime/state/agent-attention"
state_path="$sandbox/wezterm-runtime/state/agent-attention/attention.json"
python3 -c "open(r'$state_path','wb').write(b'{\"version\":1,\"rev\":4386,\"entries\":{' + b'x'*280)"
before_size="$(wc -c <"$state_path" | tr -d '[:space:]')"
MOCK_HOOK_STDIN='{"session_id":"sid-heal-rich","prompt":"should refuse"}' \
  run_hook_in_sandbox "$sandbox" "running" "" "1" "$socket" "$session" "%5"
after_size="$(wc -c <"$state_path" | tr -d '[:space:]')"
if ! jq -e . "$state_path" >/dev/null 2>&1 \
   && [[ "$after_size" == "$before_size" ]]; then
  echo "  ✓ rich unparseable state: write refused, file untouched"
  pass=$((pass+1))
else
  echo "  ✗ rich unparseable state: write refused, file untouched"
  echo "    size before=$before_size after=$after_size parseable=$(jq -e . "$state_path" >/dev/null 2>&1 && echo yes || echo no)"
  echo "    head=$(head -c 120 "$state_path" | tr '\n' ' ')"
  fail=$((fail+1))
fi
rm -rf "$sandbox"

# Case 22c — parseable multi-entry disk + empty-default read flags must
# refuse clobber (file settled after a glitch while writer held empty base).
sandbox="$(mktemp -d)"
mkdir -p "$sandbox/wezterm-runtime/state/agent-attention"
state_path="$sandbox/wezterm-runtime/state/agent-attention/attention.json"
printf '%s\n' '{"version":1,"rev":100,"entries":{"sid-a":{"session_id":"sid-a","status":"running","ts":1},"sid-b":{"session_id":"sid-b","status":"running","ts":2}},"recent":[]}' > "$state_path"
write_rc="$(
  guard_sandbox_paths "$sandbox/wezterm-runtime"
  export WINDOWS_RUNTIME_STATE_WSL="$sandbox/wezterm-runtime"
  export WINDOWS_LOCALAPPDATA_WSL="$sandbox"
  export WINDOWS_USERPROFILE_WSL="$sandbox"
  export WEZTERM_NO_PATH_CACHE=1
  # shellcheck disable=SC1091
  source "$lib"
  ATTENTION_STATE_READ_FLAGS_FILE="$(attention_state_read_flags_path)"
  attention_state_read_flags_store 1 0
  empty='{"version":1,"rev":0,"entries":{},"recent":[]}'
  next="$(jq -n --argjson cur "$empty" --arg sid sid-new \
    '$cur | .entries[$sid] = {session_id:$sid,status:"running",ts:1}')"
  if attention_state_write "$next"; then echo OK; else echo REFUSED; fi
)"
assert_eq "empty-default clobber over parseable disk refused" "REFUSED" "$write_rc"
assert_eq "empty-default clobber: sid-a still present" "running" "$(jq -r '.entries["sid-a"].status // empty' "$state_path")"
assert_eq "empty-default clobber: sid-b still present" "running" "$(jq -r '.entries["sid-b"].status // empty' "$state_path")"
rm -rf "$sandbox"

# Relay subprocesses historically passed a DrvFS lock override, while hooks
# used the WSL lock. Both writers must serialize on the same lock file.
sandbox="$(mktemp -d)"
lock_paths="$(
  export XDG_STATE_HOME="$sandbox/.local/state"
  # shellcheck disable=SC1091
  source "$lib"
  hook_lock="$(attention_state_lock_path)"
  WEZTERM_ATTENTION_LOCK_FILE="$sandbox/fixture.lock"
  fixture_lock="$(attention_state_lock_path)"
  WEZTERM_ATTENTION_LOCK_FILE=/mnt/c/Users/test/attention.json.lock
  relay_lock="$(attention_state_lock_path)"
  printf '%s\n%s\n%s\n' "$hook_lock" "$fixture_lock" "$relay_lock"
)"
assert_eq "fixture lock override retained" "$sandbox/fixture.lock" \
  "$(printf '%s\n' "$lock_paths" | sed -n '2p')"
assert_eq "DrvFS relay override shares hook lock" \
  "$(printf '%s\n' "$lock_paths" | head -n 1)" \
  "$(printf '%s\n' "$lock_paths" | tail -n 1)"
rm -rf "$sandbox"

echo
echo "▸ background running substate (Stop + sidecar / Grok Stop payload)"

# Case 23 — Stop with Claude sidecar outstanding → running_kind=background
sandbox="$(mktemp -d)"
mkdir -p "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar"
printf '%s\n' '{"tasks":{"t-bg-1":{"type":"shell","summary":"sleep 600","ts":1}}}' \
  > "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar/sid-bg-1.json"
MOCK_HOOK_STDIN='{"session_id":"sid-bg-1","prompt":"start sleep"}' \
  run_hook_in_sandbox "$sandbox" "running" "" "9" "$socket" "$session" "%5"
# Re-seed sidecar: UserPromptSubmit clears it by design.
printf '%s\n' '{"tasks":{"t-bg-1":{"type":"shell","summary":"sleep 600","ts":1}}}' \
  > "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar/sid-bg-1.json"
MOCK_HOOK_STDIN='{"session_id":"sid-bg-1","hook_event_name":"Stop","reason":"end_turn"}' \
  run_hook_in_sandbox "$sandbox" "done" "" "9" "$socket" "$session" "%5"
assert_eq "Stop+sidecar → status stays running" "running" "$(field_for "$sandbox" "sid-bg-1" "status")"
assert_eq "Stop+sidecar → running_kind=background" "background" "$(field_for "$sandbox" "sid-bg-1" "running_kind")"
assert_eq "Stop+sidecar → reason has bg prefix" "bg·shell: sleep 600" "$(field_for "$sandbox" "sid-bg-1" "reason")"
rm -rf "$sandbox"

# Case 24 — Stop with empty sidecar → done (regression)
sandbox="$(mktemp -d)"
MOCK_HOOK_STDIN='{"session_id":"sid-bg-2","prompt":"no bg"}' \
  run_hook_in_sandbox "$sandbox" "running" "" "9" "$socket" "$session" "%5"
MOCK_HOOK_STDIN='{"session_id":"sid-bg-2","hook_event_name":"Stop","reason":"end_turn"}' \
  run_hook_in_sandbox "$sandbox" "done" "" "9" "$socket" "$session" "%5"
assert_eq "Stop without bg → done" "done" "$(field_for "$sandbox" "sid-bg-2" "status")"
assert_eq "Stop without bg → no running_kind" "" "$(field_for "$sandbox" "sid-bg-2" "running_kind")"
rm -rf "$sandbox"

# Case 25 — UserPromptSubmit clears running_kind after bg-running
sandbox="$(mktemp -d)"
mkdir -p "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar"
printf '%s\n' '{"tasks":{"t-bg-3":{"type":"shell","summary":"npm run dev","ts":1}}}' \
  > "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar/sid-bg-3.json"
MOCK_HOOK_STDIN='{"session_id":"sid-bg-3","hook_event_name":"Stop"}' \
  run_hook_in_sandbox "$sandbox" "done" "" "9" "$socket" "$session" "%5"
assert_eq "precondition bg-running" "background" "$(field_for "$sandbox" "sid-bg-3" "running_kind")"
MOCK_HOOK_STDIN='{"session_id":"sid-bg-3","prompt":"next turn"}' \
  run_hook_in_sandbox "$sandbox" "running" "" "9" "$socket" "$session" "%5"
assert_eq "new prompt clears running_kind" "" "$(field_for "$sandbox" "sid-bg-3" "running_kind")"
assert_eq "new prompt is turn-running" "running" "$(field_for "$sandbox" "sid-bg-3" "status")"
rm -rf "$sandbox"

# Case 26 — Grok Stop.backgroundTasks shell → bg-running (no sidecar)
sandbox="$(mktemp -d)"
MOCK_HOOK_STDIN='{"sessionId":"sid-bg-4","hookEventName":"Stop","reason":"end_turn","backgroundTasks":[{"id":"g1","type":"shell","status":"running","command":"sleep 120"}]}' \
  run_hook_in_sandbox "$sandbox" "done" "" "9" "$socket" "$session" "%5"
assert_eq "Grok Stop shell task → running" "running" "$(field_for "$sandbox" "sid-bg-4" "status")"
assert_eq "Grok Stop shell task → background" "background" "$(field_for "$sandbox" "sid-bg-4" "running_kind")"
rm -rf "$sandbox"

# Case 27 — Grok Stop only monitor → done under default filter
sandbox="$(mktemp -d)"
MOCK_HOOK_STDIN='{"sessionId":"sid-bg-5","hookEventName":"Stop","backgroundTasks":[{"id":"m1","type":"monitor","status":"running","description":"tail -f log"}]}' \
  run_hook_in_sandbox "$sandbox" "done" "" "9" "$socket" "$session" "%5"
assert_eq "Grok Stop monitor-only → done" "done" "$(field_for "$sandbox" "sid-bg-5" "status")"
assert_eq "Grok Stop monitor-only → no running_kind" "" "$(field_for "$sandbox" "sid-bg-5" "running_kind")"
rm -rf "$sandbox"

# Case 28 — task_complete Notification clears last bg task → done
sandbox="$(mktemp -d)"
mkdir -p "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar"
printf '%s\n' '{"tasks":{"t-done":{"type":"shell","summary":"sleep 1","ts":1}}}' \
  > "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar/sid-bg-6.json"
MOCK_HOOK_STDIN='{"session_id":"sid-bg-6","hook_event_name":"Stop"}' \
  run_hook_in_sandbox "$sandbox" "done" "" "9" "$socket" "$session" "%5"
assert_eq "precondition for task_complete" "background" "$(field_for "$sandbox" "sid-bg-6" "running_kind")"
# Re-open sidecar id that Stop deferred on (still present)
printf '%s\n' '{"tasks":{"t-done":{"type":"shell","summary":"sleep 1","ts":1}}}' \
  > "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar/sid-bg-6.json"
MOCK_HOOK_STDIN='{"session_id":"sid-bg-6","hook_event_name":"Notification","notification_type":"task_complete","task_id":"t-done"}' \
  run_hook_in_sandbox "$sandbox" "waiting" "task_complete" "9" "$socket" "$session" "%5"
assert_eq "task_complete last task → done" "done" "$(field_for "$sandbox" "sid-bg-6" "status")"
rm -rf "$sandbox"

# Case 29 — UserPromptSubmit reconciles sidecar (does not wipe live tasks)
sandbox="$(mktemp -d)"
mkdir -p "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar"
printf '%s\n' '{"tasks":{"t-keep":{"type":"shell","summary":"npm run dev","ts":1}}}' \
  > "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar/sid-bg-7.json"
MOCK_HOOK_STDIN='{"session_id":"sid-bg-7","hook_event_name":"Stop"}' \
  run_hook_in_sandbox "$sandbox" "done" "" "9" "$socket" "$session" "%5"
assert_eq "precondition bg-7 background" "background" "$(field_for "$sandbox" "sid-bg-7" "running_kind")"
MOCK_HOOK_STDIN='{"session_id":"sid-bg-7","prompt":"next question"}' \
  run_hook_in_sandbox "$sandbox" "running" "" "9" "$socket" "$session" "%5"
assert_eq "prompt clears running_kind (turn)" "" "$(field_for "$sandbox" "sid-bg-7" "running_kind")"
sidecar_n="$(jq -r '.tasks|length' \
  "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar/sid-bg-7.json" 2>/dev/null || echo 0)"
assert_eq "prompt keeps sidecar tasks" "1" "$sidecar_n"
# Stop again must return to bg-running from surviving sidecar
MOCK_HOOK_STDIN='{"session_id":"sid-bg-7","hook_event_name":"Stop"}' \
  run_hook_in_sandbox "$sandbox" "done" "" "9" "$socket" "$session" "%5"
assert_eq "Stop after prompt → background again" "background" \
  "$(field_for "$sandbox" "sid-bg-7" "running_kind")"
rm -rf "$sandbox"

# Case 30 — foreign Stop bump must not demote bg when sidecar still has tasks
sandbox="$(mktemp -d)"
mkdir -p "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar"
printf '%s\n' '{"tasks":{"t-hold":{"type":"shell","summary":"watch","ts":1}}}' \
  > "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar/sid-bg-8.json"
MOCK_HOOK_STDIN='{"session_id":"sid-bg-8","hook_event_name":"Stop"}' \
  run_hook_in_sandbox "$sandbox" "done" "" "9" "$socket" "$session" "%5"
assert_eq "precondition bg-8" "background" "$(field_for "$sandbox" "sid-bg-8" "running_kind")"
# Re-seed: Stop path may have reconciled; ensure sidecar present for bump.
printf '%s\n' '{"tasks":{"t-hold":{"type":"shell","summary":"watch","ts":1}}}' \
  > "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar/sid-bg-8.json"
MOCK_HOOK_STDIN='{"session_id":"sid-other","hook_event_name":"Stop","reason":"end_turn"}' \
  run_hook_in_sandbox "$sandbox" "done" "" "9" "$socket" "$session" "%6"
assert_eq "foreign Stop leaves bg-8 running_kind" "background" \
  "$(field_for "$sandbox" "sid-bg-8" "running_kind")"
assert_eq "foreign Stop leaves bg-8 status running" "running" \
  "$(field_for "$sandbox" "sid-bg-8" "status")"
rm -rf "$sandbox"

# Case 30b — bg keep-alive bump is throttled: a foreign hook re-stamps a stale
# bg entry once, then leaves ts alone for WEZTERM_ATTENTION_BG_BUMP_MIN_MS.
# "now" is pinned per hook: CI VMs have stepped the wall clock back mid-case,
# which left the third bump looking like it fell inside the floor.
sandbox="$(mktemp -d)"
mkdir -p "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar"
bg_now=$(date +%s%3N)
bg_old_ts=$(( bg_now - 120000 ))   # 2 min ago: past the 60 s floor
seed_state "$sandbox" '{
  "version":1,
  "entries":{
    "sid-bg-9":{"session_id":"sid-bg-9","wezterm_pane_id":"1","tmux_socket":"'"$socket"'","tmux_session":"'"$session"'","tmux_window":"@1","tmux_pane":"%5","status":"running","running_kind":"background","reason":"bg","ts":'"$bg_old_ts"'}
  },
  "recent":[]
}'
printf '%s\n' '{"tasks":{"t-hold":{"type":"shell","summary":"watch","ts":1}}}' \
  > "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar/sid-bg-9.json"
MOCK_HOOK_STDIN='{"session_id":"sid-other-9"}' WEZDECK_ATTENTION_NOW_MS="$bg_now" \
  run_hook_in_sandbox "$sandbox" "resolved" "" "2" "$socket" "$session" "%6"
bg_ts1="$(field_for "$sandbox" "sid-bg-9" "ts")"
if (( bg_ts1 == bg_now )); then
  echo "  ✓ stale bg entry re-stamped by a foreign hook"; pass=$((pass+1))
else
  echo "  ✗ stale bg entry re-stamped by a foreign hook (ts $bg_old_ts -> $bg_ts1)"; fail=$((fail+1))
fi
assert_eq "bg entry stays background after bump" "background" \
  "$(field_for "$sandbox" "sid-bg-9" "running_kind")"
rev_bg="$(jq -r '.rev // 0' "$(state_file_in "$sandbox")")"
MOCK_HOOK_STDIN='{"session_id":"sid-other-9"}' WEZDECK_ATTENTION_NOW_MS=$(( bg_now + 10 )) \
  run_hook_in_sandbox "$sandbox" "resolved" "" "2" "$socket" "$session" "%6"
assert_eq "second bump inside the floor leaves ts alone" "$bg_ts1" \
  "$(field_for "$sandbox" "sid-bg-9" "ts")"
assert_eq "second bump inside the floor does not write state" "$rev_bg" \
  "$(jq -r '.rev // 0' "$(state_file_in "$sandbox")")"
MOCK_HOOK_STDIN='{"session_id":"sid-other-9"}' WEZTERM_ATTENTION_BG_BUMP_MIN_MS=0 \
  WEZDECK_ATTENTION_NOW_MS=$(( bg_now + 20 )) \
  run_hook_in_sandbox "$sandbox" "resolved" "" "2" "$socket" "$session" "%6"
bg_ts3="$(field_for "$sandbox" "sid-bg-9" "ts")"
if (( bg_ts3 == bg_now + 20 )); then
  echo "  ✓ BG_BUMP_MIN_MS=0 re-stamps every fire"; pass=$((pass+1))
else
  echo "  ✗ BG_BUMP_MIN_MS=0 re-stamps every fire (ts $bg_ts1 -> $bg_ts3)"; fail=$((fail+1))
fi
rm -rf "$sandbox"

# Case 31 — [killed] task output is treated as finished (not forever-live)
sandbox="$(mktemp -d)"
guard_sandbox_paths "$sandbox/wezterm-runtime"
mkdir -p "$sandbox/wezterm-runtime/state/agent-attention/bg-sidecar" \
  "$sandbox/fake-claude-tasks"
printf '%s\n' 'ROLLOUT_DONE' '' '[killed]' \
  > "$sandbox/fake-claude-tasks/t-killed.output"
# Point reconcile at fake dir via a real-looking /tmp layout is hard;
# unit the helper directly instead.
# shellcheck disable=SC1091
. "$repo_root/scripts/runtime/attention-state-lib.sh"
# shellcheck disable=SC1091
. "$repo_root/scripts/runtime/agent-attention/lib/bg-outstanding.sh"
export WINDOWS_RUNTIME_STATE_WSL="$sandbox/wezterm-runtime"
export WEZTERM_NO_PATH_CACHE=1
__ATTENTION_STATE_PATH_CACHED=""
if bg_task_output_is_finished "$(cat "$sandbox/fake-claude-tasks/t-killed.output")"; then
  echo "  ✓ [killed] counts as finished task output"
  pass=$((pass+1))
else
  echo "  ✗ [killed] counts as finished task output"
  fail=$((fail+1))
fi
if bg_task_output_is_finished $'\n[exited with code 0]\n'; then
  echo "  ✓ [exited with code] still counts as finished"
  pass=$((pass+1))
else
  echo "  ✗ [exited with code] still counts as finished"
  fail=$((fail+1))
fi
if bg_task_output_is_finished $'still running...\n'; then
  echo "  ✗ live output must not count as finished"
  fail=$((fail+1))
else
  echo "  ✓ live output must not count as finished"
  pass=$((pass+1))
fi
rm -rf "$sandbox"

# Case 32 — tasks-dir lookup globs <root>/claude-<uid>/<slug>/<sid>/tasks
# (replaced a whole-/tmp find that ran up to 3x per hook fire).
sandbox="$(mktemp -d)"
mkdir -p "$sandbox/claude-1000/-home-u-proj/sid-tasks-1/tasks" \
  "$sandbox/claude-1000/-home-u-proj/sid-no-tasks"
WEZTERM_ATTENTION_CLAUDE_TASKS_ROOT="$sandbox"
assert_eq "tasks dir found by uuid under claude-<uid>/<slug>" \
  "$sandbox/claude-1000/-home-u-proj/sid-tasks-1/tasks" \
  "$(bg_claude_tasks_dir sid-tasks-1)"
assert_eq "session without tasks dir → not found" "" "$(bg_claude_tasks_dir sid-no-tasks || true)"
assert_eq "glob metacharacter session id refused" "" "$(bg_claude_tasks_dir '*' || true)"
assert_eq "path-separator session id refused" "" "$(bg_claude_tasks_dir '-home-u-proj/sid-tasks-1' || true)"
unset WEZTERM_ATTENTION_CLAUDE_TASKS_ROOT
rm -rf "$sandbox"

# Case 33 — an unmarked output nobody holds is finished: Claude Code opens an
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
WEZTERM_ATTENTION_CLAUDE_TASKS_ROOT="$sandbox"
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

echo
if (( fail > 0 )); then
  echo "$pass passed, $fail failed"
  exit 1
fi
echo "$pass passed, $fail failed"
