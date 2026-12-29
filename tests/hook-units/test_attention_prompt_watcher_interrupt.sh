#!/usr/bin/env bash
# attention-prompt-watcher.sh: Claude Esc on a prompt must end as done.
# Esc writes "[Request interrupted by user for tool use]" and never fires
# Stop, so flipping waiting → running left the session on Working…
# (2026-12-02, AskUserQuestion declined from the web console).
#
# Run directly: bash tests/hook-units/test_attention_prompt_watcher_interrupt.sh
set -u
unset WEZDECK_ATTENTION_STATE_PATH

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
watcher="$repo_root/scripts/runtime/attention-prompt-watcher.sh"
claude_adapter="$repo_root/scripts/runtime/agent-attention/adapters/claude.sh"

pass=0
fail=0
ORIGINAL_PATH="$PATH"
socket="/tmp/tmux-1000/default"

assert_eq() {
  local label="$1" expected="$2" actual="$3"
  if [[ "$expected" == "$actual" ]]; then
    echo "  ✓ $label"; pass=$((pass+1))
  else
    echo "  ✗ $label"
    echo "    expected: $expected"
    echo "    actual:   $actual"
    fail=$((fail+1))
  fi
}

setup_sandbox() {
  local sandbox="$1"
  if [[ -z "$sandbox" || "$sandbox" == /mnt/c/* ]]; then
    echo "SAFETY ABORT: sandbox path resolves to live state ($sandbox)" >&2
    exit 99
  fi
  mkdir -p "$sandbox/wezterm-runtime/state/agent-attention" \
    "$sandbox/wezterm-runtime/logs" "$sandbox/bin" "$sandbox/home/.claude/projects/enc" \
    "$sandbox/run"
  cat > "$sandbox/bin/tmux" <<'TMUX_EOF'
#!/usr/bin/env bash
[[ "${1:-}" != "-S" ]] || shift 2
case "${1:-}" in
  display-message)
    fmt=""; want_fmt=0
    for arg in "$@"; do
      if (( want_fmt == 1 )); then fmt="$arg"; want_fmt=0
      elif [[ "$arg" == "-F" ]]; then want_fmt=1
      fi
    done
    out="$fmt"
    out="${out//#\{socket_path\}/${MOCK_TMUX_SOCKET}}"
    out="${out//#\{session_name\}/wezterm_test_x_aaaaaaaaaa}"
    out="${out//#\{window_id\}/@1}"
    out="${out//#\{pane_id\}/%5}"
    out="${out//#\{pane_current_path\}/${HOME}}"
    out="${out//#\{@wezdeck_interrupted_turn\}/}"
    printf '%s\n' "$out"
    ;;
  list-panes) printf '%%5\n' ;;
  capture-pane) cat "$MOCK_SCREEN" 2>/dev/null; : >"$MOCK_SCREEN.seen" ;;
  *) exit 0 ;;
esac
TMUX_EOF
  chmod +x "$sandbox/bin/tmux"
  export PATH="$sandbox/bin:$ORIGINAL_PATH"
  export HOME="$sandbox/home"
  unset CLAUDE_CONFIG_DIR
  export TMUX="dummy" TMUX_PANE="%5" WEZTERM_PANE="42"
  export MOCK_TMUX_SOCKET="$socket"
  export MOCK_SCREEN="$sandbox/screen.txt"
  export XDG_RUNTIME_DIR="$sandbox/run"
  export WEZTERM_RUNTIME_LOG_FILE="$sandbox/wezterm-runtime/logs/runtime.log"
  export WEZTERM_RUNTIME_LOG_ENABLED=1 WEZTERM_RUNTIME_LOG_LEVEL=info WEZTERM_RUNTIME_LOG_CATEGORIES=""
  export WINDOWS_RUNTIME_STATE_WSL="$sandbox/wezterm-runtime"
  export WEZDECK_ATTENTION_STATE_PATH="$sandbox/wezterm-runtime/state/agent-attention/attention.json"
  export WINDOWS_LOCALAPPDATA_WSL="$sandbox" WINDOWS_USERPROFILE_WSL="$sandbox"
  export WEZTERM_NO_PATH_CACHE=1
  export WEZTERM_ATTENTION_WATCHER_POLL_S=0.1
  export WEZTERM_ATTENTION_WATCHER_MAX_S=10
  : > "$WEZTERM_RUNTIME_LOG_FILE"
}

# Seed a waiting entry through the real adapter (watcher spawn off), then
# run the watcher in the foreground: prompt visible → prompt gone.
run_case() {
  local sandbox="$1" sid="$2" transcript_rows="$3"
  printf '%s\n' "$transcript_rows" > "$sandbox/home/.claude/projects/enc/$sid.jsonl"
  WEZTERM_ATTENTION_WATCHER_DISABLED=1 "$claude_adapter" running >/dev/null 2>&1 \
    <<<"{\"session_id\":\"$sid\",\"hook_event_name\":\"UserPromptSubmit\",\"prompt\":\"ship\"}" || true
  WEZTERM_ATTENTION_WATCHER_DISABLED=1 "$claude_adapter" waiting >/dev/null 2>&1 \
    <<<"{\"session_id\":\"$sid\",\"hook_event_name\":\"Notification\",\"notification_type\":\"elicitation_dialog\",\"message\":\"Claude needs your input\"}" || true
  printf 'Which version?\n  Enter to select · Esc to cancel\n' > "$MOCK_SCREEN"
  rm -f "$MOCK_SCREEN.seen"
  "$watcher" "$sid" "42" "$socket" "wezterm_test_x_aaaaaaaaaa" "@1" "%5" "" "key-$sid" &
  local pid=$! i
  # swap the screen only after the watcher has read the prompt once; a fixed
  # sleep raced its first poll on a cold macOS runner
  for ((i = 0; i < 100; i++)); do
    [[ -e "$MOCK_SCREEN.seen" ]] && break
    sleep 0.1
  done
  sleep 0.2
  printf '> \n' > "$MOCK_SCREEN"
  wait "$pid"
}

status_of() {
  jq -r --arg s "$2" '.entries[$s].status // ""' \
    "$1/wezterm-runtime/state/agent-attention/attention.json" 2>/dev/null
}

echo "▸ attention-prompt-watcher Claude interrupt"

prefix='{"type":"user","message":{"role":"user","content":"ship"}}
{"type":"assistant","message":{"role":"assistant","content":[{"type":"tool_use","id":"t1","name":"AskUserQuestion","input":{}}]}}'

sandbox="$(mktemp -d)"
setup_sandbox "$sandbox"
run_case "$sandbox" "claude-esc-1" "$prefix
{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"t1\",\"is_error\":true,\"content\":\"The user doesn't want to proceed with this tool use.\"}]}}
{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"[Request interrupted by user for tool use]\"}]}}
{\"type\":\"last-prompt\"}"
assert_eq "Esc on AskUserQuestion → done" "done" "$(status_of "$sandbox" claude-esc-1)"
assert_eq "log names the reason" "1" \
  "$(grep -c 'watcher flipped waiting to done.*reason="claude_user_interrupt"' "$WEZTERM_RUNTIME_LOG_FILE")"
rm -rf "$sandbox"

sandbox="$(mktemp -d)"
setup_sandbox "$sandbox"
run_case "$sandbox" "claude-answer-1" "$prefix
{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"tool_result\",\"tool_use_id\":\"t1\",\"content\":\"User has answered: v2\"}]}}"
assert_eq "Answered AskUserQuestion → running" "running" "$(status_of "$sandbox" claude-answer-1)"
rm -rf "$sandbox"

# An old interrupt followed by a new prompt and assistant work is not idle.
sandbox="$(mktemp -d)"
setup_sandbox "$sandbox"
run_case "$sandbox" "claude-resumed-1" "{\"type\":\"user\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"[Request interrupted by user]\"}]}}
$prefix"
assert_eq "Earlier interrupt then new turn → running" "running" "$(status_of "$sandbox" claude-resumed-1)"
rm -rf "$sandbox"

# A subagent's interrupt row (isSidechain) does not end the main turn.
sandbox="$(mktemp -d)"
setup_sandbox "$sandbox"
run_case "$sandbox" "claude-sidechain-1" "$prefix
{\"type\":\"user\",\"isSidechain\":true,\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"[Request interrupted by user]\"}]}}"
assert_eq "Sidechain interrupt → running" "running" "$(status_of "$sandbox" claude-sidechain-1)"
rm -rf "$sandbox"

# The footer can sit outside an 80x24 pane, so the watcher never sees the
# prompt at all (2026-12-29). The interrupt row alone must settle it, but only
# a row newer than the waiting entry: an older one belongs to an earlier turn.
run_unseen_case() {
  local sandbox="$1" sid="$2" row_ts="$3"
  : > "$sandbox/home/.claude/projects/enc/$sid.jsonl"
  WEZTERM_ATTENTION_WATCHER_DISABLED=1 "$claude_adapter" waiting >/dev/null 2>&1 \
    <<<"{\"session_id\":\"$sid\",\"hook_event_name\":\"Notification\",\"notification_type\":\"permission_prompt\",\"message\":\"Claude needs your permission\"}" || true
  printf '%s\n' "{\"type\":\"user\",\"timestamp\":\"$row_ts\",\"message\":{\"role\":\"user\",\"content\":[{\"type\":\"text\",\"text\":\"[Request interrupted by user for tool use]\"}]}}" \
    > "$sandbox/home/.claude/projects/enc/$sid.jsonl"
  printf '> \n' > "$MOCK_SCREEN"
  WEZTERM_ATTENTION_WATCHER_MAX_S=3 "$watcher" "$sid" "42" "$socket" "wezterm_test_x_aaaaaaaaaa" "@1" "%5" "" "key-$sid"
}

sandbox="$(mktemp -d)"
setup_sandbox "$sandbox"
run_unseen_case "$sandbox" "claude-unseen-1" "2099-01-01T00:00:00.000Z"
assert_eq "Esc on a prompt never seen on screen → done" "done" "$(status_of "$sandbox" claude-unseen-1)"
rm -rf "$sandbox"

sandbox="$(mktemp -d)"
setup_sandbox "$sandbox"
run_unseen_case "$sandbox" "claude-unseen-2" "2020-01-01T00:00:00.000Z"
assert_eq "Interrupt older than the prompt → still waiting" "waiting" "$(status_of "$sandbox" claude-unseen-2)"
rm -rf "$sandbox"

echo
echo "  $pass passed, $fail failed"
(( fail == 0 ))
