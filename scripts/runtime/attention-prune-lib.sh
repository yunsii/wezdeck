#!/usr/bin/env bash
# Reachability prune for attention entries. Sourced after
# attention-state-lib.sh, which provides the state path, locking and archive
# helpers; attention-jump.sh --prune is the only runtime caller.

# Archive entries whose tmux pane is positively gone (reachability sweep).
# Live entries persist indefinitely — there is no time-based TTL reset.
#
# Arg: a JSON map `{<tmux_socket>: ["<pane_id>", ...], ...}` describing the
# live tmux pane set per socket. Entries whose `(tmux_socket, tmux_pane)`
# is missing from the corresponding socket's pane list are archived into
# .recent[]. Sockets absent from the map are treated as "unknown" — entries
# on those sockets are kept (we only archive when we have positive evidence
# that the pane is gone, never when the tmux server is just unreachable).
# Empty / `{}` arg disables the sweep (no-op).
#
# This catches "agent crashed / pane killed without firing Stop" cases:
# tmux already removed the pane from list-panes, so the reachability check
# archives the dead row at the next periodic prune.
attention_state_prune() {
  local alive_panes_json="${1:-}"
  # Rollout guard: if a caller still passes legacy `<ttl_ms> <alive_json>`,
  # ignore the TTL arg and run reachability-only on the second arg.
  if (( $# >= 2 )); then
    alive_panes_json="${2:-}"
  elif [[ "$alive_panes_json" =~ ^[0-9]+$ ]]; then
    alive_panes_json=''
  fi
  if [[ -z "$alive_panes_json" || "$alive_panes_json" == "{}" ]]; then
    return 0
  fi
  local now; now="$(attention_state_now_ms)"
  attention_state_init
  local lock
  lock="$(attention_state_lock_path)"
  (
    flock -x 9
    local current next
    current="$(attention_state_read)"
    next="$(jq --argjson now "$now" \
               --argjson alive "$alive_panes_json" \
               --argjson cap "$ATTENTION_RECENT_CAP" \
               --argjson ttl "$ATTENTION_RECENT_TTL_MS" \
               "$__ATTENTION_RECENT_DEF"'
      # Reachability pass: archive entries whose (tmux_socket, tmux_pane) is
      # positively gone, i.e. the entry socket is a known key in $alive AND
      # the entry pane is not listed under it. Sockets absent from $alive are
      # treated as unknown and the entries on them are kept; without that
      # branch a tmux server we cannot reach (started later, dropped,
      # restarted) would falsely look like every pane is dead and we would
      # archive the lot. Field reads guard with `// ""` so an entry missing
      # tmux_socket / tmux_pane never reaches has(null) (jq rejects null keys
      # outright). Note: apostrophes are intentionally avoided in this comment
      # block — the entire filter is single-quoted in bash, so a stray
      # apostrophe would terminate the quote and let bash try to consume the
      # in-filter `$alive` reference itself.
      def is_unreachable($alive):
        (.tmux_socket // "") as $sock
        | (.tmux_pane // "") as $pane
        | (.session_id // "") as $sid
        | $sock != ""
          and $pane != ""
          and ($alive | has($sock))
          and ((($alive[$sock]) // []) | index($pane)) == null
          # tmux restarted and renumbered panes: another pane still pins it
          and ((($alive[$sock]) // []) | index("pin:" + $sid)) == null;
      . as $orig
      | ((.entries // {}) | to_entries | map(.value)
         | map(select(is_unreachable($alive)))) as $pruned_dead
      | .entries = ((.entries // {}) | with_entries(select((.value | is_unreachable($alive)) | not)))
      | archive_into_recent($pruned_dead; $now; $cap; $ttl) | if . == $orig then empty else . end
    ' <<<"$current")"
    [[ -z "$next" ]] || attention_state_write "$next"   # unchanged doc: no rev/9p/journal write
  ) 9>"$lock"
}

# Build the alive-panes map needed by attention_state_prune's reachability
# sweep. Reads tmux sockets from current entries[], runs `tmux list-panes
# -a` per socket, and emits `{socket: [pane_id, "pin:<session_id>", ...]}`
# JSON; the pins keep a session whose pane was renumbered. Sockets that
# fail the query (server gone, file missing) are dropped from the map so
# the prune's "unknown socket → keep" branch protects entries on them.
#
# Cost: one tmux fork per distinct socket in entries[] (typically 1, at
# most 2 in practice). Cheap enough to run on every periodic prune; not
# called from emit-agent-status.sh's hot-path prune.
attention_state_collect_alive_panes() {
  attention_state_init
  local path
  path="$(attention_state_path)"
  local sockets
  sockets="$(jq -r '.entries // {} | [.[].tmux_socket // empty] | map(select(length > 0)) | unique | .[]' "$path" 2>/dev/null || printf '')"
  if [[ -z "$sockets" ]]; then
    printf '{}'
    return 0
  fi
  if ! command -v tmux >/dev/null 2>&1; then
    printf '{}'
    return 0
  fi
  local pieces=()
  while IFS= read -r sock; do
    [[ -z "$sock" ]] && continue
    [[ -S "$sock" ]] || continue
    local panes_raw
    panes_raw="$(tmux -S "$sock" list-panes -a \
      -F $'#{pane_id}\n#{?@wezterm_agent_session_id,pin:#{@wezterm_agent_session_id},}' 2>/dev/null || printf '')"
    [[ -z "$panes_raw" ]] && continue
    pieces+=("$(jq -n --arg s "$sock" --arg p "$panes_raw" \
      '{($s): ($p | split("\n") | map(select(length > 0)))}' 2>/dev/null || printf '{}')")
  done <<<"$sockets"
  if (( ${#pieces[@]} == 0 )); then
    printf '{}'
    return 0
  fi
  printf '%s\n' "${pieces[@]}" | jq -s 'add' 2>/dev/null || printf '{}'
}
