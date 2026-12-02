#!/usr/bin/env bash
set -euo pipefail

root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
test_root="$(mktemp -d /tmp/wezdeck-terminal-selection.XXXXXX)"
socket="$test_root/tmux.sock"
trap 'tmux -S "$socket" kill-server 2>/dev/null || true; rm -rf "$test_root"' EXIT
mkdir -p "$test_root/bin" "$test_root/windows/Microsoft/WindowsApps"
printf '%s\n' '#!/usr/bin/env bash' 'printf "%s\n" "${@: -1}"' > "$test_root/bin/wslpath"
printf '#!/usr/bin/env bash\nexit 0\n' > "$test_root/windows/Microsoft/WindowsApps/wt.exe"
chmod +x "$test_root/bin/wslpath" "$test_root/windows/Microsoft/WindowsApps/wt.exe"
export PATH="$test_root/bin:$PATH"
export WSL_DISTRO_NAME=TestDistro
export WINDOWS_RUNTIME_STATE_WSL="$test_root/state"
export WINDOWS_LOCALAPPDATA_WSL="$test_root/windows"
export WINDOWS_USERPROFILE_WSL="$test_root/windows"
export WEZDECK_WEZTERM_EXE=/bin/true
export WEZDECK_TERMINAL_CLIENT_STATE="$test_root/selection.json"
unset WEZDECK_TERMINAL_CLIENT WEZDECK_TERMINAL_CLIENT_OVERRIDE
printf '{"client":"wezterm"}\n' > "$WEZDECK_TERMINAL_CLIENT_STATE"
python3 "$root/scripts/runtime/plugins_compile.py" --repo "$root" --external-dir '' \
  --local-config "$test_root/none.json" --out-dir "$test_root/plugins" --quiet
jq '(.plugins[] | select(.id == "windows-terminal") | .terminal.settings) = null' \
  "$test_root/plugins/registry.generated.json" > "$test_root/registry.json"
export WEZDECK_PLUGIN_REGISTRY="$test_root/registry.json"
client="$root/scripts/runtime/cli/wezdeck-terminal-client"

[[ "$("$client" status | jq -r '.selected')" == wezterm ]]
[[ "$("$client" status | jq '[.options[] | select(.available)] | length')" == 2 ]]
[[ "$("$client" select windows-terminal | jq -r '.selected')" == windows-terminal ]]
[[ "$(jq -r '.client' "$WEZDECK_TERMINAL_CLIENT_STATE")" == windows-terminal ]]

tmux -S "$socket" new-session -d -s terminal-selection -n agent 'sleep 60'
pane="$(tmux -S "$socket" display-message -p -t terminal-selection '#{pane_id}')"
"$root/scripts/runtime/cli/wezdeck-terminal" --describe-launch "$pane" "$socket" |
  jq -e '.exe | endswith("wt.exe")' >/dev/null

jq '(.plugins[] | select(.id == "wezterm") | .enabled) = false' \
  "$WEZDECK_PLUGIN_REGISTRY" > "$test_root/disabled.json"
WEZDECK_PLUGIN_REGISTRY="$test_root/disabled.json" "$client" select wezterm >/dev/null 2>&1 && {
  printf 'disabled plugin was selected\n' >&2; exit 1;
}
[[ "$(jq -r '.client' "$WEZDECK_TERMINAL_CLIENT_STATE")" == windows-terminal ]]
[[ "$("$client" select wezterm | jq -r '.selected')" == wezterm ]]
# Managed panes export shared.env, so a pane's WEZDECK_TERMINAL_CLIENT is the
# file's value when the pane started. Selection reads the configuration
# instead; only WEZDECK_TERMINAL_CLIENT_OVERRIDE forces a client.
source "$root/scripts/runtime/runtime-env-lib.sh"
source "$root/scripts/runtime/terminal-client-selection-lib.sh"
export WEZTERM_WSL_SHARED_ENV="$test_root/shared.env"
printf "WEZDECK_TERMINAL_CLIENT='windows-terminal'\n" > "$WEZTERM_WSL_SHARED_ENV"
printf '{"client":"wezterm"}\n' > "$WEZDECK_TERMINAL_CLIENT_STATE"
[[ "$(WEZDECK_TERMINAL_CLIENT=windows-terminal terminal_client_selected "$root")" == wezterm ]] ||
  { printf 'an exported shared.env value overrode the Web choice\n' >&2; exit 1; }
rm -f "$WEZDECK_TERMINAL_CLIENT_STATE"
printf "WEZDECK_TERMINAL_CLIENT='wezterm'\n" > "$WEZTERM_WSL_SHARED_ENV"
[[ "$(WEZDECK_TERMINAL_CLIENT=windows-terminal terminal_client_selected "$root")" == wezterm ]] ||
  { printf 'a stale pane value beat the edited shared.env\n' >&2; exit 1; }
printf '{"client":"wezterm"}\n' > "$WEZDECK_TERMINAL_CLIENT_STATE"
[[ "$(WEZDECK_TERMINAL_CLIENT_OVERRIDE=windows-terminal terminal_client_selected "$root")" == windows-terminal ]] ||
  { printf 'the override was ignored\n' >&2; exit 1; }
printf 'PASS terminal-selection\n'
