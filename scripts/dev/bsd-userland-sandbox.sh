#!/usr/bin/env bash
# Print a PATH that imitates macOS userland on a Linux box: util-linux flock /
# setsid and coreutils sha1sum / sha256sum are hidden, and date prints a
# literal "N" for %N like BSD date. compat-check.sh uses it (section "bsd")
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
# BSD date: no %N; it prints the conversion character literally
for arg in "\$@"; do
  case "\$arg" in
    +*%*N*) set -- "\$@" "\$(printf '%s' "\$arg" | sed 's/%[0-9]*N/N/g')" ;;
    *) set -- "\$@" "\$arg" ;;
  esac
  shift
done
exec $real_date "\$@"
SH
chmod +x "$dir/bin/date"
printf '%s\n' "$dir/bin"
