#!/usr/bin/env bash
# wezdeck secret: manages shell-env.d, values stay out of output and argv.
set -euo pipefail
repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
tmp="$(mktemp -d)"; trap 'rm -rf "$tmp"' EXIT
export SHELL_ENV_DIR="$tmp/shell-env.d"
mkdir -p "$SHELL_ENV_DIR"
w() { "$repo/scripts/runtime/cli/wezdeck" secret "$@"; }
fail() { printf 'FAIL %s\n' "$1" >&2; exit 1; }
value="val-ABCD'ef \$HOME-0123456789"

out="$(printf '%s\n' "$value" | w set demo DEMO_TOKEN --stdin)"
[[ "$out" != *"$value"* ]] || fail 'set prints the value'
[[ "$(stat -c %a "$tmp/shell-env.d/demo.env" 2>/dev/null || stat -f %Lp "$tmp/shell-env.d/demo.env")" == 600 ]] || fail mode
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

# an edit keeps the rest of the file, and the normal loader reads the result
printf '# owner\nexport CF_API_TOKEN="old-value-0123456789"\nCF_ZONE=home\n' >"$SHELL_ENV_DIR/cf.env"
printf '%s' "$value" | w set cf CF_API_TOKEN --stdin >/dev/null
[[ "$(head -1 "$SHELL_ENV_DIR/cf.env")" == '# owner' ]] || fail 'comment lost'
(source "$repo/scripts/runtime/runtime-env-lib.sh"; runtime_env_load_dir "$SHELL_ENV_DIR"
  [[ "$CF_API_TOKEN" == "$value" && "$CF_ZONE" == home ]]) || fail 'loader reads another value'

# settings are not listed; files with code and links are never rewritten
printf 'MODE=fast\n' >"$SHELL_ENV_DIR/plain.env"
[[ "$(w ls)" != *plain* ]] || fail 'ls lists plain settings'
printf 'X_TOKEN="$(echo hi)"\n' >"$SHELL_ENV_DIR/dyn.env"
w gen dyn X_TOKEN >/dev/null 2>&1 && fail 'rewrote a file with code'
ln -s cf.env "$SHELL_ENV_DIR/link.env"
w gen link X_TOKEN >/dev/null 2>&1 && fail 'replaced a link'
rm "$SHELL_ENV_DIR/dyn.env" "$SHELL_ENV_DIR/link.env"
w show ../x 2>/dev/null && fail 'path in a name'
echo ok
