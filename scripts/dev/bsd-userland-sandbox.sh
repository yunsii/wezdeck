#!/usr/bin/env bash
# Print a PATH that imitates macOS userland on a Linux box: util-linux flock /
# setsid and coreutils sha1sum / sha256sum are hidden, and date mimics macOS
# 15 BSD date: %N works but a width ("%3N") is not understood and comes out
# as "3N". compat-check.sh uses it (section "bsd")
# so the macOS fallbacks are exercised on every Linux run, not only on the
# macOS runner.
#
#   PATH="$(scripts/dev/bsd-userland-sandbox.sh)" bash tests/hook-units/test_lifecycle.sh
set -euo pipefail

dir="${WEZDECK_BSD_SANDBOX_DIR:-${TMPDIR:-/tmp}/wezdeck-bsd-userland}"
hidden=" flock setsid sha1sum sha256sum date gdate "
mkdir -p "$dir/bin"
IFS=: read -r -a entries <<<"$PATH"
for entry in "${entries[@]}"; do
  [[ -d "$entry" && "$entry" != "$dir/bin" ]] || continue
  for tool in "$entry"/*; do
    name="${tool##*/}"
    [[ -x "$tool" && ! -d "$tool" ]] || continue
    [[ "$hidden" == *" $name "* ]] && continue
    [[ -e "$dir/bin/$name" || -L "$dir/bin/$name" ]] || ln -s "$tool" "$dir/bin/$name"
  done
done
real_date="$(command -v date)"
cat >"$dir/bin/date" <<SH
#!/bin/sh
# macOS 15 date: %N works, %<width>N prints "<width>N"
for arg in "\$@"; do
  case "\$arg" in
    +*%[0-9]*N*) set -- "\$@" "\$(printf '%s' "\$arg" | sed 's/%\([0-9][0-9]*\)N/\1N/g')" ;;
    *) set -- "\$@" "\$arg" ;;
  esac
  shift
done
exec $real_date "\$@"
SH
chmod +x "$dir/bin/date"
printf '%s\n' "$dir/bin"
