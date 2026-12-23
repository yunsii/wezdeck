#!/usr/bin/env bash
# A cold WSL start rebuilds managed windows and marks an active turn interrupted.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/../lib.sh"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/../../../scripts/runtime/tmux-worktree-lib.sh"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/../../../scripts/runtime/agent-session-resolve.sh"

tmux_test_setup
trap tmux_test_teardown EXIT

export XDG_STATE_HOME="$TEST_ROOT/state"
export WEZDECK_TMUX_SESSIONS_FILE="$TEST_ROOT/tmux-sessions.json"
export WEZDECK_ATTENTION_STATE_PATH="$TEST_ROOT/attention.json"
export WEZTERM_ATTENTION_LOCK_FILE="$TEST_ROOT/attention.lock"
export WEZDECK_AGENT_SESSION_PINS_PATH="$TEST_ROOT/pins.json"
export WEZDECK_REPO="$TEST_ROOT/config"
mkdir -p "$WEZDECK_REPO/config" "$TEST_ROOT/main"
printf 'WT_PROVIDER_AGENT_PROFILE_CODEX_RESUME_COMMAND=%s\n' "$TEST_SHIM_DIR/codex 300" \
  > "$WEZDECK_REPO/config/worktree-task.env"
printf 'WT_PROVIDER_AGENT_PROFILE_CLAUDE_KIMI_RESUME_COMMAND=%s\n' "$TEST_SHIM_DIR/claude 300" \
  >> "$WEZDECK_REPO/config/worktree-task.env"
cp /bin/sleep "$TEST_SHIM_DIR/codex"
cp /bin/sleep "$TEST_SHIM_DIR/claude"
git -C "$TEST_ROOT/main" init -q
git -C "$TEST_ROOT/main" config user.email test@example.com
git -C "$TEST_ROOT/main" config user.name test
printf 'seed\n' > "$TEST_ROOT/main/README"
git -C "$TEST_ROOT/main" add README
git -C "$TEST_ROOT/main" commit -qm seed
git -C "$TEST_ROOT/main" worktree add -q -b linked "$TEST_ROOT/linked"

session=test-managed
tmux new-session -d -s "$session" -n main -c "$TEST_ROOT/main" 'exec sleep 300'
tmux_worktree_set_session_metadata "$session" config managed
first="$(tmux display-message -p -t "$session" '#{window_id}')"
tmux_worktree_set_window_metadata "$first" managed_primary "$TEST_ROOT/main" main 'exec sleep 300' managed_two_pane
tmux split-window -d -h -t "$first" -c "$TEST_ROOT/main" 'exec sleep 300'
second="$(tmux new-window -d -P -F '#{window_id}' -t "$session:" -n linked -c "$TEST_ROOT/linked" "$TEST_SHIM_DIR/codex 300")"
tmux_worktree_set_window_metadata "$second" managed_primary "$TEST_ROOT/linked" linked "$TEST_SHIM_DIR/codex 300" managed_two_pane
old_pane="$(tmux list-panes -t "$second" -F '#{pane_id}' | head -n 1)"
tmux split-window -d -h -t "$old_pane" -c "$TEST_ROOT/linked" 'exec sleep 300'
tmux select-pane -t "$second.1"
tmux set-option -p -t "$old_pane" @wezterm_pane_role agent-cli:codex
third="$(tmux new-window -d -P -F '#{window_id}' -t "$session:" -n linked-debug -c "$TEST_ROOT/linked" 'exec sleep 300')"
tmux_worktree_set_window_metadata "$third" managed_primary "$TEST_ROOT/linked" linked-debug 'exec sleep 300' managed_two_pane
other_sid=55555555-6666-7777-8888-999999999999
third_pane="$(tmux list-panes -t "$third" -F '#{pane_id}' | head -n 1)"
tmux respawn-pane -k -t "$third_pane" -c "$TEST_ROOT/linked" "$TEST_SHIM_DIR/codex 300"
tmux set-option -p -t "$third_pane" @wezterm_pane_role agent-cli:codex
tmux set-option -p -t "$third_pane" @wezterm_agent_session_id "$other_sid"
agent_session_pin_pane "$old_pane" sid-cold codex "$TEST_ROOT/linked"
agent_session_pin_pane "$third_pane" "$other_sid" codex "$TEST_ROOT/linked"
tmux_test_assert_eq $'sid-cold\tcodex' "$(agent_session_pin_get "$TEST_ROOT/linked" primary "$old_pane")" \
  'first window keeps its own durable pin'
