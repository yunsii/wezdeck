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
  fallback="$(runtime_env_read_key "${WEZTERM_WSL_SHARED_ENV:-$repo_root/wezterm-x/local/shared.env}" WEZDECK_TERMINAL_CLIENT 2>/dev/null || true)"
  state="$(terminal_client_state_file)"
  # Managed panes export shared.env, so the fallback arrives as a process
  # variable too; only a value other than the fallback is an explicit
  # override of the Web choice.
  if [[ -n "${WEZDECK_TERMINAL_CLIENT:-}" ]] &&
    [[ "$WEZDECK_TERMINAL_CLIENT" != "$fallback" || ! -f "$state" ]]; then
    printf '%s\n' "$WEZDECK_TERMINAL_CLIENT"
    return
  fi
  if [[ -f "$state" ]]; then
    selected="$(jq -er '.client | select(type == "string" and test("^[a-z0-9][a-z0-9-]*$"))' "$state")" || {
      printf 'Invalid terminal selection: %s\n' "$state" >&2
      return 1
    }
    printf '%s\n' "$selected"
    return
  fi
  printf '%s\n' "${fallback:-wezterm}"
}
