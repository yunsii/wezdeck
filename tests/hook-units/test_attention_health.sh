#!/usr/bin/env bash
set -euo pipefail

repo="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
export WEZDECK_ATTENTION_STATE_PATH="$tmp/attention.json"

printf '%s\n' '{"entries":{"active":{"status":"waiting","tmux_pane":"%1"}}}' > "$WEZDECK_ATTENTION_STATE_PATH"
result="$("$repo/scripts/dev/attention-health.sh" --json)"
jq -e '.status == "healthy" and .entries.total == 1 and .entries.waiting == 1 and
  (.warnings | length) == 0 and (has("live_panes") | not) and (has("wezterm_cli_panes") | not)' \
  <<< "$result" >/dev/null

printf '%s\n' '{"entries":{"broken":{"status":"running"}}}' > "$WEZDECK_ATTENTION_STATE_PATH"
if "$repo/scripts/dev/attention-health.sh" --json > "$tmp/warning.json"; then
  echo 'missing tmux pane should warn' >&2
  exit 1
fi
jq -e '.status == "warning" and .entries.malformed == 1 and (.warnings | length) == 1' \
  "$tmp/warning.json" >/dev/null
printf 'PASS attention-health follows shared state without WezTerm\n'
