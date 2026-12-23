#!/usr/bin/env bash
# Unit test for scripts/runtime/wsl-interop-route.sh and the ego-browser hint.
# Fake /run/WSL, /proc and whoami.exe: no Windows calls, no root.
set -uo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT/scripts/runtime/wsl-interop-route.sh"
sandbox="$(mktemp -d)" || exit 1
trap 'rm -rf "${sandbox:?}"' EXIT
fail=0
check() { if [[ "$2" == "$3" ]]; then echo "ok   $1"; else echo "FAIL $1: want [$2] got [$3]"; fail=1; fi; }

mkdir -p "$sandbox/bin"
# The token of a route is whatever state/<socket name> says.
cat >"$sandbox/whoami" <<'W'
#!/bin/sh
real="$(readlink -f "$WSL_INTEROP")"
[ -S "$real" ] || exit 1
cat "$STATE_DIR/${real##*/}"
W
cat >"$sandbox/bin/systemd-run" <<'W'
#!/bin/sh
echo "$*" >>"$STATE_DIR/guards"
W
printf '#!/bin/sh\nexit 3\n' >"$sandbox/bin/systemctl"
chmod +x "$sandbox/whoami" "$sandbox/bin/"*

# Each case gets its own fake tree.
new_case() {
  local root="$sandbox/$1"
  run="$root/run" procdir="$root/procfs"
  export STATE_DIR="$root/state" WEZDECK_INTEROP_DIR="$run" WEZDECK_INTEROP_PROC="$procdir"
  mkdir -p "$run" "$procdir" "$STATE_DIR"
  ln -s "$run/2_interop" "$run/1_interop"
}
route() { # route <pid> <desktop|elevated> <child cmdline...>
  local pid="$1" sid=S-1-16-8192
  [[ "$2" == elevated ]] && sid=S-1-16-12288
  shift 2
  python3 -c 'import socket,sys; socket.socket(socket.AF_UNIX).bind(sys.argv[1])' "$run/${pid}_interop"
  echo "Mandatory Label $sid" >"$STATE_DIR/${pid}_interop"
  mkdir -p "$procdir/$pid/task/$pid" "$procdir/${pid}1"
  echo "${pid}1 " >"$procdir/$pid/task/$pid/children"
  printf '%s\0' "$@" >"$procdir/${pid}1/cmdline"
}
export WEZDECK_INTEROP_WHOAMI="$sandbox/whoami"
unset WSL_INTEROP
go() { PATH="$sandbox/bin:$PATH" sh -s "$@" <"$SCRIPT"; } # stdin, as the watchdog runs it
target() { basename "$(readlink "$run/1_interop")"; }

new_case boot; route 2 elevated /init; route 10 elevated /bin/sleep infinity
check "before sign-in: stays, reported elevated" "interop=elevated action=none target=$run/2_interop" "$(go)"

route 20 desktop -zsh
go >/dev/null
check "a terminal's short-lived route is not used" 2_interop "$(target)"

route 30 desktop /bin/sleep infinity
check "check does not switch" "interop=elevated action=none target=$run/2_interop" "$(go check)"
check "check follows the caller's WSL_INTEROP" "interop=desktop action=none target=$run/30_interop" "$(WSL_INTEROP="$run/30_interop" go check)"
check "after sign-in: switches to the keepalive" "interop=desktop action=switched target=$run/30_interop" "$(go)"
check "guard started for the keepalive" 1 "$(grep -c 'wezdeck-interop-guard-30 ' "$STATE_DIR/guards")"
check "second run is a no-op" "interop=desktop action=none target=$run/30_interop" "$(go)"

rm "$run/30_interop"; route 40 desktop /bin/sleep infinity
check "keepalive restarted: moves to the new route" "interop=desktop action=switched target=$run/40_interop" "$(go)"

rm "$run/40_interop"
check "keepalive gone: falls back to the boot route" "interop=elevated action=fallback target=$run/2_interop" "$(go)"

new_case login; route 2 desktop /init
check "no boot task: nothing to do" "interop=desktop action=none target=$run/2_interop" "$(go)"
check "no guard for the base route" no "$([[ -e "$STATE_DIR/guards" ]] && echo yes || echo no)"

# ego-browser: the hint shows only for a failed call over an elevated route.
printf '#!/bin/sh\nexit "${EGO_RC:-0}"\n' >"$sandbox/ego.exe"; chmod +x "$sandbox/ego.exe"
fake="$sandbox/home"; mkdir -p "$fake"
ego() {
  env HOME="$fake" XDG_STATE_HOME="$fake" WINDOWS_RUNTIME_STATE_WSL="$fake" \
    WINDOWS_LOCALAPPDATA_WSL="$fake" WINDOWS_USERPROFILE_WSL="$fake" WEZTERM_RUNTIME_LOG_ENABLED=0 \
    EGO_BROWSER_EXE="$sandbox/ego.exe" EGO_RC="$1" bash "$ROOT/scripts/runtime/cli/ego-browser" skill 2>&1 >/dev/null \
    | grep -c 'programs as administrator'
}
check "desktop failure: no hint" 0 "$(ego 7)"
echo S-1-16-12288 >"$STATE_DIR/2_interop"
check "elevated failure: hint" 1 "$(ego 7)"
check "elevated success: no hint" 0 "$(ego 0)"

exit "$fail"
