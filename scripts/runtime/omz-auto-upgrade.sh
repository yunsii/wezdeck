#!/usr/bin/env bash
# Upgrade oh-my-zsh in the background when its update is due, so no login
# shell ever stops at "[oh-my-zsh] Would you like to update? [Y/n]".
#
# An agent pane's login shell (`$SHELL -ilc`, tmux-agent run-pane-command)
# skips oh-my-zsh's own check (DISABLE_AUTO_UPDATE=true): nobody sees that
# prompt there and the Web session timed out waiting (2026-12-05). This runs
# the same upgrade instead — oh-my-zsh's `tools/upgrade.sh`, its lock
# (`$ZSH/log/update.lock`) and its stamp (`$ZSH_CACHE_DIR/.zsh-update`) — so
# interactive shells find it done too.
#
#   omz-auto-upgrade.sh            check, upgrade when due (call detached)
#
# Logs category=shell_rc: `omz upgrade done|failed|skipped` with
# duration_ms, from/to revision and the error's last line. A shell without
# oh-my-zsh, or an update not yet due, logs nothing.
set -u

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/runtime-log-lib.sh"

ZSH_DIR="${ZSH:-$HOME/.oh-my-zsh}"
[[ -f "$ZSH_DIR/tools/upgrade.sh" && -d "$ZSH_DIR/.git" ]] || exit 0
[[ -w "$ZSH_DIR" && -O "$ZSH_DIR" ]] || exit 0
command -v zsh >/dev/null 2>&1 || exit 0
command -v git >/dev/null 2>&1 || exit 0

cache_dir="${ZSH_CACHE_DIR:-$ZSH_DIR/cache}"
[[ -w "$cache_dir" ]] || cache_dir="${XDG_CACHE_HOME:-$HOME/.cache}/oh-my-zsh"
stamp="$cache_dir/.zsh-update"
today=$(($(date +%s) / 86400))
frequency="${UPDATE_ZSH_DAYS:-13}"

last_epoch=""
if [[ -f "$stamp" ]]; then
  last_epoch="$(sed -n 's/^LAST_EPOCH=\([0-9][0-9]*\).*/\1/p' "$stamp" | head -n 1)"
fi
# no stamp yet: oh-my-zsh writes one on its first interactive start
[[ -n "$last_epoch" ]] || exit 0
((today - last_epoch >= frequency)) || exit 0

lock="$ZSH_DIR/log/update.lock"
mkdir -p "$ZSH_DIR/log" 2>/dev/null || true
# a lock left over a day by a killed run is oh-my-zsh's own stale rule
if [[ -d "$lock" ]] && (($(date +%s) - $(stat -c %Y "$lock" 2>/dev/null || echo 0) > 86400)); then
  rm -rf "$lock"
fi
if ! mkdir "$lock" 2>/dev/null; then
  runtime_log_info shell_rc "omz upgrade skipped" "reason=locked" "days_since=$((today - last_epoch))"
  exit 0
fi
trap 'rm -rf "$lock"' EXIT

rev() { git -C "$ZSH_DIR" rev-parse --short HEAD 2>/dev/null || echo unknown; }
from="$(rev)"
start_ms="$(runtime_log_now_ms)"
output="$(LANG='' ZSH="$ZSH_DIR" timeout 300 zsh -f "$ZSH_DIR/tools/upgrade.sh" -i -v silent 2>&1)"
status=$?
to="$(rev)"
duration_ms="$(runtime_log_duration_ms "$start_ms")"

# stamp today either way: a failure is logged here, not re-asked every shell
printf 'LAST_EPOCH=%s\n' "$today" >"$stamp"

if ((status == 0)); then
  runtime_log_info shell_rc "omz upgrade done" "from=$from" "to=$to" \
    "changed=$([[ "$from" != "$to" ]] && echo 1 || echo 0)" "duration_ms=$duration_ms"
else
  error="$(printf '%s\n' "$output" | sed '/^[[:space:]]*$/d' | tail -n 1 | cut -c1-200)"
  runtime_log_warn shell_rc "omz upgrade failed" "from=$from" "exit_code=$status" \
    "duration_ms=$duration_ms" "error=$error"
fi
