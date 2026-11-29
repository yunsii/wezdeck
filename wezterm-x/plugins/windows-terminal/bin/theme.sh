#!/usr/bin/env bash
set -euo pipefail

plugin_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
repo_root="$(cd "$plugin_dir/../../.." && pwd)"
source "$repo_root/scripts/runtime/windows-runtime-paths-lib.sh"
windows_runtime_detect_paths
settings="$WINDOWS_LOCALAPPDATA_WSL/Packages/Microsoft.WindowsTerminal_8wekyb3d8bbwe/LocalState/settings.json"
fragment="$WINDOWS_LOCALAPPDATA_WSL/Microsoft/Windows Terminal/Fragments/WezDeck/theme.json"
state="${XDG_STATE_HOME:-$HOME/.local/state}/wezdeck/windows-terminal-theme.json"
exec python3 "$plugin_dir/bin/theme.py" "$@" \
  --settings "$settings" --fragment "$fragment" --state "$state" --theme "$plugin_dir/theme.json"
