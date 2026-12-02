#!/usr/bin/env bash
# Smoke the Windows Terminal launcher against an isolated tmux server.
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$repo_root/scripts/runtime/windows-shell-lib.sh"
mode="${1:-runtime}"
[[ "$mode" == runtime || "$mode" == --direct ]] || { printf 'Usage: check-windows-terminal.sh [--direct]\n' >&2; exit 2; }
test_root="$(mktemp -d /tmp/wezdeck-wt-smoke.XXXXXX)"
socket="$test_root/tmux.sock"
trap 'tmux -S "$socket" kill-server 2>/dev/null || true; rm -rf "$test_root"' EXIT

tmux -S "$socket" new-session -d -s wezdeck-wt-smoke -n agent 'sleep 45'
pane="$(tmux -S "$socket" display-message -p -t wezdeck-wt-smoke '#{pane_id}')"
launch="$(WEZDECK_TERMINAL_CLIENT_OVERRIDE=windows-terminal \
  "$repo_root/scripts/runtime/cli/wezdeck-terminal" --describe-launch "$pane" "$socket")"
if [[ "$mode" == --direct ]]; then
  WEZDECK_TERMINAL_CLIENT_OVERRIDE=windows-terminal \
    "$repo_root/scripts/runtime/cli/wezdeck-terminal" "$pane" "$socket"
else
  exe="$(jq -r '.exe' <<< "$launch")"
  arguments=()
  while IFS= read -r arg; do
    arguments+=("$(windows_powershell_quote "$arg")")
  done < <(jq -r '.args[]' <<< "$launch")
  printf -v argument_list '%s,' "${arguments[@]}"
  windows_run_powershell_command_utf8 \
    "Start-Process -FilePath $(windows_powershell_quote "$exe") -ArgumentList @(${argument_list%,}) | Out-Null"
fi

for (( attempt=0; attempt<40; attempt++ )); do
  if [[ -n "$(tmux -S "$socket" list-clients -F '#{client_name}' 2>/dev/null || true)" ]]; then
    printf 'PASS Windows Terminal attached to isolated tmux pane %s\n' "$pane"
    exit 0
  fi
  sleep 0.25
done
printf 'Windows Terminal did not attach to isolated tmux pane %s\n' "$pane" >&2
exit 1