tmux_test_assert_eq "$other_sid" "$(agent_session_pin_get "$TEST_ROOT/linked" primary "$third_pane" | cut -f1)" \
  'second window cannot inherit the first conversation'

history_sid=aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee
mkdir -p "$HOME/.codex/sessions/2026/11/29"
printf '{"type":"session_meta","payload":{"id":"%s","cwd":"%s"}}\n' "$history_sid" "$TEST_ROOT/linked" \
  > "$HOME/.codex/sessions/2026/11/29/rollout-2026-11-29T00-00-00-$history_sid.jsonl"
shell_window="$(tmux new-window -d -P -F '#{window_id}' -t "$session:" -n linked-shell -c "$TEST_ROOT/linked" 'exec bash')"
tmux_worktree_set_window_metadata "$shell_window" managed_primary "$TEST_ROOT/linked" linked-shell 'exec bash' managed_two_pane
shell_pane="$(tmux list-panes -t "$shell_window" -F '#{pane_id}' | head -n 1)"
tmux set-option -p -t "$shell_pane" @wezterm_pane_role agent-cli:grok
agent_session_pin_put "$TEST_ROOT/linked" primary stale-shared-sid codex
tmux_test_assert_eq '' "$(agent_session_pin_get "$TEST_ROOT/linked" primary "$shell_pane")" \
  'a third window must not inherit an ambiguous legacy cwd pin'
agent_session_pin_pane "$shell_pane" "$history_sid" codex "$TEST_ROOT/linked"
kimi_sid=bbbbbbbb-cccc-dddd-eeee-ffffffffffff
kimi_encoded="$(agent_session_claude_project_dir_name "$TEST_ROOT/linked")"
mkdir -p "$HOME/.config/claude-profiles/kimi-home/projects/$kimi_encoded"
printf '{"cwd":"%s"}\n' "$TEST_ROOT/linked" > "$HOME/.config/claude-profiles/kimi-home/projects/$kimi_encoded/$kimi_sid.jsonl"
kimi_window="$(tmux new-window -d -P -F '#{window_id}' -t "$session:" -n linked-kimi -c "$TEST_ROOT/linked" 'exec bash')"
tmux_worktree_set_window_metadata "$kimi_window" managed_primary "$TEST_ROOT/linked" linked-kimi 'exec bash' managed_two_pane
kimi_pane="$(tmux list-panes -t "$kimi_window" -F '#{pane_id}' | head -n 1)"
tmux set-option -p -t "$kimi_pane" @wezterm_pane_role agent-cli:claude_kimi
agent_session_pin_pane "$kimi_pane" "$kimi_sid" claude "$TEST_ROOT/linked"
duplicate_window="$(tmux new-window -d -P -F '#{window_id}' -t "$session:" -n linked-kimi-duplicate -c "$TEST_ROOT/linked" 'exec bash')"
tmux_worktree_set_window_metadata "$duplicate_window" managed_primary "$TEST_ROOT/linked" linked-kimi-duplicate 'exec bash' managed_two_pane
duplicate_pane="$(tmux list-panes -t "$duplicate_window" -F '#{pane_id}' | head -n 1)"
tmux set-option -p -t "$duplicate_pane" @wezterm_pane_role agent-cli:claude_kimi
agent_session_pin_pane "$duplicate_pane" "$kimi_sid" claude "$TEST_ROOT/linked"
tmux select-window -t "$second"
tmux new-session -d -s wezdeck_recovered_example -n recovered -c "$TEST_ROOT/linked" 'exec sleep 300'
tmux new-session -d -s worktree_task_task_example -n task -c "$TEST_ROOT/linked" 'exec sleep 300'
agent_session_pin_put "$TEST_ROOT/linked" primary sid-cold codex
printf '%s\n' '{"version":1,"rev":1,"entries":{"sid-cold":{"session_id":"sid-cold","status":"running","ts":1234,"turn_started":1234,"tmux_pane":"%999"}},"recent":[]}' \
  > "$WEZDECK_ATTENTION_STATE_PATH"

