#!/usr/bin/env bash
# Portable fallbacks for util-linux / coreutils tools the runtime scripts call
# by name (flock, setsid, sha1sum, sha256sum, date +%N). macOS lacks them; scripts/runtime/compat/
# holds small perl / shasum shims. The directory goes on the END of PATH, so a
# real tool always wins and Linux behavior is unchanged. Sourced by
# wsl-runtime-paths-lib.sh, which nearly every runtime script already loads.
__POSIX_COMPAT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/compat"
case ":$PATH:" in
  *":$__POSIX_COMPAT_DIR:"*) ;;
  *) PATH="$PATH:$__POSIX_COMPAT_DIR"; export PATH ;;
esac

# date +%3N: BSD date either lacks %N or (macOS 15) supports %N without the
# width, so "+%s%3N" comes out as "1796…3N" and every millisecond timestamp
# breaks (jq --argjson rejects it). Where +%3N is not three digits, a shell
# function stands in for the sourcing shell and its $(…)
# subshells: Homebrew gdate when present, otherwise perl gettimeofday for
# the fractional part. GNU date is left alone.
# WEZDECK_COMPAT_FORCE_DATE=1 installs the perl path anyway (tests).
if [[ "${WEZDECK_COMPAT_FORCE_DATE:-0}" == 1 ]] || ! [[ "$(command date +%3N 2>/dev/null)" =~ ^[0-9]{3}$ ]]; then
  if [[ "${WEZDECK_COMPAT_FORCE_DATE:-0}" != 1 ]] && command -v gdate >/dev/null 2>&1; then
    date() { gdate "$@"; }
  else
    date() {
      if [[ $# -eq 1 && "$1" == +*%*N* ]]; then
        local fmt="$1" now sec usec
        now="$(perl -MTime::HiRes=gettimeofday -e 'printf "%d %06d", gettimeofday')"
        sec="${now% *}"
        usec="${now#* }"
        fmt="${fmt//"%3N"/${usec:0:3}}"
        fmt="${fmt//"%N"/${usec}000}"
        fmt="${fmt//"%s"/$sec}"
        command date "$fmt"
      else
        command date "$@"
      fi
    }
  fi
fi

# Process-table helpers: /proc where it exists (Linux / WSL), ps elsewhere
# (macOS). Output shapes match the /proc reads they replace.
# WEZDECK_PROC_ROOT (tests) points them at a missing dir to force ps.

# proc_cmdline PID: argv joined by spaces ("" when the process is gone).
# The ps fallback cannot tell argument boundaries apart; callers only match
# substrings.
proc_cmdline() {
  local root="${WEZDECK_PROC_ROOT:-/proc}"
  if [[ -r "$root/$1/cmdline" ]]; then
    tr '\0' ' ' <"$root/$1/cmdline" 2>/dev/null || true
  elif [[ ! -d "$root/self" ]]; then
    ps -o args= -p "$1" 2>/dev/null || true
  fi
}

# proc_children PID: direct child pids, space separated.
proc_children() {
  local root="${WEZDECK_PROC_ROOT:-/proc}"
  if [[ -r "$root/$1/task/$1/children" ]]; then
    cat "$root/$1/task/$1/children" 2>/dev/null || true
  elif [[ ! -d "$root/self" ]]; then
    ps -A -o pid=,ppid= 2>/dev/null | awk -v p="$1" '$2 == p { printf "%s ", $1 }'
  fi
}

# new_uuid: lowercase random UUID.
new_uuid() {
  local root="${WEZDECK_PROC_ROOT:-/proc}"
  if [[ -r "$root/sys/kernel/random/uuid" ]]; then
    cat "$root/sys/kernel/random/uuid"
  else
    uuidgen | tr '[:upper:]' '[:lower:]'
  fi
}

# file_stat FORMAT PATH: GNU stat -c with the few fields we use translated
# for BSD stat -f (%Y mtime, %W birth, %s size). Empty on failure.
file_stat() {
  local fmt="$1" path="$2" bsd
  if stat -c '%Y' / >/dev/null 2>&1; then
    stat -c "$fmt" "$path" 2>/dev/null || true
    return 0
  fi
  bsd="${fmt//%Y/%m}"
  bsd="${bsd//%W/%B}"
  bsd="${bsd//%s/%z}"
  stat -f "$bsd" "$path" 2>/dev/null || true
}

# find_by_mtime ROOT NAME_GLOB: "<mtime-epoch> <path>" per matching file
# (GNU find -printf '%T@ %p\n'; BSD: one batched stat per find chunk).
find_by_mtime() {
  if find / -maxdepth 0 -printf '' >/dev/null 2>&1; then
    find "$1" -type f -name "$2" -printf '%T@ %p\n' 2>/dev/null
  else
    find "$1" -type f -name "$2" -exec stat -f '%m %N' {} + 2>/dev/null
  fi
}
