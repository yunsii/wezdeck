#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
test_root="$(mktemp -d /tmp/wezdeck-minimal-status.XXXXXX)"
socket="$test_root/tmux.sock"
trap 'tmux -S "$socket" kill-server 2>/dev/null || true; rm -rf "$test_root"' EXIT

tmux -S "$socket" -f /dev/null new-session -d -s probe -n checkout -x 80 -y 24
tmux -S "$socket" set -g status 3
tmux -S "$socket" set -g window-style 'bg=#111111'
tmux -S "$socket" source-file "$repo_root/tmux.conf"

[[ "$(tmux -S "$socket" show -gv status)" == on ]]
for option in status-style window-style window-active-style; do
  [[ "$(tmux -S "$socket" show -gv "$option")" == 'bg=default,fg=default' ]]
done
rendered="$(tmux -S "$socket" display-message -p -t probe '#{E:status-format[0]}')"
[[ "$rendered" == *checkout* && "$rendered" != *'#('* ]]

tmux -S "$socket" set-option -t probe @tmux_status_override_line_0 'creating'
rendered="$(tmux -S "$socket" display-message -p -t probe '#{E:status-format[0]}')"
[[ "$rendered" == *creating* && "$rendered" != *checkout* ]]

tmux -S "$socket" set-option -t probe status 3
TMUX="$socket,0,0" bash "$repo_root/scripts/dev/reload-tmux.sh" >/dev/null
[[ -z "$(tmux -S "$socket" show-options -qv -t probe status)" ]]
[[ "$(tmux -S "$socket" show -gv status)" == on ]]
tmux -S "$socket" source-file "$repo_root/tmux.conf"
[[ "$(tmux -S "$socket" show -gv status)" == on ]]
printf 'PASS minimal tmux status\n'