pending_sid=pending-11111111-2222-3333-4444-555555555555
pending_window="$(tmux new-window -d -P -F '#{window_id}' -t "$session:" -n pending-draft -c "$TEST_ROOT/linked" "$TEST_SHIM_DIR/codex 300")"
pending_pane="$(tmux list-panes -t "$pending_window" -F '#{pane_id}')"
pending_socket="$(tmux display-message -p -t "$pending_pane" '#{socket_path}')"
jq --arg sid "$pending_sid" --arg socket "$pending_socket" --arg session "$session" \
  --arg window "$pending_window" --arg pane "$pending_pane" --argjson now "$(date +%s%3N)" \
  '.recent += [{session_id:"previous-codex",cleared_to:$sid,tmux_socket:$socket,tmux_session:$session,
    tmux_window:$window,tmux_window_name:"pending-draft",tmux_pane:$pane,agent_name:"codex",archived_ts:$now}]' \
  "$WEZDECK_ATTENTION_STATE_PATH" > "$TEST_ROOT/attention.tmp"
mv "$TEST_ROOT/attention.tmp" "$WEZDECK_ATTENTION_STATE_PATH"

persist="$SCRIPT_DIR/../../../scripts/runtime/tmux-session-persist.sh"
mkdir -p "$HOME/.config/wezdeck/agent-profiles"
printf '%s\n' '{"disabled":true}' > "$HOME/.config/wezdeck/agent-profiles/claude_kimi.json"
bash "$persist" save
tmux_test_assert_eq shell "$(jq -r '.sessions[0].windows[] | select(.name == "linked-kimi") | .panes[0].kind' "$WEZDECK_TMUX_SESSIONS_FILE")" \
  'disabled profile remains a shell on cold restore'
tmux set-window-option -t "$kimi_window" @wezdeck_debug_unavailable 1
tmux_test_assert_eq 1 "$(tmux show-window-options -v -t "$kimi_pane" @wezdeck_debug_unavailable)" \
  'debug override must be visible from the pane target'
bash "$persist" save
tmux_test_assert_eq agent "$(jq -r '.sessions[0].windows[] | select(.name == "linked-kimi") | .panes[0].kind' "$WEZDECK_TMUX_SESSIONS_FILE")" \
  'explicit group debug keeps a disabled profile interactive in the snapshot'
tmux_test_assert_eq true "$(jq -r '.sessions[0].windows[] | select(.name == "linked-kimi") | .panes[0].debug_unavailable' "$WEZDECK_TMUX_SESSIONS_FILE")" \
  'debug override is scoped to its pane snapshot'
tmux set-window-option -t "$kimi_window" -u @wezdeck_debug_unavailable
rm "$HOME/.config/wezdeck/agent-profiles/claude_kimi.json"
bash "$persist" save
tmux_test_assert_eq 7 "$(jq '.sessions[0].windows | length' "$WEZDECK_TMUX_SESSIONS_FILE")" 'snapshot must contain same-root debug and shell windows'
tmux_test_assert_eq "$other_sid" "$(jq -r '.sessions[0].windows[] | select(.name == "linked-debug") | .panes[0].sid' "$WEZDECK_TMUX_SESSIONS_FILE")" \
  'pane-local session id must beat a shared worktree-slot pin'
