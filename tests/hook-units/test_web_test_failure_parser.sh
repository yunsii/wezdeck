#!/usr/bin/env bash
set -euo pipefail
repo="$(cd "$(dirname "$0")/../.." && pwd)"
source "$repo/scripts/dev/web-test-failure-lib.sh"
log="$(mktemp)"
trap 'rm -f "$log"' EXIT
printf '\033[41m FAIL \033[49m tests/agents.cdp.test.ts > Agent settings\n' > "$log"
printf ' FAIL  tests/session-delete.cdp.test.ts > Delete session\n' >> "$log"
printf ' RUN  tests/other.cdp.test.ts\n' >> "$log"
mapfile -t failed < <(failed_cdp_files_from_log "$log")
[[ ${#failed[@]} == 2 && ${failed[0]} == tests/agents.cdp.test.ts &&
   ${failed[1]} == tests/session-delete.cdp.test.ts ]] || {
  printf 'unexpected failed files: %s\n' "${failed[*]}" >&2
  exit 1
}
printf 'PASS colored CDP failure parsing\n'
