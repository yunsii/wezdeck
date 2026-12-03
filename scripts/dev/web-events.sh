#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# shellcheck source=scripts/runtime/windows-runtime-paths-lib.sh
. "$repo_root/scripts/runtime/windows-runtime-paths-lib.sh"
windows_runtime_detect_paths || { printf 'Windows Runtime path unavailable\n' >&2; exit 1; }
# the POSIX entry (wezdeck-local.service) writes the WSL copy; the Windows
# Runtime's one holds what it took while the POSIX entry was down / older
log="$HOME/.local/state/wezterm-runtime/logs/web-client.log"
win_log="$WINDOWS_RUNTIME_STATE_WSL/logs/web-client.log"
relay_log="$HOME/.local/state/wezterm-runtime/logs/relay.log"
[[ -f "$log" || -f "$win_log" ]] || { printf 'No local Web events yet: %s, %s\n' "$log" "$win_log" >&2; exit 1; }

if [[ $# -gt 0 ]]; then
  grep -F -- "$1" "$log" "$log".[1-3] "$win_log" "$win_log".[1-3] "$relay_log" "$relay_log".[1-6] 2>/dev/null || true
else
  cat "$log" "$win_log" 2>/dev/null | sort | tail -n 200
fi
