#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
test_root="$(mktemp -d /tmp/wezdeck-base-keys.XXXXXX)"
socket="$test_root/tmux.sock"
trap 'tmux -S "$socket" kill-server 2>/dev/null || true; rm -rf "$test_root"' EXIT

tmux -S "$socket" -f /dev/null new-session -d -s probe -x 80 -y 24
tmux -S "$socket" bind-key -n M-g display-message old
tmux -S "$socket" bind-key -n C-k switch-client -T command-chord
tmux -S "$socket" bind-key -T command-chord g display-message old
tmux -S "$socket" bind-key -T worktree-chord d display-message old
tmux -S "$socket" set -s 'user-keys[0]' '\e[20104~'
tmux -S "$socket" source-file "$repo_root/tmux.conf"

root_keys="$(tmux -S "$socket" list-keys -T root)"
for key in M-g M-G M-v M-o M-j M-k M-l M-L C-n C-k; do
  ! grep -Eq "[[:space:]]${key}[[:space:]]" <<< "$root_keys"
done
! tmux -S "$socket" list-keys -T command-chord 2>/dev/null | grep -q '^bind-key'
! tmux -S "$socket" list-keys -T worktree-chord 2>/dev/null | grep -q '^bind-key'
! tmux -S "$socket" show-options -s user-keys | grep -q '20104'
tmux -S "$socket" list-keys -T prefix | grep -q 'split-window'
[[ "$(tmux -S "$socket" show -gv set-clipboard)" == external ]]
printf 'PASS basic tmux bindings retained\n'
