#!/usr/bin/env bash
# Print a PATH that imitates macOS userland on a Linux box: util-linux flock /
# setsid and coreutils sha1sum / sha256sum are hidden, stat only speaks BSD
# -f, find has no -printf, and date mimics macOS
# 15 BSD date: %N works but a width ("%3N") is not understood and comes out
# as "3N". compat-check.sh uses it (section "bsd")
# so the macOS fallbacks are exercised on every Linux run, not only on the
# macOS runner.
#
#   PATH="$(scripts/dev/bsd-userland-sandbox.sh)" bash tests/hook-units/test_lifecycle.sh
set -euo pipefail

dir="${WEZDECK_BSD_SANDBOX_DIR:-${TMPDIR:-/tmp}/wezdeck-bsd-userland}"
hidden=" flock setsid sha1sum sha256sum date gdate stat find "
# rebuilt from scratch: a stale symlink left from an older run would make the
# wrapper writes below go through it into the real /usr/bin tool
rm -rf "$dir/bin"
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
real_stat="$(command -v stat)"
cat >"$dir/bin/stat" <<SH
#!/usr/bin/env bash
# BSD stat: -f FORMAT (%m mtime, %B birth, %z size, %N name); no GNU -c
if [[ "\$1" == -c || "\$1" == --* ]]; then
  echo "stat: illegal option -- \${1#-}" >&2
  exit 1
fi
if [[ "\$1" == -f ]]; then
  fmt="\$2"; shift 2
  fmt="\${fmt//%m/%Y}"; fmt="\${fmt//%B/%W}"; fmt="\${fmt//%z/%s}"; fmt="\${fmt//%N/%n}"
  exec $real_stat -c "\$fmt" "\$@"
fi
exec $real_stat "\$@"
SH
chmod +x "$dir/bin/stat"
real_find="$(command -v find)"
cat >"$dir/bin/find" <<SH
#!/usr/bin/env bash
# BSD find: no -printf
for arg in "\$@"; do
  [[ "\$arg" == -printf ]] && { echo "find: -printf: unknown primary or operator" >&2; exit 1; }
done
exec $real_find "\$@"
SH
chmod +x "$dir/bin/find"
printf '%s\n' "$dir/bin"
