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
export WEZDECK_PANE_EXITS_DIR="$TEST_ROOT/pane-exits"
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

tmux_test_assert_eq 0 "$(ls "$WEZDECK_PANE_EXITS_DIR" 2>/dev/null | wc -l | tr -d ' ')" \
  "a clean exit leaves no exit note"

# A failing launch keeps its last message for the Web page (pane_exit_note.go).
fail_pane="$(tmux split-window -d -P -F '#{pane_id}' -t web-exit -c "$root" /bin/sleep 300)"
tmux set-option -p -t "$fail_pane" @wezdeck_web_agent_pane 1
tmux respawn-pane -k -t "$fail_pane" \
  "printf '  Loading codex ...\\n  Mode: auto\\nagent-launcher: codex missing\\ntmux-agent pane command exited with status 127\\n'; exit 127"
for _ in $(seq 1 80); do
  [[ -s "$WEZDECK_PANE_EXITS_DIR/${fail_pane#%}.txt" ]] && break
  sleep 0.05
done
tmux_test_assert_eq "$(printf '127\nagent-launcher: codex missing')" \
  "$(cat "$WEZDECK_PANE_EXITS_DIR/${fail_pane#%}.txt" 2>/dev/null)" \
  "failing Web pane keeps exit status and last message"

# One wrapped line, printed first: neither scrolled away nor cut to its last row.
long_message="agent-launcher: $(printf 'word%.0s ' $(seq 1 40))end"
long_pane="$(tmux split-window -d -P -F '#{pane_id}' -t web-exit -c "$root" /bin/sleep 300)"
tmux set-option -p -t "$long_pane" @wezdeck_web_agent_pane 1
tmux respawn-pane -k -t "$long_pane" "echo '$long_message'; exit 3"
for _ in $(seq 1 80); do
  [[ -s "$WEZDECK_PANE_EXITS_DIR/${long_pane#%}.txt" ]] && break
  sleep 0.05
done
tmux_test_assert_eq "$(printf '3\n%s' "$long_message")" \
  "$(cat "$WEZDECK_PANE_EXITS_DIR/${long_pane#%}.txt" 2>/dev/null)" \
  "a wrapped one-line message is kept whole"

printf 'PASS web-agent-exit-closes-pane\n'
