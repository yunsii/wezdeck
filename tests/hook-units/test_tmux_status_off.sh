#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
test_root="$(mktemp -d /tmp/wezdeck-status-off.XXXXXX)"
socket="$test_root/tmux.sock"
trap 'tmux -S "$socket" kill-server 2>/dev/null || true; rm -rf "$test_root"' EXIT

tmux -S "$socket" -f /dev/null new-session -d -s probe -x 80 -y 24
tmux -S "$socket" set -g status 3
tmux -S "$socket" set -g window-style 'bg=#111111'
tmux -S "$socket" source-file "$repo_root/tmux.conf"
[[ "$(tmux -S "$socket" show -gv status)" == off ]]
for option in window-style window-active-style; do
  [[ "$(tmux -S "$socket" show -gv "$option")" == 'bg=default,fg=default' ]]
done

tmux -S "$socket" set-option -t probe status on
tmux -S "$socket" set-option -t probe @tmux_status_override_line_0 'creating'
TMUX="$socket,0,0" bash "$repo_root/scripts/dev/reload-tmux.sh" >/dev/null
[[ -z "$(tmux -S "$socket" show-options -qv -t probe status)" ]]
[[ -z "$(tmux -S "$socket" show-options -qv -t probe @tmux_status_override_line_0)" ]]
[[ "$(tmux -S "$socket" show -gv status)" == off ]]
printf 'PASS tmux status disabled across reload\n'
