#!/usr/bin/env bash
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/../lib.sh"

tmux_test_setup
trap tmux_test_teardown EXIT

root="$TEST_ROOT/web-exit"
mkdir -p "$root"
export WEZDECK_ATTENTION_STATE_PATH="$TEST_ROOT/attention.json"
tmux new-session -d -s web-exit -c "$root" /bin/sleep 300
tmux set-option -g remain-on-exit on
tmux set-hook -g pane-died "run-shell -b \"bash $REPO_ROOT/scripts/runtime/pane-exit-keep.sh #{q:socket_path} #{q:hook_pane} #{q:pane_current_path} >/dev/null 2>&1\""

web_pane="$(tmux list-panes -t web-exit -F '#{pane_id}')"
socket="$(tmux display-message -p -t "$web_pane" '#{socket_path}')"
printf '{"version":1,"entries":{"web-agent":{"session_id":"web-agent","tmux_socket":"%s","tmux_session":"web-exit","tmux_pane":"%s","status":"done"}},"recent":[]}' \
  "$socket" "$web_pane" > "$WEZDECK_ATTENTION_STATE_PATH"
tmux set-option -p -t "$web_pane" @wezdeck_web_agent_pane 1
shell_pane="$(tmux split-window -d -P -F '#{pane_id}' -t web-exit -c "$root" /bin/sleep 300)"
tmux respawn-pane -k -t "$web_pane" /bin/true

for _ in $(seq 1 80); do
  if ! tmux list-panes -t web-exit -F '#{pane_id}' | grep -Fxq "$web_pane"; then
    break
  fi
  sleep 0.05
done
tmux_test_assert_eq "$shell_pane" "$(tmux list-panes -t web-exit -F '#{pane_id}')" \
  "Web Agent exit should close only its pane"
tmux_test_assert_eq 0 "$(tmux display-message -p -t "$shell_pane" '#{pane_dead}')" \
  "manual shell pane must survive"
tmux_test_assert_eq 0 "$(jq '.entries | length' "$WEZDECK_ATTENTION_STATE_PATH")" \
  "Web session state must disappear with the Agent pane"

printf 'PASS web-agent-exit-closes-pane\n'
