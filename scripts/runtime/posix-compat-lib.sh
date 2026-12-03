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

# date +%N / +%3N: BSD date prints a literal "N", which breaks every
# millisecond timestamp (jq --argjson rejects "1796…3N"). Where date lacks
# %N, a shell function stands in for the sourcing shell and its $(…)
# subshells: Homebrew gdate when present, otherwise perl gettimeofday for
# the fractional part. GNU date is left alone.
# WEZDECK_COMPAT_FORCE_DATE=1 installs the perl path anyway (tests).
if [[ "${WEZDECK_COMPAT_FORCE_DATE:-0}" == 1 ]] || [[ "$(command date +%N 2>/dev/null)" == *N* ]]; then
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
