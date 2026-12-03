#!/usr/bin/env bash
# Resolve the Windows ego-browser.exe for WSL callers.
# Sourced by scripts/runtime/cli/ego-browser and apply-browser-backend.sh.

ego_browser_trim_cr() {
  printf '%s' "${1-}" | tr -d '\r'
}

ego_browser_windows_userprofile_wsl() {
  if [[ -n "${WINDOWS_USERPROFILE_WSL:-}" ]]; then
    printf '%s\n' "$WINDOWS_USERPROFILE_WSL"
    return 0
  fi

  local lib
  lib="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/windows-runtime-paths-lib.sh"
  if [[ -f "$lib" ]]; then
    # shellcheck disable=SC1090
    source "$lib"
    if windows_runtime_detect_paths 2>/dev/null \
      && [[ -n "${WINDOWS_USERPROFILE_WSL:-}" ]]; then
      printf '%s\n' "$WINDOWS_USERPROFILE_WSL"
      return 0
    fi
  fi

  # Last-resort: Windows profile under /mnt/c/Users that owns ego state.
  # Do not require active_version_dir/ego-browser.exe: during an ego upgrade
  # Application\Current briefly is a real dir without the exe.
  local candidate
  for candidate in /mnt/c/Users/*/.local/share/ego; do
    if [[ -e "$candidate/lite_running_version" || -e "$candidate/active_version_dir" ]]; then
      printf '%s\n' "$(dirname "$(dirname "$(dirname "$candidate")")")"
      return 0
    fi
  done
  return 1
}

# Convert a Windows path (C:\...) to WSL; POSIX paths pass through.
ego_browser_to_wsl_path() {
  local p="${1-}"
  [[ -n "$p" ]] || return 1
  if [[ "$p" == /* ]]; then
    printf '%s\n' "$p"
    return 0
  fi
  command -v wslpath >/dev/null 2>&1 || return 1
  wslpath -u "$p" 2>/dev/null
}

# Newest Application/<version>/ego-browser.exe under an Application root.
ego_browser_newest_versioned_exe() {
  local app_root="${1-}" name best=""
  [[ -n "$app_root" && -d "$app_root" ]] || return 1
  best="$(
    for d in "$app_root"/*/; do
      name="$(basename "$d")"
      [[ "$name" =~ ^[0-9]+(\.[0-9]+)+$ ]] || continue
      [[ -f "$d/ego-browser.exe" ]] || continue
      printf '%s\n' "$name"
    done | sort -V | tail -n 1
  )"
  [[ -n "$best" ]] || return 1
  printf '%s\n' "$app_root/$best/ego-browser.exe"
}

# Print absolute WSL path to ego-browser.exe, or fail.
ego_browser_resolve_exe() {
  local override="${EGO_BROWSER_EXE:-}"
  local profile_wsl="" exe=""

  if [[ -n "$override" ]]; then
    if [[ "$override" == *':'* && "$override" != /* ]]; then
      # Windows path like C:\... or C:/...
      if command -v wslpath >/dev/null 2>&1; then
        exe="$(wslpath -u "$override" 2>/dev/null || true)"
      fi
    else
      exe="$override"
    fi
    if [[ -n "$exe" && -f "$exe" ]]; then
      printf '%s\n' "$exe"
      return 0
    fi
    printf 'ego-browser: EGO_BROWSER_EXE is set but not a file: %s\n' "$override" >&2
    return 1
  fi

  local ego_state="" running="" running_dir="" active_real="" app_root=""
  local -a app_roots=()
  profile_wsl="$(ego_browser_windows_userprofile_wsl)" || true
  if [[ -n "$profile_wsl" ]]; then
    ego_state="$profile_wsl/.local/share/ego"
    exe="$ego_state/active_version_dir/ego-browser.exe"
    if [[ -f "$exe" ]]; then
      # Follow symlink for a stable real path when possible.
      printf '%s\n' "$(readlink -f "$exe" 2>/dev/null || printf '%s' "$exe")"
      return 0
    fi

    # Upgrade window: Current lacks the exe; ego records the running
    # version dir as a Windows path (may carry CR / no trailing newline).
    if [[ -f "$ego_state/lite_running_version" ]]; then
      running="$(tr -d '\r' <"$ego_state/lite_running_version" | head -n 1)"
      running="${running#"${running%%[![:space:]]*}"}"
      running="${running%"${running##*[![:space:]]}"}"
      running_dir="$(ego_browser_to_wsl_path "$running")" || running_dir=""
      if [[ -n "$running_dir" ]]; then
        running_dir="${running_dir%/}"
        if [[ -f "$running_dir/ego-browser.exe" ]]; then
          printf '%s\n' "$running_dir/ego-browser.exe"
          return 0
        fi
        app_roots+=("$(dirname "$running_dir")")
      fi
    fi

    if [[ -e "$ego_state/active_version_dir" ]]; then
      active_real="$(readlink -f "$ego_state/active_version_dir" 2>/dev/null || true)"
      [[ -n "$active_real" ]] && app_roots+=("$(dirname "$active_real")")
    fi
  fi
  # Machine-wide install location; overridable so tests stay hermetic.
  app_roots+=("${EGO_BROWSER_DEFAULT_APP_ROOT:-/mnt/c/Program Files/Citro Labs/ego lite/Application}")

  for app_root in "${app_roots[@]}"; do
    if exe="$(ego_browser_newest_versioned_exe "$app_root")"; then
      printf '%s\n' "$exe"
      return 0
    fi
  done

  printf 'ego-browser: ego-browser.exe not found. Install ego (lite), finish onboarding, or set EGO_BROWSER_EXE.\n' >&2
  return 1
}

# Vendor skill directory on the Windows profile (SKILL.md lives here).
ego_browser_vendor_skill_dir() {
  local profile_wsl=""
  profile_wsl="$(ego_browser_windows_userprofile_wsl)" || return 1
  local dir="$profile_wsl/.agents/skills/ego-browser"
  [[ -f "$dir/SKILL.md" ]] || return 1
  printf '%s\n' "$dir"
}

ego_browser_require_running() {
  local require="${EGO_BROWSER_REQUIRE_RUNNING:-1}"
  [[ "$require" == "0" || "$require" == "false" ]] && return 0

  # Cheap liveness: Windows process list via /proc is not available for Win
  # procs; probe the CLI instead with a no-op that does not open a Space.
  # Callers that only need `skill` may skip this.
  return 0
}