tmux_test_assert_eq "$history_sid" "$(jq -r '.sessions[0].windows[] | select(.name == "linked-shell") | .panes[0].sid' "$WEZDECK_TMUX_SESSIONS_FILE")" \
  'shell pane keeps transcript-backed historical session id'
tmux_test_assert_eq agent "$(jq -r '.sessions[0].windows[] | select(.name == "linked-shell") | .panes[0].kind' "$WEZDECK_TMUX_SESSIONS_FILE")" \
  'verified shell conversation restarts as an interactive agent'
tmux_test_assert_eq claude_kimi "$(jq -r '.sessions[0].windows[] | select(.name == "linked-kimi") | .panes[0].history_profile' "$WEZDECK_TMUX_SESSIONS_FILE")" \
  'shell snapshot retains its Claude backend variant'
tmux_test_assert_eq 3 "$(jq '.sessions | length' "$WEZDECK_TMUX_SESSIONS_FILE")" 'snapshot must include recovered and Web-created project sessions'
activation="$(bash "$persist" activate)"
[[ "$activation" == *'activated=2 '* ]] || {
  printf 'expected two existing shell agents to resume: %s\n' "$activation" >&2
  exit 1
}
[[ "$activation" == *'duplicate=1' ]] || {
  printf 'same conversation must not start in two windows: %s\n' "$activation" >&2
  exit 1
}
tmux_test_assert_eq claude_kimi "$(tmux show-window-options -v -t "$kimi_window" @wezterm_window_agent_profile)" \
  'existing Kimi window keeps its driver on resume'
tmux_test_assert_eq "$pending_sid" "$(jq -r '.sessions[].windows[] | select(.name == "pending-draft") | .panes[0].sid' "$WEZDECK_TMUX_SESSIONS_FILE")" \
  'blank Web conversation keeps its draft key in the snapshot'
tmux kill-server
snapshot_before="$(sha256sum "$WEZDECK_TMUX_SESSIONS_FILE")"
bash "$persist" save
tmux_test_assert_eq "$snapshot_before" "$(sha256sum "$WEZDECK_TMUX_SESSIONS_FILE")" 'missing tmux server must preserve snapshot'
printf '%s\n' '{"disabled":true}' > "$HOME/.config/wezdeck/agent-profiles/claude_kimi.json"
bash "$persist" restore
restored_pending="$(tmux list-panes -t "$session:pending-draft" -F '#{pane_id}')"
tmux_test_assert_eq "$restored_pending" "$(jq -r --arg sid "$pending_sid" '.recent[] | select(.cleared_to == $sid) | .tmux_pane' "$WEZDECK_ATTENTION_STATE_PATH")" \
  'blank Web conversation rebinds the same draft key to its new pane'
tmux display-message -p -t "$restored_pending" '#{pane_start_command}' | grep -Fq WEZDECK_FORCE_FRESH_SESSION=1
tmux has-session -t =worktree_task_task_example

tmux_test_assert_eq 7 "$(tmux list-windows -t "$session" -F '#{window_id}' | wc -l)" 'restore must recreate all windows'
restored_other="$(tmux list-panes -t "$session:linked-debug" -F '#{pane_id}' | head -n 1)"
tmux_test_assert_eq "$other_sid" "$(tmux show-options -p -v -t "$restored_other" @wezterm_agent_session_id)" \
  'two agent windows on one worktree must keep separate conversations'
restored_shell="$(tmux list-panes -t "$session:linked-shell" -F '#{pane_id}' | head -n 1)"
tmux_test_assert_eq "$history_sid" "$(tmux show-options -p -v -t "$restored_shell" @wezterm_agent_session_id)" \
  'read-only shell history survives cold restore'
