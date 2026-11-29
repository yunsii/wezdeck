#!/usr/bin/env bash
# Run one release's full regression on its own Web/relay test stack.
set -euo pipefail

tree="$1"
base="$2"
run="$3"
stack="$run/test-stack"
port="${WEZDECK_RELEASE_TEST_PORT:-}"
if [[ -z "$port" ]]; then
  port="$(python3 -c 'import socket; s=socket.socket(); s.bind(("127.0.0.1", 0)); print(s.getsockname()[1]); s.close()')"
fi
cleanup() {
  WEZDECK_TEST_STACK_DIR="$stack" WEZDECK_TEST_STACK_PORT="$port" \
    "$tree/scripts/dev/remote-test-stack.sh" stop || true
}
trap cleanup EXIT
cd "$tree"
WEZDECK_REPO="$tree" WEZDECK_TEST_STACK_DIR="$stack" WEZDECK_TEST_STACK_PORT="$port" \
  scripts/dev/web-affected-tests.sh --base "$base" --run
