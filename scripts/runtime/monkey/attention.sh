#!/usr/bin/env bash
# monkey-dev → agent attention. The service runs this when a task script
# waits for the human (wait_human / confirm.ask) and when that wait ends.
#
# Usage:
#   attention.sh set   TMUX_SOCKET TMUX_PANE REASON
#   attention.sh clear TMUX_SOCKET TMUX_PANE
#
# Prints one outcome word on stdout (the service copies it into the task's
# event log): set | cleared | already_waiting | not_running | not_monkey | miss.
#
# Why it does not go through agent-attention/emit.sh:
#   - one pane holds one attention entry, so the badge must sit on the
#     creating agent's own entry (found by socket + pane), not a new one;
#   - emit.sh starts the prompt watcher for waiting rows, which looks for a
#     Claude/Grok prompt on screen, finds none and clears the badge in ~1 s.
# waiting_kind=monkey_human is sticky against the agent's own tool hooks
# (attention_state_transition_to_running); the agent's Stop → done still
# replaces it. Only `clear` (force=1) removes it.

set -u

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/../../.." && pwd)"
# shellcheck disable=SC1091
. "$repo_root/scripts/runtime/attention-state-lib.sh"
# shellcheck disable=SC1091
. "$repo_root/scripts/runtime/runtime-log-lib.sh"
WEZTERM_RUNTIME_LOG_SOURCE="monkey-attention.sh"

action="${1:-}"
socket="${2:-}"
pane="${3:-}"
reason="${4:-}"

if [[ "$action" != set && "$action" != clear ]] || [[ -z "$socket" || -z "$pane" ]]; then
  echo "usage: attention.sh set|clear TMUX_SOCKET TMUX_PANE [REASON]" >&2
  exit 2
fi

outcome() {
  printf '%s\n' "$1"
  runtime_log_info attention "monkey attention $action" "outcome=$1" \
    "tmux_socket=$socket" "tmux_pane=$pane" "session_id=${sid:-}" 2>/dev/null || true
  exit 0
}

sid=""
state="$(attention_state_path)"
row=""
if [[ -f "$state" ]]; then
  row="$(jq -r --arg s "$socket" --arg p "$pane" '
    [(.entries // {}) | to_entries[] | .value
     | select((.tmux_socket // "") == $s and (.tmux_pane // "") == $p)] | first // empty
    | [.session_id, .status, (.waiting_kind // ""), (.wezterm_pane_id // ""),
       (.tmux_session // ""), (.tmux_window // ""), (.git_branch // "")]
    | map(tostring) | join("\u001f")' "$state" 2>/dev/null || true)"
fi
[[ -n "$row" ]] || outcome miss
IFS=$'\x1f' read -r sid status waiting_kind wezterm_pane tmux_session tmux_window git_branch <<<"$row"

if [[ "$action" == set ]]; then
  [[ "$status" == waiting ]] && outcome already_waiting
  # A done / idle agent already asks for the human; waiting → running on
  # clear would then wrongly show it as working again.
  [[ "$status" == running ]] || outcome not_running
  attention_state_upsert "$sid" "$wezterm_pane" "$socket" "$tmux_session" "$tmux_window" "$pane" \
    waiting "${reason:-browser task waits for you}" "$git_branch" monkey_human || true
  outcome set
fi

[[ "$status" == waiting && "$waiting_kind" == monkey_human ]] || outcome not_monkey
attention_state_transition_to_running "$sid" "$wezterm_pane" "$socket" "$tmux_session" "$tmux_window" "$pane" "$git_branch" 1 || true
outcome cleared