tmux_test_assert_eq "$restored_shell" "$(jq -r --arg sid "$history_sid" '.entries[$sid].tmux_pane' "$WEZDECK_ATTENTION_STATE_PATH")" \
  'shell history is rebound into the session catalog'
tmux_test_assert_eq bash "$(tmux display-message -p -t "$restored_shell" '#{pane_current_command}')" \
  'a saved agent with a transcript restores dormant instead of starting at boot'
tmux_test_assert_eq 1 "$(tmux show-options -p -v -q -t "$restored_shell" @wezdeck_dormant)" \
  'dormant pane is marked so the Web resumes it on open'
tmux_test_assert_eq agent-cli:codex "$(tmux show-options -p -v -t "$restored_shell" @wezterm_pane_role)" \
  'dormant pane keeps its agent profile for the later resume'
tmux_test_assert_eq '' "$(tmux show-options -p -v -q -t "$restored_other" @wezdeck_dormant)" \
  'an agent without a transcript still starts and is not marked dormant'
restored_kimi="$(tmux list-panes -t "$session:linked-kimi" -F '#{pane_id}' | head -n 1)"
tmux_test_assert_eq agent-cli:claude_kimi "$(tmux show-options -p -v -t "$restored_kimi" @wezterm_pane_role)" \
  'shell restore retains the Kimi avatar badge'
tmux_test_assert_eq bash "$(tmux display-message -p -t "$restored_kimi" '#{pane_current_command}')" \
  'a profile disabled after snapshot remains a shell'
rm "$HOME/.config/wezdeck/agent-profiles/claude_kimi.json"
activation="$(bash "$persist" activate)"
[[ "$activation" == *'activated=2 '* ]] || {
  printf 'operator activate should start the re-enabled Kimi and the dormant Codex: %s\n' "$activation" >&2
  exit 1
}
restored_duplicate="$(tmux list-panes -t "$session:linked-kimi-duplicate" -F '#{pane_id}' | head -n 1)"
tmux_test_assert_eq '' "$(tmux show-options -p -v -q -t "$restored_duplicate" @wezterm_agent_session_id 2>/dev/null || true)" \
  'second window with the same conversation stays a shell'
tmux_test_assert_eq claude_kimi "$(tmux show-window-options -v -t "$session:linked-kimi" @wezterm_window_agent_profile)" \
  'F5 keeps the original Kimi driver after cold restore'
tmux display-message -p -t "$restored_other" '#{pane_start_command}' | grep -Fq "WEZDECK_RESUME_SESSION_ID=$other_sid"
tmux has-session -t wezdeck_recovered_example
tmux_test_assert_eq linked "$(tmux display-message -p -t "$session" '#{window_name}')" 'restore must select previous active window'
new_pane="$(tmux list-panes -t "$session:linked" -F '#{pane_id}' | head -n 1)"
tmux_test_assert_eq 2 "$(tmux list-panes -t "$session:linked" -F '#{pane_id}' | wc -l)" 'restore must recreate secondary pane'
tmux_test_assert_eq 1 "$(tmux display-message -p -t "$session:linked.1" '#{pane_active}')" 'restore must keep focused pane'
tmux_test_assert_eq 'sid-cold/1234' "$(tmux show-options -p -v -t "$new_pane" @wezdeck_interrupted_turn)" 'running turn needs interruption marker'
tmux_test_assert_eq "$new_pane" "$(jq -r '.entries["sid-cold"].tmux_pane' "$WEZDECK_ATTENTION_STATE_PATH")" 'attention entry must follow new pane'
tmux_test_assert_eq idle "$(jq -r '.entries["sid-cold"].status' "$WEZDECK_ATTENTION_STATE_PATH")" \
  'interrupted turn becomes idle in the persisted attention state'
