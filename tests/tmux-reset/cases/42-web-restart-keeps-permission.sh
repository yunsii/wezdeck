#!/usr/bin/env bash
# A resume restart (relay upgrade restart, session.restart fresh=false) keeps
# the permission the pane's agent ran with. The workspace map can name another
# one: a full-access entry once turned auto Claude sessions into ones stopped
# at the Bypass Permissions confirmation, whose "No, exit" the next web send
# confirmed.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REAL_REPO="$(cd "$SCRIPT_DIR/../../.." && pwd)"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/../lib.sh"
# shellcheck disable=SC1091
source "$REAL_REPO/scripts/runtime/tmux-worktree-lib.sh"

tmux_test_setup
trap tmux_test_teardown EXIT

# --- 1. resume-command: only the pane's permission is passed inline ---
STAGED_REPO="$TEST_ROOT/staged-repo"
MAPPED_ROOT="$TEST_ROOT/mapped"
mkdir -p "$STAGED_REPO/wezterm-x/local" "$STAGED_REPO/config" "$MAPPED_ROOT"
cat > "$STAGED_REPO/config/worktree-task.env" <<'EOF'
WT_PROVIDER_AGENT_PROFILE_CLAUDE_RESUME_COMMAND=${WEZDECK_REPO}/scripts/runtime/agent-launcher.sh claude
EOF
printf "MANAGED_AGENT_PROFILE='claude'\n" > "$STAGED_REPO/wezterm-x/local/shared.env"
printf '%s\tclaude\tfull-access\n' "$MAPPED_ROOT" > "$STAGED_REPO/wezterm-x/local/workspace-agent-map.tsv"
export WEZDECK_REPO_AGENT_SETTINGS_FILE="$TEST_ROOT/repo-agents.json"
export WEZDECK_SYSTEM_AGENT_SETTINGS_FILE="$TEST_ROOT/system-agent"
(
  # shellcheck disable=SC1091
  source "$REAL_REPO/scripts/runtime/worktree/lib/resume-command.sh"
  unset MANAGED_AGENT_PROFILE WEZDECK_PANE_PERMISSION_PROFILE
  launcher="$STAGED_REPO/scripts/runtime/agent-launcher.sh claude"
  got="$(resolve_resume_primary_command "$STAGED_REPO" "$MAPPED_ROOT")"
  tmux_test_assert_eq "$launcher" "$got" \
    "the retired map permission is not passed inline (the launcher applies the agent setting)"
  got="$(WEZDECK_PANE_PERMISSION_PROFILE=auto resolve_resume_primary_command "$STAGED_REPO" "$MAPPED_ROOT")"
  tmux_test_assert_eq "env MANAGED_AGENT_PERMISSION_PROFILE=auto $launcher" "$got" \
    "a resume restart keeps the pane's auto permission"
  got="$(WEZDECK_PANE_PERMISSION_PROFILE=base resolve_resume_primary_command "$STAGED_REPO" "$MAPPED_ROOT")"
  tmux_test_assert_eq "env MANAGED_AGENT_PERMISSION_PROFILE= $launcher" "$got" \
    "base is passed as an explicit empty profile"
)

# --- 2. session-restart.sh passes the pane's permission on ---
ROOT="$TEST_ROOT/claude-restart"
mkdir -p "$ROOT" "$TEST_ROOT/fake"
cat > "$TEST_ROOT/fake/claude" <<'EOF'
#!/usr/bin/env bash
while :; do sleep 1; done
EOF
chmod +x "$TEST_ROOT/fake/claude"

restart_pane() {
  local name="$1" start="$2"
  local session window pane
  session="wezterm_work_restart_$name"
  window="$(tmux new-session -d -P -F '#{window_id}' -s "$session" -c "$ROOT" "$start")"
  tmux_test_set_session_metadata "$session" work managed
  tmux_test_set_window_metadata "$window" managed_primary "$ROOT" "claude-$name" "$start" managed_two_pane
  tmux_worktree_ensure_window_panes "$window" "$ROOT"
  pane="$(tmux list-panes -t "$window" -F '#{pane_id}' | head -n 1)"
  tmux set-window-option -q -t "$window" @wezterm_window_agent_profile claude
  tmux set-option -p -t "$pane" @wezterm_pane_role agent-cli:claude
  printf '%s\n' "$pane"
}

# recorded by agent-launcher.sh
PANE="$(restart_pane recorded "/bin/sh -lc 'exec sleep 300'")"
tmux set-option -p -t "$PANE" @wezdeck_agent_permission_profile auto
out="$(TMUX="$TMUX" bash "$REAL_REPO/scripts/runtime/session-restart.sh" --pane "$PANE" --agent claude)"
tmux_test_assert_eq "outcome=respawned" "$out" "web restart should respawn the target pane"
command="$(tmux display-message -p -t "$PANE" '#{pane_start_command}')"
case "$command" in
  *MANAGED_AGENT_PERMISSION_PROFILE=auto*agent-launcher.sh*claude*) ;;
  *) printf 'expected an auto Claude resume command, got: %s\n' "$command" >&2; exit 1 ;;
esac
grep -q "web session restart completed.*permission=\"\?auto" "$TEST_LOG" || { cat "$TEST_LOG" | grep -i restart >&2; echo "restart log lacks permission=auto" >&2; exit 1; }

# not recorded: read from the running Claude's arguments
PANE="$(restart_pane inferred "$TEST_ROOT/fake/claude --permission-mode bypassPermissions --resume x")"
sleep 0.3
out="$(TMUX="$TMUX" bash "$REAL_REPO/scripts/runtime/session-restart.sh" --pane "$PANE" --agent claude)"
tmux_test_assert_eq "outcome=respawned" "$out" "web restart should respawn the inferred pane"
command="$(tmux display-message -p -t "$PANE" '#{pane_start_command}')"
case "$command" in
  *MANAGED_AGENT_PERMISSION_PROFILE=full-access*agent-launcher.sh*claude*) ;;
  *) printf 'expected a full-access Claude resume command, got: %s\n' "$command" >&2; exit 1 ;;
esac

# the relay's upgrade restart names the mode the conversation ran with: it
# beats a wrong pane record (2026-12-03..11: auto Claude chats recorded
# full-access stopped at the Bypass Permissions confirmation every upgrade)
PANE="$(restart_pane relay "/bin/sh -lc 'exec sleep 300'")"
tmux set-option -p -t "$PANE" @wezdeck_agent_permission_profile full-access
out="$(TMUX="$TMUX" WEZDECK_RESTART_KEEP_PERMISSION=auto bash "$REAL_REPO/scripts/runtime/session-restart.sh" --pane "$PANE" --agent claude)"
tmux_test_assert_eq "outcome=respawned" "$out" "relay keep-permission restart should respawn"
command="$(tmux display-message -p -t "$PANE" '#{pane_start_command}')"
case "$command" in
  *MANAGED_AGENT_PERMISSION_PROFILE=auto*agent-launcher.sh*claude*) ;;
  *) printf 'expected the relay-kept auto permission, got: %s\n' "$command" >&2; exit 1 ;;
esac
grep -q "permission_source=\"\?relay" "$TEST_LOG" || { grep -i restart "$TEST_LOG" >&2; echo "restart log lacks permission_source=relay" >&2; exit 1; }

printf 'PASS web-restart-keeps-permission\n'
