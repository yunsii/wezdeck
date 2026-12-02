#!/usr/bin/env bash
# Selection shared by the Web host action, terminal launcher and runtime sync.

terminal_client_state_file() {
  if [[ -n "${WEZDECK_TERMINAL_CLIENT_STATE:-}" ]]; then
    printf '%s\n' "$WEZDECK_TERMINAL_CLIENT_STATE"
    return
  fi
  if [[ -n "${WSL_DISTRO_NAME:-}" ]]; then
    source "$(dirname "${BASH_SOURCE[0]}")/windows-runtime-paths-lib.sh"
    windows_runtime_detect_paths
    printf '%s/state/terminal-client/selection.json\n' "$WINDOWS_RUNTIME_STATE_WSL"
  else
    printf '%s/.local/state/wezdeck/terminal-client.json\n' "$HOME"
  fi
}

terminal_client_selected() {
  local repo_root="${1:?missing repo root}" state selected fallback
  # Read the configuration on every call. WEZDECK_TERMINAL_CLIENT is a
  # shared.env key, and managed panes export shared.env: a process value is
  # whatever the file said when the pane started, not a choice. Tests and
  # smoke scripts force a client with WEZDECK_TERMINAL_CLIENT_OVERRIDE.
  if [[ -n "${WEZDECK_TERMINAL_CLIENT_OVERRIDE:-}" ]]; then
    printf '%s\n' "$WEZDECK_TERMINAL_CLIENT_OVERRIDE"
    return
  fi
  state="$(terminal_client_state_file)"
  if [[ -f "$state" ]]; then
    selected="$(jq -er '.client | select(type == "string" and test("^[a-z0-9][a-z0-9-]*$"))' "$state")" || {
      printf 'Invalid terminal selection: %s\n' "$state" >&2
      return 1
    }
    printf '%s\n' "$selected"
    return
  fi
  fallback="$(runtime_env_read_key "${WEZTERM_WSL_SHARED_ENV:-$repo_root/wezterm-x/local/shared.env}" WEZDECK_TERMINAL_CLIENT 2>/dev/null || true)"
  printf '%s\n' "${fallback:-wezterm}"
}
