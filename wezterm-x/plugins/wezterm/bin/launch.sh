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
config="$repo_root/wezterm-x/terminal-client.lua"
child=(env -u TMUX -u TMUX_PANE)
if [[ -n "${WSL_DISTRO_NAME:-}" ]]; then
  windows_runtime_detect_paths 2>/dev/null || true
  terminal_bin="${WEZDECK_WEZTERM_EXE:-$(command -v wezterm-gui.exe || true)}"
  if [[ -z "$terminal_bin" ]]; then
    for candidate in /mnt/[a-z]/"Program Files/WezTerm/wezterm-gui.exe" \
      "${WINDOWS_USERPROFILE_WSL:-}/scoop/apps/wezterm/current/wezterm-gui.exe" \
      "${WINDOWS_LOCALAPPDATA_WSL:-}/Programs/WezTerm/wezterm-gui.exe" \
      "${WINDOWS_LOCALAPPDATA_WSL:-}/Microsoft/WinGet/Packages"/*/WezTerm*/wezterm-gui.exe; do
      [[ -f "$candidate" ]] || continue
      terminal_bin="$candidate"
      break
    done
  fi
  if (( ! probe )); then
    wsl_bin="$(command -v wsl.exe || printf '%s' /mnt/c/Windows/System32/wsl.exe)"
    child=("$(wslpath -w "$wsl_bin")" --distribution "$WSL_DISTRO_NAME" --exec "${child[@]}")
    config="$(wslpath -w "$config")"
  fi
else
  terminal_bin="${WEZDECK_WEZTERM_EXE:-$(command -v wezterm || true)}"
fi
if (( probe )); then exit 0; fi
if [[ -z "$terminal_bin" || ! -x "$terminal_bin" ]]; then
  printf 'WezTerm executable not found: %s\n' "$terminal_bin" >&2
  exit 1
fi
args=(--config-file "$config" start --always-new-process --no-auto-connect
  -- "${child[@]}" "$tmux_bin" "$@" attach-session -t "$target")
if (( describe )); then
  jq -cn --arg exe "$(wslpath -w "$terminal_bin")" '{exe: $exe, args: $ARGS.positional}' --args -- "${args[@]}"
else
  exec "$terminal_bin" "${args[@]}"
fi
