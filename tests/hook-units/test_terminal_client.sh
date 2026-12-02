#!/usr/bin/env bash
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TEST_ROOT="$(mktemp -d /tmp/wezdeck-terminal-test.XXXXXX)"
socket="$TEST_ROOT/tmux.sock"
trap 'tmux -S "$socket" kill-server 2>/dev/null || true; rm -rf "$TEST_ROOT"' EXIT
mkdir -p "$TEST_ROOT/bin" "$TEST_ROOT/windows/Microsoft/WindowsApps"
printf '%s\n' '#!/usr/bin/env bash' 'printf "%s\n" "${@: -1}"' > "$TEST_ROOT/bin/wslpath"
printf '#!/usr/bin/env bash\nexit 0\n' > "$TEST_ROOT/windows/Microsoft/WindowsApps/wt.exe"
chmod +x "$TEST_ROOT/bin/wslpath" "$TEST_ROOT/windows/Microsoft/WindowsApps/wt.exe"
export PATH="$TEST_ROOT/bin:$PATH"
export WSL_DISTRO_NAME=TestDistro
export WINDOWS_RUNTIME_STATE_WSL="$TEST_ROOT/state"
export WINDOWS_LOCALAPPDATA_WSL="$TEST_ROOT/windows"
export WINDOWS_USERPROFILE_WSL="$TEST_ROOT/windows"
python3 "$ROOT/scripts/runtime/plugins_compile.py" --repo "$ROOT" --external-dir '' \
  --local-config "$TEST_ROOT/none.json" --out-dir "$TEST_ROOT/plugins" --quiet
export WEZDECK_PLUGIN_REGISTRY="$TEST_ROOT/plugins/registry.generated.json"

tmux -S "$socket" new-session -d -s terminal-test -n agent 'sleep 120'
pane="$(tmux -S "$socket" display-message -p -t terminal-test '#{pane_id}')"
target="$(tmux -S "$socket" display-message -p -t "$pane" '#{session_id}:#{window_id}.#{pane_id}')"

windows_launch="$(WEZDECK_TERMINAL_CLIENT_OVERRIDE=windows-terminal \
  "$ROOT/scripts/runtime/cli/wezdeck-terminal" --describe-launch "$pane" "$socket")"
jq -e --arg target "$target" --arg socket "$socket" '
  .exe | endswith("wt.exe")
' <<< "$windows_launch" >/dev/null
jq -e --arg target "$target" --arg socket "$socket" '
  .args[0:6] == ["-w", "new", "new-tab", "--title", "WezDeck", "--suppressApplicationTitle"]
  and (.args | index("--distribution")) != null
  and (.args | index("TestDistro")) != null
  and (.args | index("--exec")) != null
  and (.args | index("-S")) != null
  and (.args | index($socket)) != null
  and .args[-1] == $target
' <<< "$windows_launch" >/dev/null

wezterm_launch="$(WEZDECK_TERMINAL_CLIENT_OVERRIDE=wezterm WEZDECK_WEZTERM_EXE=/bin/true \
  "$ROOT/scripts/runtime/cli/wezdeck-terminal" --describe-launch "$pane" "$socket")"
jq -e --arg target "$target" '
  (.args | index("--config-file")) != null
  and (.args | index("--always-new-process")) != null
  and .args[-1] == $target
' <<< "$wezterm_launch" >/dev/null

if WEZDECK_TERMINAL_CLIENT_OVERRIDE=invalid \
  "$ROOT/scripts/runtime/cli/wezdeck-terminal" --describe-launch "$pane" "$socket" >/dev/null 2>&1; then
  printf 'invalid terminal client was accepted\n' >&2
  exit 1
fi
if WEZDECK_TERMINAL_CLIENT_OVERRIDE=windows-terminal \
  "$ROOT/scripts/runtime/cli/wezdeck-terminal" --describe-launch '%999999' "$socket" >/dev/null 2>&1; then
  printf 'stale tmux target was accepted\n' >&2
  exit 1
fi
jq '(.plugins[] | select(.id == "windows-terminal") | .enabled) = false' \
  "$WEZDECK_PLUGIN_REGISTRY" > "$TEST_ROOT/disabled-registry.json"
if WEZDECK_TERMINAL_CLIENT_OVERRIDE=windows-terminal WEZDECK_PLUGIN_REGISTRY="$TEST_ROOT/disabled-registry.json" \
  "$ROOT/scripts/runtime/cli/wezdeck-terminal" --describe-launch "$pane" "$socket" >/dev/null 2>&1; then
  printf 'disabled terminal plugin was accepted\n' >&2
  exit 1
fi

printf 'PASS terminal-client\n'
