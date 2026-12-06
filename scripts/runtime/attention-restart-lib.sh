#!/usr/bin/env bash
# Restart transition marker for attention readers. Sourced after
# attention-state-lib.sh, which provides the state path and locking helpers.

attention_state_mark_restart_pending() {
  local session_id="$1"
  [[ -n "$session_id" ]] || return 0
  attention_state_init
  local lock; lock="$(attention_state_lock_path)"
  (
    flock -x 9
    local current has_live next
    current="$(attention_state_read)"
    has_live="$(jq -r --arg sid "$session_id" \
      'if (.entries[$sid] | type) == "object" and ((.entries[$sid].tmux_pane // "") != "") then "1" else "0" end' \
      <<<"$current" 2>/dev/null || echo 0)"
    if [[ "$has_live" != "1" ]]; then
      if declare -F runtime_log_info >/dev/null 2>&1; then
        runtime_log_info attention "skipped restart_pending for non-live entry" \
          "session_id=$session_id" 2>/dev/null || true
      fi
      return 0
    fi
    # restart_ts outlives restart_pending: the replaced agent's exit Stop can
    # land after the restart script clears the pending flag (upsert ignores
    # it, see attention_state_restart_exit_stop).
    next="$(jq -c --arg sid "$session_id" --argjson now "$(attention_state_now_ms)" \
      '.entries[$sid].restart_pending = true | .entries[$sid].restart_ts = $now' <<<"$current")" || return 0
    attention_state_write "$next"
  ) 9>"$lock"
}

# attention_state_restart_exit_stop <doc> <sid> <status> <ts_ms> [pane]
# A managed restart (session-restart.sh) kills the agent; its exit Stop is
# not the end of a turn. Within ATTENTION_RESTART_EXIT_MS of restart_ts, a
# `done` for an entry that was not running or waiting is that exit: true
# tells attention_state_upsert to leave the entry as it is, so the row
# neither turns 完成 nor jumps to the top. A real turn goes through running
# first, and that upsert rebuilds the entry without restart_ts.
attention_state_restart_exit_stop() {
  local doc="$1" session_id="$2" status="$3" ts="$4" pane="${5:-}"
  [[ "$status" == "done" ]] || return 1
  jq -e --arg sid "$session_id" --argjson ts "$ts" \
    --argjson win "${ATTENTION_RESTART_EXIT_MS:-60000}" '
      .entries[$sid] as $e
      | ($e | type) == "object"
        and (($e.restart_ts // 0) > 0)
        and ($ts - $e.restart_ts) < $win
        and (($e.status // "") as $s | $s == "idle" or $s == "done")
    ' <<<"$doc" >/dev/null 2>&1 || return 1
  if declare -F runtime_log_info >/dev/null 2>&1; then
    runtime_log_info attention "ignored restart exit stop" \
      "session_id=$session_id" "tmux_pane=$pane" 2>/dev/null || true
  fi
  return 0
}

attention_state_clear_restart_pending() {
  local session_id="$1"
  local reset_idle="${2:-0}"
  [[ -n "$session_id" ]] || return 0
  attention_state_init
  local lock; lock="$(attention_state_lock_path)"
  (
    flock -x 9
    local current has_entry next now_ms
    current="$(attention_state_read)"
    has_entry="$(jq -r --arg sid "$session_id" 'if (.entries[$sid] | type) == "object" then "1" else "0" end' <<<"$current" 2>/dev/null || echo 0)"
    [[ "$has_entry" == "1" ]] || return 0
    now_ms="$(attention_state_now_ms)"
    next="$(jq -c --arg sid "$session_id" --arg reset_idle "$reset_idle" --argjson now "$now_ms" '
      if ((.entries[$sid].tmux_pane // "") == "") then del(.entries[$sid])
      else
        del(.entries[$sid].restart_pending)
        | if ($reset_idle == "1" and ((.entries[$sid].status // "") == "running" or (.entries[$sid].status // "") == "waiting")) then
            .entries[$sid].status = "idle"
            | .entries[$sid].ts = $now
            | del(.entries[$sid].waiting_kind, .entries[$sid].running_kind, .entries[$sid].turn_started, .entries[$sid].compact_started, .entries[$sid].reason)
          else . end
      end
    ' <<<"$current")" || return 0
    attention_state_write "$next"
  ) 9>"$lock"
}

attention_state_prune_malformed_entries() {
  attention_state_init
  local lock; lock="$(attention_state_lock_path)"
  (
    flock -x 9
    local current pruned_ids pruned_count next
    current="$(attention_state_read)"
    pruned_ids="$(jq -r '(.entries // {}) | to_entries | map(select((.value | type) != "object" or ((.value.tmux_pane // "") == "")) | .key) | sort | join(",")' <<<"$current" 2>/dev/null || true)"
    [[ -n "$pruned_ids" ]] || return 0
    pruned_count="$(awk -F',' '{print NF}' <<<"$pruned_ids")"
    next="$(jq -c '
      .entries = ((.entries // {}) | with_entries(select((.value | type) == "object" and ((.value.tmux_pane // "") != ""))))
    ' <<<"$current")" || return 0
    attention_state_write "$next"
    if declare -F runtime_log_warn >/dev/null 2>&1; then
      runtime_log_warn attention "pruned malformed attention entries" \
        "pruned_count=$pruned_count" "pruned_ids=$pruned_ids" 2>/dev/null || true
    fi
  ) 9>"$lock"
}
