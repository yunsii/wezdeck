#!/usr/bin/env bash
# Resolve which WSL distro a disk-maintenance script acts on.
#
#   wsl_distro_config main|lab
#
# Sets WSL_TARGET_DISTRO, WSL_TARGET_VHDX_WIN (Windows path) and
# WSL_TARGET_KEEPALIVE. Returns 1 with a message on stderr when the target
# cannot be resolved; a lab target is never guessed, so a missing lab config
# cannot fall through to the main distro.
#
# Precedence per key: explicit env > wezterm-x/local/shared.env > default.
#   main  WEZTERM_WSL_DISTRO          default: the distro this shell runs in
#         WEZTERM_WSL_VHDX_WIN        default: <registry BasePath>\ext4.vhdx
#         WEZTERM_WSL_KEEPALIVE_TASK  default: WezDeck WSL Keepalive
#   lab   WEZTERM_WSL_LAB_DISTRO      required
#         WEZTERM_WSL_LAB_VHDX_WIN    default: <registry BasePath>\ext4.vhdx,
#                                     else <WEZTERM_WSL_LAB_LOCATION>\ext4.vhdx
#         WEZTERM_WSL_LAB_KEEPALIVE_TASK  default: WezDeck WSL Keepalive (<distro>)
#         WEZTERM_WSL_LAB_LOCATION    Windows dir the lab lives in (creation)
#
# Docs: docs/host-disk.md#distro-targets

_WSL_DISTRO_LIB_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"

# wsl_distro_config_key KEY -> value from env, else shared.env, else empty.
wsl_distro_config_key() {
  local key="$1" file
  if [[ -n "${!key:-}" ]]; then
    printf '%s' "${!key}"
    return 0
  fi
  file="${WEZTERM_WSL_SHARED_ENV:-$_WSL_DISTRO_LIB_DIR/../../wezterm-x/local/shared.env}"
  # Linked worktrees carry no wezterm-x/local/; read the primary checkout's.
  if [[ -z "${WEZTERM_WSL_SHARED_ENV:-}" && ! -f "$file" ]]; then
    local common
    common="$(git -C "$_WSL_DISTRO_LIB_DIR" rev-parse --path-format=absolute --git-common-dir 2>/dev/null)" &&
      file="$(dirname "$common")/wezterm-x/local/shared.env"
  fi
  # shellcheck disable=SC1091
  source "$_WSL_DISTRO_LIB_DIR/runtime-env-lib.sh"
  runtime_env_read_key "$file" "$key" 2>/dev/null || true
}

# The distro this shell runs in: \\wsl.localhost\<name>\ (or \\wsl$\<name>\).
wsl_distro_current() {
  if [[ -n "${WSL_DISTRO_NAME:-}" ]]; then
    printf '%s' "$WSL_DISTRO_NAME"
    return 0
  fi
  local unc
  unc="$(wslpath -w / 2>/dev/null)" || return 1
  unc="${unc#\\\\wsl.localhost\\}"
  unc="${unc#\\\\wsl\$\\}"
  unc="${unc%%\\*}"
  [[ -n "$unc" ]] && printf '%s' "$unc"
}

# Registry BasePath of a registered distro, as a Windows path. Empty if absent.
wsl_distro_registry_base() {
  local name="$1"
  [[ "$name" =~ ^[A-Za-z0-9._-]+$ ]] || return 1
  if [[ -n "${WEZTERM_WSL_TEST_REGISTRY_BASE+x}" ]]; then
    printf '%s' "$WEZTERM_WSL_TEST_REGISTRY_BASE"
    return 0
  fi
  # shellcheck disable=SC1091
  source "$_WSL_DISTRO_LIB_DIR/windows-shell-lib.sh" 2>/dev/null || return 1
  local base
  base="$(windows_run_powershell_command_utf8 "
    Get-ChildItem 'HKCU:\\SOFTWARE\\Microsoft\\Windows\\CurrentVersion\\Lxss' -ErrorAction SilentlyContinue |
      ForEach-Object { Get-ItemProperty \$_.PSPath -ErrorAction SilentlyContinue } |
      Where-Object { \$_.DistributionName -eq '$name' } |
      Select-Object -First 1 -ExpandProperty BasePath
  " 2>/dev/null | tr -d '\r' | head -1)"
  printf '%s' "${base#\\\\?\\}"
}

wsl_distro_config() {
  local target="${1:-main}" base location
  WSL_TARGET_DISTRO=""
  WSL_TARGET_VHDX_WIN=""
  WSL_TARGET_KEEPALIVE=""
  case "$target" in
    main)
      WSL_TARGET_DISTRO="$(wsl_distro_config_key WEZTERM_WSL_DISTRO)"
      [[ -n "$WSL_TARGET_DISTRO" ]] || WSL_TARGET_DISTRO="$(wsl_distro_current)"
      WSL_TARGET_VHDX_WIN="$(wsl_distro_config_key WEZTERM_WSL_VHDX_WIN)"
      WSL_TARGET_KEEPALIVE="$(wsl_distro_config_key WEZTERM_WSL_KEEPALIVE_TASK)"
      : "${WSL_TARGET_KEEPALIVE:=WezDeck WSL Keepalive}"
      ;;
    lab)
      WSL_TARGET_DISTRO="$(wsl_distro_config_key WEZTERM_WSL_LAB_DISTRO)"
      if [[ -z "$WSL_TARGET_DISTRO" ]]; then
        printf 'lab distro not configured: set WEZTERM_WSL_LAB_DISTRO in wezterm-x/local/shared.env\n' >&2
        return 1
      fi
      WSL_TARGET_VHDX_WIN="$(wsl_distro_config_key WEZTERM_WSL_LAB_VHDX_WIN)"
      WSL_TARGET_KEEPALIVE="$(wsl_distro_config_key WEZTERM_WSL_LAB_KEEPALIVE_TASK)"
      : "${WSL_TARGET_KEEPALIVE:=WezDeck WSL Keepalive ($WSL_TARGET_DISTRO)}"
      ;;
    *)
      printf 'unknown WSL target: %s (main|lab)\n' "$target" >&2
      return 1
      ;;
  esac
  if [[ -z "$WSL_TARGET_DISTRO" ]]; then
    printf 'cannot resolve the %s distro name\n' "$target" >&2
    return 1
  fi
  if [[ -z "$WSL_TARGET_VHDX_WIN" ]]; then
    base="$(wsl_distro_registry_base "$WSL_TARGET_DISTRO")"
    if [[ -z "$base" && "$target" == lab ]]; then
      location="$(wsl_distro_config_key WEZTERM_WSL_LAB_LOCATION)"
      base="$location"
    fi
    [[ -n "$base" ]] && WSL_TARGET_VHDX_WIN="${base%\\}\\ext4.vhdx"
  fi
  if [[ -z "$WSL_TARGET_VHDX_WIN" ]]; then
    printf 'cannot resolve the vhdx of %s: set the VHDX_WIN key\n' "$WSL_TARGET_DISTRO" >&2
    return 1
  fi
  # A lab target must never resolve to the main distro or its disk.
  if [[ "$target" == lab ]]; then
    local main_name
    main_name="$(wsl_distro_config_key WEZTERM_WSL_DISTRO)"
    [[ -n "$main_name" ]] || main_name="$(wsl_distro_current)"
    if [[ "$WSL_TARGET_DISTRO" == "$main_name" ]]; then
      printf 'lab distro equals the main distro (%s); refusing\n' "$main_name" >&2
      return 1
    fi
  fi
  return 0
}
