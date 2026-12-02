#!/usr/bin/env bash
set -euo pipefail

REPO_ROOT="$(cd "$(dirname "$0")/../.." && pwd)"
TEST_ROOT="$(mktemp -d /tmp/wezdeck-unavailable-debug.XXXXXX)"
trap 'rm -rf "$TEST_ROOT"' EXIT
NVM_DIR="$TEST_ROOT/.nvm"
FAKE_BIN="$NVM_DIR/versions/node/v22.21.1/bin"
HOME_DIR="$TEST_ROOT/home"
LOG="$TEST_ROOT/claude.args"
mkdir -p "$FAKE_BIN" "$NVM_DIR/alias" "$HOME_DIR/.config/wezdeck/agent-profiles"
printf '22\n' > "$NVM_DIR/alias/default"
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" > "${CLAUDE_TEST_LOG:?}"\n' > "$FAKE_BIN/claude"
chmod +x "$FAKE_BIN/claude"
printf '{"disabled":true,"note":"currently unavailable"}\n' > "$HOME_DIR/.config/wezdeck/agent-profiles/claude.json"

if env -i HOME="$HOME_DIR" NVM_DIR="$NVM_DIR" CLAUDE_TEST_LOG="$LOG" \
  PATH=/usr/bin:/bin WEZTERM_NO_LOADING_BANNER=1 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" claude > "$TEST_ROOT/blocked.out" 2>&1; then
  printf 'disabled profile started outside group debugging\n' >&2
  exit 1
fi
[[ ! -e "$LOG" ]]
grep -qF 'profile claude is disabled' "$TEST_ROOT/blocked.out"

env -i HOME="$HOME_DIR" NVM_DIR="$NVM_DIR" CLAUDE_TEST_LOG="$LOG" \
  PATH=/usr/bin:/bin WEZTERM_NO_LOADING_BANNER=1 WEZDECK_DEBUG_UNAVAILABLE_AGENT=1 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" claude
[[ -s "$LOG" ]]
jq -e '.disabled == true' "$HOME_DIR/.config/wezdeck/agent-profiles/claude.json" >/dev/null
printf 'PASS unavailable-group-debug\n'
