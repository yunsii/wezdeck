#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "$0")/../.." && pwd)"
fixture="$(mktemp -d)"
trap 'rm -rf "$fixture"' EXIT
STATE="$fixture/state"
source "$repo/scripts/dev/release-queue-lib.sh"
git init -qb master "$fixture/repo"
git -C "$fixture/repo" config user.name 'Gate test'
git -C "$fixture/repo" config user.email 'gate@example.invalid'
printf 'first\n' >"$fixture/repo/version"
git -C "$fixture/repo" add version
git -C "$fixture/repo" commit -qm 'test: first'
first="$(git -C "$fixture/repo" rev-parse HEAD)"
printf 'second\n' >"$fixture/repo/version"
git -C "$fixture/repo" commit -qam 'test: second'
second="$(git -C "$fixture/repo" rev-parse HEAD)"
cd "$fixture/repo"

release_state_update gate_passed "$first"
release_gate_covers "$first" "$first"
release_gate_covers "$first" "$second"
if release_gate_covers "$second" "$second"; then
  echo 'an ungated newer commit was accepted' >&2
  exit 1
fi
release_state_update gate_passed "$second"
release_gate_covers "$second" "$second"
echo 'release gate state: ok'
