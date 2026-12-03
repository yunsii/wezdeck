#!/usr/bin/env bash
# Portable fallbacks for util-linux / coreutils tools the runtime scripts call
# by name (flock, setsid, sha1sum, sha256sum). macOS lacks them; scripts/runtime/compat/
# holds small perl / shasum shims. The directory goes on the END of PATH, so a
# real tool always wins and Linux behavior is unchanged. Sourced by
# wsl-runtime-paths-lib.sh, which nearly every runtime script already loads.
__POSIX_COMPAT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/compat"
case ":$PATH:" in
  *":$__POSIX_COMPAT_DIR:"*) ;;
  *) PATH="$PATH:$__POSIX_COMPAT_DIR"; export PATH ;;
esac
