#!/usr/bin/env bash
# Unit test for scripts/runtime/wsl-distro-config-lib.sh (no Windows calls:
# the registry lookup is stubbed with WEZTERM_WSL_TEST_REGISTRY_BASE).
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
LIB="$ROOT/scripts/runtime/wsl-distro-config-lib.sh"
SANDBOX="$(mktemp -d)"
trap 'rm -rf "$SANDBOX"' EXIT
fail=0

# resolve <shared.env body> <target> [env assignments...] -> "distro|vhdx|keepalive" or "ERR"
resolve() {
  local body="$1" target="$2"
  shift 2
  printf '%s\n' "$body" >"$SANDBOX/shared.env"
  env -i PATH="$PATH" HOME="$HOME" WEZTERM_WSL_SHARED_ENV="$SANDBOX/shared.env" \
    WSL_DISTRO_NAME=Main-1 "$@" bash -c '
      source "$1"
      if wsl_distro_config "$2" 2>/dev/null; then
        printf "%s|%s|%s" "$WSL_TARGET_DISTRO" "$WSL_TARGET_VHDX_WIN" "$WSL_TARGET_KEEPALIVE"
      else
        printf ERR
      fi' _ "$LIB" "$target"
}
check() { # check <desc> <expected> <actual>
  if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: want [$2] got [$3]"; fail=1; fi
}

check "main autodetects distro and registry vhdx" \
  'Main-1|D:\WSL\Main-1\ext4.vhdx|WezDeck WSL Keepalive' \
  "$(resolve '' main 'WEZTERM_WSL_TEST_REGISTRY_BASE=D:\WSL\Main-1')"

check "main honors shared.env" \
  'Other|F:\x\ext4.vhdx|KA' \
  "$(resolve "WEZTERM_WSL_DISTRO='Other'
WEZTERM_WSL_VHDX_WIN='F:\\x\\ext4.vhdx'
WEZTERM_WSL_KEEPALIVE_TASK='KA'" main)"

check "explicit env beats shared.env" \
  'FromEnv|F:\x\ext4.vhdx|KA' \
  "$(resolve "WEZTERM_WSL_DISTRO='Other'
WEZTERM_WSL_VHDX_WIN='F:\\x\\ext4.vhdx'
WEZTERM_WSL_KEEPALIVE_TASK='KA'" main WEZTERM_WSL_DISTRO=FromEnv)"

check "lab unconfigured is refused" 'ERR' \
  "$(resolve '' lab 'WEZTERM_WSL_TEST_REGISTRY_BASE=D:\WSL\Main-1')"

check "lab falls back to its location before it is registered" \
  'lab-1|E:\WSL\lab-1\ext4.vhdx|WezDeck WSL Keepalive (lab-1)' \
  "$(resolve "WEZTERM_WSL_LAB_DISTRO='lab-1'
WEZTERM_WSL_LAB_LOCATION='E:\\WSL\\lab-1'" lab WEZTERM_WSL_TEST_REGISTRY_BASE=)"

check "lab prefers the registry once registered" \
  'lab-1|G:\moved\ext4.vhdx|WezDeck WSL Keepalive (lab-1)' \
  "$(resolve "WEZTERM_WSL_LAB_DISTRO='lab-1'
WEZTERM_WSL_LAB_LOCATION='E:\\WSL\\lab-1'" lab 'WEZTERM_WSL_TEST_REGISTRY_BASE=G:\moved')"

check "lab equal to main is refused" 'ERR' \
  "$(resolve "WEZTERM_WSL_LAB_DISTRO='Main-1'
WEZTERM_WSL_LAB_LOCATION='E:\\WSL\\x'" lab WEZTERM_WSL_TEST_REGISTRY_BASE=)"

check "unknown target is refused" 'ERR' "$(resolve '' other)"

exit "$fail"
