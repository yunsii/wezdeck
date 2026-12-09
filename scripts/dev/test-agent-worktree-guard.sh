#!/usr/bin/env bash
# Checks scripts/runtime/agent-worktree-guard.sh on a throwaway tmux server:
# a second agent in a checkout is refused, other cases pass, and the mark
# clears. Usage: scripts/dev/test-agent-worktree-guard.sh
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd -P)"
guard="$repo/scripts/runtime/agent-worktree-guard.sh"
work="$(mktemp -d)"
sock="$work/sock"
trap 'tmux -S "$sock" kill-server 2>/dev/null || true; rm -rf "$work"' EXIT
export WEZTERM_RUNTIME_LOG_FILE="$work/runtime.log"
git init -q "$work/tree"
git init -q "$work/other"
# a fake agent binary named `claude` so pane_current_command reads like one
mkdir -p "$work/bin"
cp "$(command -v sleep)" "$work/bin/claude"

t() { tmux -S "$sock" "$@"; }
t new-session -d -s g -x 80 -y 20 -c "$work/tree" "$work/bin/claude 600"
first="$(t display-message -p -t g '#{pane_id}')"
t split-window -t g -c "$work/tree" "sleep 600"
second="$(t list-panes -t g -F '#{pane_id}' | tail -1)"
t split-window -t g -c "$work/other" "sleep 600"
third="$(t list-panes -t g -F '#{pane_id}' | tail -1)"

run() { # pane dir args... → exit status of the guard as that pane
  local pane="$1" dir="$2"
  shift 2
  (cd "$dir" && TMUX="$sock,0,0" TMUX_PANE="$pane" bash "$guard" "$@" 2>"$work/err") && echo 0 || echo $?
}
fail=0
expect() {
  if [[ "$2" != "$3" ]]; then
    printf 'FAIL %s: got %s want %s\n' "$1" "$2" "$3"
    fail=1
  else
    printf 'ok   %s\n' "$1"
  fi
}
sleep 0.3
expect "unmarked running agent blocks a second one" "$(run "$second" "$work/tree" claude)" 3
grep -q "already runs" "$work/err" && echo "ok   refusal message" || { echo "FAIL message"; fail=1; }
expect "claude -p passes" "$(run "$second" "$work/tree" claude -p hi)" 0
expect "claude update passes" "$(run "$second" "$work/tree" claude update)" 0
expect "codex exec passes" "$(run "$second" "$work/tree" codex exec x)" 0
expect "relaunch in the same pane passes" "$(run "$first" "$work/tree" claude)" 0
expect "same pane got marked" "$(t show-options -p -v -t "$first" @wezdeck_agent_tree)" "$(cd "$work/tree" && pwd -P)"
expect "another checkout passes" "$(run "$third" "$work/other" codex)" 0
expect "subdirectory counts as the checkout" "$(mkdir -p "$work/tree/sub"; run "$second" "$work/tree/sub" grok)" 3
expect "override passes" "$(WEZDECK_ALLOW_SHARED_WORKTREE=1 run "$second" "$work/tree" claude)" 0
# the agent exits (the pane runs a shell now): free again
t respawn-pane -k -t "$first" -c "$work/tree" "bash -c 'exec -a zsh sleep 600'"
sleep 0.3
expect "after the agent exits the checkout is free" "$(run "$second" "$work/tree" claude)" 0
grep -q "worktree_in_use" "$work/runtime.log" 2>/dev/null && echo "ok   refusal logged" || echo "note: runtime log not written (log lib path differs)"
exit $fail
