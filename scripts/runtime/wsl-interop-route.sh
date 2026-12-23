#!/bin/sh
# Keep WSL's default Windows interop on the signed-in user's normal token.
#
# The before-sign-in boot task (S4U) starts WSL with a full administrator token
# in session 0, and every process without WSL_INTEROP (tmux, agents) reaches
# Windows through /run/WSL/1_interop, which then points at that route. The
# sign-in keepalive brings a normal route; this points the default link at it.
# Repointing the link also fixes sessions that are already running.
#
# The Windows watchdog (install-headless-runtime-startup.ps1) feeds this file to
# `wsl.exe --user root --exec /bin/sh -s` every minute, so it must stay
# self-contained POSIX sh. `check` only reports and needs no root.
#
# Prints one line: interop=<desktop|elevated|broken> action=<none|switched|fallback|failed> target=<socket>
# /run/WSL/1_interop is WSL-internal, not a public interface: the probe, not the
# link, decides the reported state.
set -u

dir="${WEZDECK_INTEROP_DIR:-/run/WSL}"
proc="${WEZDECK_INTEROP_PROC:-/proc}"
whoami="${WEZDECK_INTEROP_WHOAMI:-/mnt/c/Windows/System32/whoami.exe}"
link="$dir/1_interop"
base="$dir/2_interop"

# Medium integrity (S-1-16-8192) is the normal desktop token; High / System is
# what the boot task gets. SIDs do not change with the Windows display language.
probe() {
  groups="$(cd / && WSL_INTEROP="$1" timeout 5 "$whoami" /groups </dev/null 2>/dev/null)" || { echo broken; return; }
  case "$groups" in
    *S-1-16-12288*|*S-1-16-16384*) echo elevated ;;
    *S-1-16-8192*) echo desktop ;;
    *) echo broken ;;
  esac
}

# Only a keepalive's route outlives the command that opened it; a terminal's
# socket would leave the link dangling when its window closes.
is_keepalive() {
  for child in $(cat "$proc/$1/task/$1/children" 2>/dev/null); do
    [ "$(tr '\0' ' ' <"$proc/$child/cmdline" 2>/dev/null)" = '/bin/sleep infinity ' ] && return 0
  done
  return 1
}

# Rename over the link: a caller must never find it missing.
point() {
  ln -s "$1" "$link.$$" 2>/dev/null && mv -fT "$link.$$" "$link" 2>/dev/null && return 0
  rm -f "$link.$$" 2>/dev/null
  return 1
}

# At sign-out the watchdog dies together with the keepalive, so the guest side
# has to put the boot route back or interop stays broken until the next sign-in.
guard() {
  pid="${1##*/}"; pid="${pid%_interop}"
  unit="wezdeck-interop-guard-$pid"
  command -v systemd-run >/dev/null 2>&1 || return 0
  systemctl is-active --quiet "$unit" 2>/dev/null && return 0
  # shellcheck disable=SC2016 # expanded by the guard's own shell
  systemd-run --quiet --collect --unit="$unit" /bin/sh -c \
    'tail --pid="$1" -f /dev/null; [ "$(readlink "$2")" = "$3" ] && ln -s "$4" "$2.guard" && mv -fT "$2.guard" "$2"' \
    guard "$pid" "$link" "$1" "$base" >/dev/null 2>&1 </dev/null || true
}

report() { echo "interop=$1 action=$2 target=$(readlink "$link" 2>/dev/null)"; }

if [ "${1:-}" = check ]; then
  # The caller's own route: an explicit WSL_INTEROP wins over the default link.
  echo "interop=$(probe "${WSL_INTEROP:-$link}") action=none target=${WSL_INTEROP:-$(readlink "$link" 2>/dev/null)}"
  exit 0
fi
state="$(probe "$link")"

if [ "$state" = desktop ]; then
  target="$(readlink "$link" 2>/dev/null)"
  [ -n "$target" ] && [ "$target" != "$base" ] && guard "$target"
  report desktop none
  exit 0
fi

for socket in "$dir"/*_interop; do
  [ -S "$socket" ] && [ ! -L "$socket" ] || continue
  pid="${socket##*/}"; pid="${pid%_interop}"
  is_keepalive "$pid" || continue
  [ "$(probe "$socket")" = desktop ] || continue
  if ! point "$socket"; then report "$state" failed; exit 1; fi
  guard "$socket"
  report "$(probe "$link")" switched
  exit 0
done

if [ "$state" = broken ] && [ -S "$base" ] && [ "$(readlink "$link" 2>/dev/null)" != "$base" ]; then
  if ! point "$base"; then report broken failed; exit 1; fi
  report "$(probe "$link")" fallback
  exit 0
fi
report "$state" none