bash "$persist" restore
tmux_test_assert_eq 7 "$(tmux list-windows -t "$session" -F '#{window_id}' | wc -l)" 'repeated restore must be idempotent'
tmux set-window-option -t "$session:linked-kimi" @wezdeck_debug_unavailable 1
bash "$persist" save
printf '%s\n' '{"disabled":true}' > "$HOME/.config/wezdeck/agent-profiles/claude_kimi.json"
tmux kill-server
bash "$persist" restore
restored_kimi="$(tmux list-panes -t "$session:linked-kimi" -F '#{pane_id}' | head -n 1)"
tmux_test_assert_eq 1 "$(tmux show-window-options -v -t "$restored_kimi" @wezdeck_debug_unavailable)" \
  'cold restore retains the scoped unavailable-debug override'
tmux_test_assert_eq claude_kimi "$(tmux show-window-options -v -t "$restored_kimi" @wezterm_window_agent_profile)" \
  'disabled debug window keeps the selected driver after restart'
rm "$HOME/.config/wezdeck/agent-profiles/claude_kimi.json"

# A dirty worktree's live Grok wrapper can have no attention hook after a
# restart. Reconcile imports the cwd-scoped conversation without a prompt.
DIRTY_ROOT="$TEST_ROOT/dirty"
mkdir -p "$DIRTY_ROOT"
git -C "$DIRTY_ROOT" init -q
git -C "$DIRTY_ROOT" config user.email test@example.com
git -C "$DIRTY_ROOT" config user.name test
printf 'seed\n' > "$DIRTY_ROOT/README"
git -C "$DIRTY_ROOT" add README
git -C "$DIRTY_ROOT" commit -qm seed
printf 'changed\n' >> "$DIRTY_ROOT/README"
cp /bin/sleep "$TEST_SHIM_DIR/grok.real"
dirty_pane="$(tmux new-session -d -P -F '#{pane_id}' -s wezterm_work_dirty -n dirty -c "$DIRTY_ROOT" \
  "bash -c '$TEST_SHIM_DIR/grok.real 300 & wait'")"
tmux set-option -p -t "$dirty_pane" @wezterm_pane_role agent-cli:grok
dirty_sid=11111111-2222-3333-4444-555555555555
encoded_root="$(python3 -c 'import sys,urllib.parse; print(urllib.parse.quote(sys.argv[1],safe=""))' "$DIRTY_ROOT")"
mkdir -p "$HOME/.grok/sessions/$encoded_root/$dirty_sid"
bash "$persist" reconcile
tmux_test_assert_eq idle "$(jq -r --arg sid "$dirty_sid" '.entries[$sid].status' "$WEZDECK_ATTENTION_STATE_PATH")" \
  'dirty untracked agent must appear as idle in attention'
tmux_test_assert_eq "$dirty_sid" "$(tmux show-options -p -v -t "$dirty_pane" @wezterm_agent_session_id)" \
  'imported agent must pin its conversation to the pane'
clean_pane="$(tmux new-window -d -P -F '#{pane_id}' -t "$session:" -n clean-grok -c "$TEST_ROOT/main" \
  "bash -c '$TEST_SHIM_DIR/grok.real 300 & wait'")"
tmux set-option -p -t "$clean_pane" @wezterm_pane_role agent-cli:grok
clean_root="$(python3 -c 'import sys,urllib.parse; print(urllib.parse.quote(sys.argv[1],safe=""))' "$TEST_ROOT/main")"
mkdir -p "$HOME/.grok/sessions/$clean_root/22222222-3333-4444-5555-666666666666"
tmux_test_assert_eq imported=0 "$(bash "$persist" reconcile)" 'reconcile must not duplicate the imported entry'
tmux_test_assert_eq 0 "$(jq '[.entries // {} | .[] | select(.tmux_pane == "'$clean_pane'")] | length' "$WEZDECK_ATTENTION_STATE_PATH")" \
  'clean untracked agent must not be imported'

clean_sid=33333333-4444-5555-6666-777777777777
pinned_pane="$(tmux new-window -d -P -F '#{pane_id}' -t "$session:" -n clean-pinned -c "$TEST_ROOT/main" \
  "$TEST_SHIM_DIR/codex 300")"
