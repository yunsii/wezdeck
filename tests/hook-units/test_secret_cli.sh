#!/usr/bin/env bash
# wezdeck secret: values stay out of output, argv and the shell-env.d export.
set -euo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
export WEZDECK_SECRETS_DIR="$tmp/secrets" SHELL_ENV_DIR="$tmp/shell-env.d"
mkdir -p "$SHELL_ENV_DIR"
w() { "$repo/scripts/runtime/cli/wezdeck" secret "$@"; }
fail() { printf 'FAIL %s\n' "$1" >&2; exit 1; }
value="val-ABCD'ef \$HOME-0123456789"

out="$(printf '%s\n' "$value" | w set demo DEMO_TOKEN --stdin)"
[[ "$out" != *"$value"* ]] || fail 'set prints the value'
[[ "$(stat -c %a "$tmp/secrets/demo.env" 2>/dev/null || stat -f %Lp "$tmp/secrets/demo.env")" == 600 ]] || fail mode
[[ "$(w ls; w show)" != *"$value"* ]] || fail 'ls / show prints the value'
w set demo DEMO_TOKEN </dev/null 2>/dev/null && fail 'set without a terminal'

# the command gets the exact value, its output does not show it
EXPECT="$value" w run demo -- bash -c '[[ "$DEMO_TOKEN" == "$EXPECT" ]]' || fail 'run value'
out="$(w run demo -- bash -c 'echo "a=$DEMO_TOKEN"; echo "b=$DEMO_TOKEN" >&2' 2>&1)"
[[ "$out" == $'a=<DEMO_TOKEN>\nb=<DEMO_TOKEN>' ]] || fail "run output: filtered wrongly"
rc=0; w run demo -- bash -c 'exit 7' || rc=$?
[[ $rc == 7 ]] || fail "exit code $rc"
[[ -z "${DEMO_TOKEN:-}" ]] || fail 'leaked into the caller'

out="$(w gen demo OTHER_KEY)"
[[ "$out" == *'len=40'* ]] || fail gen
w unset demo OTHER_KEY >/dev/null
[[ "$(w ls)" == *'demo: DEMO_TOKEN'* && "$(w ls)" != *OTHER_KEY* ]] || fail unset

# import moves the file; a file that needs a shell stays where it is
printf '# owner\nexport CF_API_TOKEN="abcdefghijklmnopqrstuvwxyz"\n' >"$SHELL_ENV_DIR/cf.env"
printf 'X_TOKEN="$(echo hi)"\n' >"$SHELL_ENV_DIR/dyn.env"
[[ "$(w ls)" == *'cf: CF_API_TOKEN'* ]] || fail 'ls misses an exported secret'
w import cf >/dev/null
[[ ! -e "$SHELL_ENV_DIR/cf.env" ]] || fail 'import left the source'
w run cf -- bash -c '[[ "$CF_API_TOKEN" == abcdefghijklmnopqrstuvwxyz ]]' || fail 'import value'
w import dyn 2>/dev/null && fail 'imported a computed value'
[[ -e "$SHELL_ENV_DIR/dyn.env" ]] || fail 'refused import removed the source'
w show ../x 2>/dev/null && fail 'path in a name'
echo ok
