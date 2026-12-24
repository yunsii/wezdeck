#!/usr/bin/env bash
# After a reboot tmux renumbers panes. The prune must keep an entry whose
# session is still pinned by another pane, and archive one that is really gone.
set -euo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
tmp="$(mktemp -d)"
sock="$tmp/tmux.sock"
trap 'tmux -S "$sock" kill-server 2>/dev/null || true; rm -rf "$tmp"' EXIT
export WEZDECK_ATTENTION_STATE_PATH="$tmp/attention.json"
export WINDOWS_RUNTIME_STATE_WSL="$tmp" WINDOWS_LOCALAPPDATA_WSL="$tmp" WINDOWS_USERPROFILE_WSL="$tmp"
export XDG_STATE_HOME="$tmp/state"
# shellcheck source=/dev/null
source "$repo/scripts/runtime/attention-state-lib.sh"
# shellcheck source=/dev/null
source "$repo/scripts/runtime/attention-prune-lib.sh"

env -u TMUX tmux -S "$sock" -f /dev/null new-session -d -s work 'sleep 60'
pane="$(tmux -S "$sock" list-panes -a -F '#{pane_id}')"
tmux -S "$sock" set-option -p -t "$pane" @wezterm_agent_session_id sid-moved
jq -n --arg s "$sock" --arg p "$pane" '{version:1,rev:0,recent:[],entries:(
  [["sid-moved","%9991"],["sid-gone","%9992"],["sid-here",$p]]
  | map({key:.[0],value:{session_id:.[0],tmux_socket:$s,tmux_session:"work",tmux_pane:.[1],status:"done",ts:1}})
  | from_entries)}' >"$WEZDECK_ATTENTION_STATE_PATH"

attention_state_prune "$(attention_state_collect_alive_panes)"
jq -e '(.entries | keys) == ["sid-here","sid-moved"] and [.recent[].session_id] == ["sid-gone"]' \
  "$WEZDECK_ATTENTION_STATE_PATH" >/dev/null || { cat "$WEZDECK_ATTENTION_STATE_PATH"; exit 1; }
printf 'PASS attention-prune-pinned\n'
