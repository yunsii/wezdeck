#!/usr/bin/env bash
set -euo pipefail

plugin_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$plugin_dir/../../../scripts/runtime/runtime-env-lib.sh"
runtime_env_load_managed

profile="${WEZDECK_LARK_CONTACTS_PROFILE:-}"
expected="${WEZDECK_LARK_CONTACTS_EXPECTED_OPEN_ID:-}"
if [[ -z "$profile" || -z "$expected" ]]; then
  printf '{"ok":false}\n'
  exit 0
fi
raw="$(lark-cli auth status --json --verify --profile "$profile" 2>/dev/null)" || {
  printf '{"ok":false}\n'
  exit 0
}
if jq -e --arg expected "$expected" \
  '.identities.user.status == "ready" and .identities.user.openId == $expected and .verified == true' \
  <<<"$raw" >/dev/null; then
  identity="$(printf '%s' "$profile:$expected" | sha256sum | cut -d' ' -f1)"
  jq -cn --arg identity "$identity" '{ok:true, identity:$identity}'
else
  printf '{"ok":false}\n'
fi
