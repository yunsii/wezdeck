#!/usr/bin/env bash
set -euo pipefail

describe=0
if [[ "${1:-}" == --describe-launch ]]; then describe=1; shift; fi
probe=0
if [[ "${1:-}" == --probe ]]; then probe=1; shift; fi
if (( ! probe && $# < 2 )); then printf 'Usage: launch.sh [--describe-launch|--probe] TARGET TMUX_BIN [TMUX_ARGS...]\n' >&2; exit 2; fi
if (( ! probe )); then target="$1"; tmux_bin="$2"; shift 2; fi
repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../../../.." && pwd)"
source "$repo_root/scripts/runtime/windows-runtime-paths-lib.sh"
if [[ -z "${WSL_DISTRO_NAME:-}" ]]; then
  printf 'Windows Terminal requires WSL.\n' >&2
  exit 1
fi
windows_runtime_detect_paths 2>/dev/null || true
terminal_bin="${WEZDECK_WINDOWS_TERMINAL_EXE:-${WINDOWS_LOCALAPPDATA_WSL:-}/Microsoft/WindowsApps/wt.exe}"
if [[ ! -x "$terminal_bin" ]]; then
  printf 'Windows Terminal executable not found: %s\n' "$terminal_bin" >&2
  exit 1
fi
if (( probe )); then exit 0; fi
wsl_bin="$(command -v wsl.exe || printf '%s' /mnt/c/Windows/System32/wsl.exe)"
wsl_bin="$(wslpath -w "$wsl_bin")"
args=(-w new new-tab --title WezDeck --suppressApplicationTitle
  "$wsl_bin" --distribution "$WSL_DISTRO_NAME" --exec env -u TMUX -u TMUX_PANE
  "$tmux_bin" "$@" attach-session -t "$target")
if (( describe )); then
  jq -cn --arg exe "$(wslpath -w "$terminal_bin")" '{exe: $exe, args: $ARGS.positional}' --args -- "${args[@]}"
else
  exec "$terminal_bin" "${args[@]}"
fi
