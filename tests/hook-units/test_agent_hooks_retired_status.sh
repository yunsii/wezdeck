#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
test_home="$(mktemp -d /tmp/wezdeck-agent-hooks.XXXXXX)"
trap 'rm -rf "$test_home"' EXIT
mkdir -p "$test_home/.codex"

jq -n --arg retired "bash $repo_root/scripts/runtime/tmux-status-refresh.sh --force --refresh-client >/dev/null 2>&1 &" '
  { hooks: { Stop: [{ hooks: [
    {type:"command",command:$retired},
    {type:"command",command:"custom-stop"}
  ] }] } }
' > "$test_home/.codex/hooks.json"

AGENT_HOOKS_HOME="$test_home" "$repo_root/scripts/dev/agent-hooks.sh" install --provider codex >/dev/null
AGENT_HOOKS_HOME="$test_home" "$repo_root/scripts/dev/agent-hooks.sh" check --provider codex --quiet
[[ "$(AGENT_HOOKS_HOME="$test_home" "$repo_root/scripts/dev/agent-hooks.sh" install --provider codex)" == *'status=unchanged'* ]]
jq -e --arg retired "bash $repo_root/scripts/runtime/tmux-status-refresh.sh --force --refresh-client >/dev/null 2>&1 &" '
  [.hooks[][]?.hooks[]?.command] as $commands
  | ($commands | index("custom-stop") != null)
    and ($commands | index($retired) == null)
' "$test_home/.codex/hooks.json" >/dev/null
printf 'PASS retired tmux status hook removed\n'
