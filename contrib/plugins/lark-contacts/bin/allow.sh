#!/usr/bin/env bash
set -euo pipefail

plugin_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
source "$plugin_dir/../../../scripts/runtime/runtime-env-lib.sh"
runtime_env_load_managed
IFS= read -r device || true
allowed=false
if [[ -n "$device" && "${WEZDECK_LARK_CONTACTS_DEVICE_IDS:-}" == '*' ]]; then
  allowed=true
fi
IFS=, read -r -a ids <<<"${WEZDECK_LARK_CONTACTS_DEVICE_IDS:-}"
for id in "${ids[@]}"; do
  if [[ -n "$device" && "${id//[[:space:]]/}" == "$device" ]]; then
    allowed=true
    break
  fi
done
printf '{"ok":%s}\n' "$allowed"
