#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "$0")/../.." && pwd)"
fixture="$(mktemp -d)"
trap 'rm -rf "$fixture"' EXIT
tree="$fixture/tree"
run="$fixture/run"
mkdir -p "$tree/scripts/dev" "$run"
cat >"$tree/scripts/dev/web-affected-tests.sh" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$WEZDECK_TEST_STACK_DIR" "$WEZDECK_TEST_STACK_PORT" "$WEZDECK_REPO" "$*" >"$TEST_TRACE.run"
[[ "${TEST_FAIL:-}" != 1 ]]
STUB
cat >"$tree/scripts/dev/remote-test-stack.sh" <<'STUB'
#!/usr/bin/env bash
printf '%s\n' "$WEZDECK_TEST_STACK_DIR" "$WEZDECK_TEST_STACK_PORT" "$*" >"$TEST_TRACE.stop"
STUB
chmod +x "$tree/scripts/dev/"*.sh
export TEST_TRACE="$fixture/trace"
export WEZDECK_RELEASE_TEST_PORT=33333

"$repo/scripts/dev/release-gate-full.sh" "$tree" base-ref "$run"
mapfile -t started <"$TEST_TRACE.run"
mapfile -t stopped <"$TEST_TRACE.stop"
[[ "${started[0]}" == "$run/test-stack" && "${started[1]}" == 33333 ]]
[[ "${started[2]}" == "$tree" && "${started[3]}" == '--base base-ref --run' ]]
[[ "${stopped[0]}" == "$run/test-stack" && "${stopped[1]}" == 33333 && "${stopped[2]}" == stop ]]

rm -f "$TEST_TRACE.stop"
if TEST_FAIL=1 "$repo/scripts/dev/release-gate-full.sh" "$tree" base-ref "$run"; then
  echo 'expected gate failure' >&2
  exit 1
fi
[[ -f "$TEST_TRACE.stop" ]]
echo 'release gate isolation: ok'