tmux set-option -p -t "$pinned_pane" @wezterm_pane_role agent-cli:codex
tmux set-option -p -t "$pinned_pane" @wezterm_agent_session_id "$clean_sid"
running_sid=44444444-5555-6666-7777-888888888888
running_pane="$(tmux new-window -d -P -F '#{pane_id}' -t "$session:" -n running-pinned -c "$TEST_ROOT/main" \
  "$TEST_SHIM_DIR/codex 300")"
tmux set-option -p -t "$running_pane" @wezterm_pane_role agent-cli:codex
tmux set-option -p -t "$running_pane" @wezterm_agent_session_id "$running_sid"
state_tmp="$(mktemp "$TEST_ROOT/attention.XXXXXX")"
jq --arg sid "$running_sid" '.entries[$sid] = {session_id:$sid,status:"running",ts:123,turn_started:123,tmux_pane:""}' \
  "$WEZDECK_ATTENTION_STATE_PATH" > "$state_tmp"
mv "$state_tmp" "$WEZDECK_ATTENTION_STATE_PATH"
tmux_test_assert_eq imported=2 "$(bash "$persist" reconcile)" 'clean pinned agents must enter the Web attention catalog'
tmux_test_assert_eq "$pinned_pane" "$(jq -r --arg sid "$clean_sid" '.entries[$sid].tmux_pane' "$WEZDECK_ATTENTION_STATE_PATH")" \
  'clean pinned agent must bind to its current pane'
tmux_test_assert_eq "running|$running_pane" "$(jq -r --arg sid "$running_sid" '[.entries[$sid].status,.entries[$sid].tmux_pane]|join("|")' "$WEZDECK_ATTENTION_STATE_PATH")" \
  'rebind must preserve an active turn instead of marking it done'
tmux_test_assert_eq imported=0 "$(bash "$persist" reconcile)" 'repeated reconcile must not duplicate pinned sessions'

# A restart renumbers panes: another session's stale entry may still name the
# pane a resumed agent now runs in (2026-12-23, %41).
moved_sid=77777777-8888-9999-aaaa-bbbbbbbbbbbb
reused_sid=66666666-7777-8888-9999-aaaaaaaaaaaa
reused_pane="$(tmux new-window -d -P -F '#{pane_id}' -t "$session:" -n reused-pane -c "$TEST_ROOT/main" \
  "$TEST_SHIM_DIR/codex 300")"
tmux set-option -p -t "$reused_pane" @wezterm_pane_role agent-cli:codex
tmux set-option -p -t "$reused_pane" @wezterm_agent_session_id "$reused_sid"
reused_socket="$(tmux display-message -p -t "$reused_pane" '#{socket_path}')"
state_tmp="$(mktemp "$TEST_ROOT/attention.XXXXXX")"
jq --arg sid "$moved_sid" --arg pane "$reused_pane" --arg socket "$reused_socket" \
  '.entries[$sid] = {session_id:$sid,status:"done",ts:123,tmux_pane:$pane,tmux_socket:$socket}' \
  "$WEZDECK_ATTENTION_STATE_PATH" > "$state_tmp"
mv "$state_tmp" "$WEZDECK_ATTENTION_STATE_PATH"
out="$(bash "$persist" reconcile)"
tmux_test_assert_eq imported=1 "$out" \
  'a stale entry for another session on a renumbered pane must not hide the pane own pin'
tmux_test_assert_eq "$reused_pane" "$(jq -r --arg sid "$reused_sid" '.entries[$sid].tmux_pane' "$WEZDECK_ATTENTION_STATE_PATH")" \
  'the resumed agent must bind to the reused pane'
tmux_test_assert_eq imported=0 "$(bash "$persist" reconcile)" 'reconcile must stay idempotent after a renumbered pane'

printf 'PASS cold-restore-managed-sessions\n'
