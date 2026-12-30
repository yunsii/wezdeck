#!/usr/bin/env bash
# Provider adapter coverage for the agent-attention hook layer.
#
# Drive: scripts/dev/test-lua-units.sh (or run this file directly).
set -u
# Agent panes inherit the live attention path; a direct run must not write
# fixtures there (a leaked sid-new hid a real session on 2026-12-01).
unset WEZDECK_ATTENTION_STATE_PATH

guard_sandbox_paths() {
  local p="$1"
  if [[ -z "$p" || "$p" == /mnt/c/* ]]; then
    echo "SAFETY ABORT: sandbox path resolves to live state ($p)" >&2
    exit 99
  fi
}

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
# date +%s%3N fixtures on macOS
. "$repo_root/scripts/runtime/posix-compat-lib.sh"
claude_adapter="$repo_root/scripts/runtime/agent-attention/adapters/claude.sh"
codex_adapter="$repo_root/scripts/runtime/agent-attention/adapters/codex.sh"
grok_adapter="$repo_root/scripts/runtime/agent-attention/adapters/grok.sh"
agy_adapter="$repo_root/scripts/runtime/agent-attention/adapters/agy.sh"

pass=0
fail=0

setup_sandbox() {
  local sandbox="$1" tmux_socket="$2" tmux_session="$3" tmux_pane="$4"
  guard_sandbox_paths "$sandbox/wezterm-runtime"
  mkdir -p "$sandbox/wezterm-runtime/state/agent-attention" \
    "$sandbox/wezterm-runtime/logs" "$sandbox/bin" "$sandbox/home" "$sandbox/project"
  export WEZTERM_RUNTIME_LOG_FILE="$sandbox/wezterm-runtime/logs/runtime.log"
  : > "$WEZTERM_RUNTIME_LOG_FILE"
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
    out="${out//#\{session_name\}/${MOCK_TMUX_SESSION}}"
    out="${out//#\{window_id\}/${MOCK_TMUX_WINDOW}}"
    out="${out//#\{pane_id\}/${MOCK_TMUX_PANE}}"
    out="${out//#\{pane_current_path\}/${HOME}}"
    out="${out//#\{@wezdeck_interrupted_turn\}/${MOCK_INTERRUPTED_TURN:-}}"
    printf '%s\n' "$out"
    ;;
  *) exit 0 ;;
esac
TMUX_EOF
  chmod +x "$sandbox/bin/tmux"

  export PATH="$sandbox/bin:$ORIGINAL_PATH"
  export HOME="$sandbox/home"
  export CODEX_PROJECT_DIR="$sandbox/project"
  export TMUX="dummy"
  export MOCK_TMUX_SOCKET="$tmux_socket"
  export MOCK_TMUX_SESSION="$tmux_session"
  export MOCK_TMUX_WINDOW="@1"
  export MOCK_TMUX_PANE="$tmux_pane"
  export WINDOWS_RUNTIME_STATE_WSL="$sandbox/wezterm-runtime"
  export WEZDECK_ATTENTION_STATE_PATH="$sandbox/wezterm-runtime/state/agent-attention/attention.json"
  export WINDOWS_LOCALAPPDATA_WSL="$sandbox"
  export WINDOWS_USERPROFILE_WSL="$sandbox"
  export WEZTERM_NO_PATH_CACHE=1
  export WEZTERM_PANE="42"
  export TMUX_PANE="$tmux_pane"
  # Do not inherit host always-approve gate into sandboxed Grok tests.
  unset WEZTERM_ATTENTION_GROK_ALWAYS_APPROVE 2>/dev/null || true
}

state_file_in() {
  printf '%s/wezterm-runtime/state/agent-attention/attention.json' "$1"
}

field_for() {
  local sandbox="$1" sid="$2" field="$3"
  jq -r --arg s "$sid" --arg f "$field" \
    '.entries[$s][$f] // ""' "$(state_file_in "$sandbox")" 2>/dev/null \
    || printf ''
}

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

ORIGINAL_PATH="$PATH"
ORIGINAL_HOME="$HOME"
socket="/tmp/tmux-1000/default"
session="wezterm_test_x_aaaaaaaaaa"

echo "▸ agent-attention provider adapters"

sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
printf '%s' '{"thread_id":"codex-thread-1","prompt":"build it\nwith details","hook_event_name":"UserPromptSubmit"}' \
  | "$codex_adapter" running >/dev/null 2>&1 || true
assert_eq "Codex thread_id keys the entry" "running" "$(field_for "$sandbox" "codex-thread-1" "status")"
assert_eq "Codex prompt first line becomes reason" "build it" "$(field_for "$sandbox" "codex-thread-1" "reason")"
rm -rf "$sandbox"

sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
printf '%s' '{"thread_id":"codex-detached","tool_name":"Bash","hook_event_name":"PostToolUse"}' \
  | env -u TMUX -u TMUX_PANE -u WEZTERM_PANE "$codex_adapter" resolved >/dev/null 2>&1 || true
assert_eq "Detached Codex PostToolUse cannot create a running entry" "" "$(field_for "$sandbox" "codex-detached" "status")"
printf '%s' '{"thread_id":"codex-detached","tool_name":"Bash","hook_event_name":"PostToolUse"}' \
  | "$codex_adapter" resolved >/dev/null 2>&1 || true
assert_eq "Attached Codex PostToolUse can create a running entry" "running" "$(field_for "$sandbox" "codex-detached" "status")"
rm -rf "$sandbox"

sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
printf '%s' '{"threadId":"codex-thread-2","tool_name":"Bash","hook_event_name":"PermissionRequest"}' \
  | "$codex_adapter" waiting >/dev/null 2>&1 || true
assert_eq "Codex threadId fallback works" "waiting" "$(field_for "$sandbox" "codex-thread-2" "status")"
assert_eq "Codex permission reason falls back to tool name" "Bash" "$(field_for "$sandbox" "codex-thread-2" "reason")"
rm -rf "$sandbox"

sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
mkdir -p "$HOME/.codex"
printf '%s\n' 'approvals_reviewer = "auto_review"' > "$HOME/.codex/config.toml"
printf '%s' '{"thread_id":"codex-thread-auto","prompt":"continue","hook_event_name":"UserPromptSubmit"}' \
  | "$codex_adapter" running >/dev/null 2>&1 || true
printf '%s' '{"thread_id":"codex-thread-auto","tool_name":"Bash","hook_event_name":"PermissionRequest"}' \
  | "$codex_adapter" waiting >/dev/null 2>&1 || true
assert_eq "Codex auto-review PermissionRequest does not become waiting" "running" "$(field_for "$sandbox" "codex-thread-auto" "status")"
rm -rf "$sandbox"

sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
set +e
printf '%s' '{"session_id":"claude-session-1","prompt":"hello claude\nsecond","hook_event_name":"UserPromptSubmit"}' \
  | "$claude_adapter" running >/dev/null 2>"$sandbox/stderr"
claude_ups_rc=$?
set -e
assert_eq "Claude UserPromptSubmit exit 0 (no set -u abort)" "0" "$claude_ups_rc"
assert_eq "Claude adapter preserves session_id" "running" "$(field_for "$sandbox" "claude-session-1" "status")"
assert_eq "Claude adapter preserves prompt reason" "hello claude" "$(field_for "$sandbox" "claude-session-1" "reason")"
assert_eq "Claude UserPromptSubmit sticky last_user_prompt" "hello claude" \
  "$(field_for "$sandbox" "claude-session-1" "last_user_prompt")"
if grep -q 'unbound variable' "$sandbox/stderr" 2>/dev/null; then
  echo "FAIL Claude UserPromptSubmit must not nounset-abort (saw: $(tr '\n' ' ' <"$sandbox/stderr"))" >&2
  fail=$((fail + 1))
else
  pass=$((pass + 1))
  echo "  ok  Claude UserPromptSubmit no unbound-variable stderr"
fi
rm -rf "$sandbox"

# EXIT trap must leave hook aborted in runtime.log on non-zero exit.
sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
set +e
AGENT_ATTENTION_FORCE_ABORT=1 "$repo_root/scripts/runtime/agent-attention/emit.sh" running \
  >/dev/null 2>"$sandbox/stderr"
abort_rc=$?
set -e
assert_eq "FORCE_ABORT exits non-zero" "1" "$abort_rc"
if grep -q 'message="hook aborted"' "$WEZTERM_RUNTIME_LOG_FILE" 2>/dev/null; then
  pass=$((pass + 1))
  echo "  ok  FORCE_ABORT writes hook aborted to runtime.log"
else
  fail=$((fail + 1))
  echo "FAIL FORCE_ABORT missing hook aborted in $WEZTERM_RUNTIME_LOG_FILE" >&2
  echo "    log: $(tr '\n' ' ' <"$WEZTERM_RUNTIME_LOG_FILE" 2>/dev/null)" >&2
fi
rm -rf "$sandbox"

# Degraded JSON object (no identity fields) → warn, still fail-open.
sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
printf '%s' '{"unrelated":true}' \
  | "$claude_adapter" running >/dev/null 2>&1 || true
if grep -q 'message="adapter payload degraded"' "$WEZTERM_RUNTIME_LOG_FILE" 2>/dev/null; then
  pass=$((pass + 1))
  echo "  ok  degraded payload warns in runtime.log"
else
  fail=$((fail + 1))
  echo "FAIL missing adapter payload degraded warn" >&2
fi
rm -rf "$sandbox"

sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
focus_dir="$sandbox/wezterm-runtime/state/agent-attention/tmux-focus"
mkdir -p "$focus_dir"
printf '%%5\n' >"$focus_dir/${socket//\//_}__${session}.txt"
printf '{"focused_wezterm_pane_id":"42"}\n' \
  >"$sandbox/wezterm-runtime/state/agent-attention/live-panes.json"
printf '%s' '{"session_id":"claude-wait-1","hook_event_name":"Notification","notification_type":"permission_prompt","message":"Claude needs your permission to use Bash"}' \
  | "$claude_adapter" waiting >/dev/null 2>&1 || true
assert_eq "Claude permission_prompt becomes waiting despite stale WezTerm focus" "waiting" "$(field_for "$sandbox" "claude-wait-1" "status")"
rm -rf "$sandbox"

sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
printf '%s' '{"session_id":"claude-idle-1","hook_event_name":"UserPromptSubmit","prompt":"go"}' \
  | "$claude_adapter" running >/dev/null 2>&1 || true
printf '%s' '{"session_id":"claude-idle-1","hook_event_name":"Notification","notification_type":"idle_prompt","message":"idle"}' \
  | "$claude_adapter" waiting >/dev/null 2>&1 || true
assert_eq "Claude idle_prompt does not flip running" "running" "$(field_for "$sandbox" "claude-idle-1" "status")"
rm -rf "$sandbox"

# Claude API Error: TUI returns to the prompt but Stop often never fires.
# idle_prompt + transcript isApiErrorMessage → done (match the terminal).
sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
mkdir -p "$sandbox/home/.claude/projects/enc"
printf '%s\n' \
  '{"type":"user","message":{"role":"user","content":"go"}}' \
  '{"type":"assistant","isApiErrorMessage":true,"message":{"role":"assistant","model":"<synthetic>","content":[{"type":"text","text":"API Error: 500 boom"}]}}' \
  > "$sandbox/home/.claude/projects/enc/claude-api-err-1.jsonl"
printf '%s' '{"session_id":"claude-api-err-1","hook_event_name":"UserPromptSubmit","prompt":"go"}' \
  | "$claude_adapter" running >/dev/null 2>&1 || true
printf '%s' '{"session_id":"claude-api-err-1","hook_event_name":"Notification","notification_type":"idle_prompt","message":"Claude is waiting for your input"}' \
  | "$claude_adapter" waiting >/dev/null 2>&1 || true
assert_eq "Claude idle_prompt after API Error becomes done" "done" "$(field_for "$sandbox" "claude-api-err-1" "status")"
assert_eq "Claude API Error done_kind" "api_error" "$(field_for "$sandbox" "claude-api-err-1" "done_kind")"
rm -rf "$sandbox"

# Kimi / gateway: API Error shown in TUI but no isApiErrorMessage row — only
# user + api-request*. idle_prompt must still end the turn. Transcript lives
# under ~/.config/claude-profiles/kimi-home (not ~/.claude); lookup must find
# it even when CLAUDE_CONFIG_DIR is unset in the hook env.
sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
mkdir -p "$sandbox/home/.config/claude-profiles/kimi-home/projects/enc"
printf '%s\n' \
  '{"type":"user","message":{"role":"user","content":"hello"}}' \
  '{"type":"api-request","id":"req-1"}' \
  '{"type":"api-request","id":"req-2"}' \
  > "$sandbox/home/.config/claude-profiles/kimi-home/projects/enc/claude-kimi-incomplete-1.jsonl"
unset CLAUDE_CONFIG_DIR 2>/dev/null || true
printf '%s' '{"session_id":"claude-kimi-incomplete-1","hook_event_name":"UserPromptSubmit","prompt":"hello"}' \
  | "$claude_adapter" running >/dev/null 2>&1 || true
printf '%s' '{"session_id":"claude-kimi-incomplete-1","hook_event_name":"Notification","notification_type":"idle_prompt","message":"Claude is waiting for your input"}' \
  | "$claude_adapter" waiting >/dev/null 2>&1 || true
assert_eq "Kimi idle_prompt after user+api-request becomes done" "done" "$(field_for "$sandbox" "claude-kimi-incomplete-1" "status")"
assert_eq "Kimi incomplete done_kind" "api_error" "$(field_for "$sandbox" "claude-kimi-incomplete-1" "done_kind")"
rm -rf "$sandbox"

# Idle compaction after a finished turn leaves a compact-summary user row
# followed by api-request-route. That is not an unanswered prompt: the idle
# prompt 60s later must not re-finish the turn (a new done ts re-raised the
# 收件箱 unread, 2026-12-10).
sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
mkdir -p "$sandbox/home/.claude/projects/enc"
printf '%s\n' \
  '{"type":"user","message":{"role":"user","content":"go"}}' \
  '{"type":"assistant","message":{"role":"assistant","model":"claude-opus-5-5","content":[{"type":"text","text":"done"}]}}' \
  '{"type":"api-request-route","provider":"anthropic"}' \
  '{"type":"system","subtype":"compact_boundary","content":"Conversation compacted"}' \
  '{"type":"user","isCompactSummary":true,"message":{"role":"user","content":"This session is being continued from a previous conversation that ran out of context."}}' \
  '{"type":"system","subtype":"informational","content":"Compacted while idle"}' \
  '{"type":"api-request-route","provider":"anthropic"}' \
  > "$sandbox/home/.claude/projects/enc/claude-compact-idle-1.jsonl"
printf '%s' '{"session_id":"claude-compact-idle-1","hook_event_name":"UserPromptSubmit","prompt":"go"}' \
  | "$claude_adapter" running >/dev/null 2>&1 || true
printf '%s' '{"session_id":"claude-compact-idle-1","hook_event_name":"Stop"}' \
  | "$claude_adapter" done >/dev/null 2>&1 || true
done_ts="$(field_for "$sandbox" "claude-compact-idle-1" "ts")"
printf '%s' '{"session_id":"claude-compact-idle-1","hook_event_name":"Notification","notification_type":"idle_prompt","message":"Claude is waiting for your input"}' \
  | "$claude_adapter" waiting >/dev/null 2>&1 || true
assert_eq "idle_prompt after idle compaction keeps done" "done" "$(field_for "$sandbox" "claude-compact-idle-1" "status")"
assert_eq "idle_prompt after idle compaction is not an API Error" "" "$(field_for "$sandbox" "claude-compact-idle-1" "done_kind")"
assert_eq "idle_prompt after idle compaction keeps the done ts" "$done_ts" "$(field_for "$sandbox" "claude-compact-idle-1" "ts")"
rm -rf "$sandbox"

# Grok loads Claude hooks via compat and sends camelCase payloads. Turn
# complete fires Notification with message "Turn complete" — must NOT raise
# ⚠ waiting after a correct Stop→done.
sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
printf '%s' '{"sessionId":"grok-session-1","hookEventName":"UserPromptSubmit","prompt":"fix waiting\nmore"}' \
  | "$claude_adapter" running >/dev/null 2>&1 || true
assert_eq "Grok camelCase sessionId keys the entry" "running" "$(field_for "$sandbox" "grok-session-1" "status")"
assert_eq "Grok camelCase prompt becomes reason" "fix waiting" "$(field_for "$sandbox" "grok-session-1" "reason")"
printf '%s' '{"sessionId":"grok-session-1","hookEventName":"Stop","stopReason":"end_turn","message":"Turn complete"}' \
  | "$claude_adapter" done >/dev/null 2>&1 || true
assert_eq "Grok Stop becomes done" "done" "$(field_for "$sandbox" "grok-session-1" "status")"
printf '%s' '{"sessionId":"grok-session-1","hookEventName":"Notification","message":"Turn complete"}' \
  | "$claude_adapter" waiting >/dev/null 2>&1 || true
assert_eq "Grok turn_complete Notification does not overwrite done" "done" "$(field_for "$sandbox" "grok-session-1" "status")"
rm -rf "$sandbox"

# Agy's hook payload uses conversationId, and its Stop handler must return a
# valid decision object while still emitting the shared attention state.
sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
export WEZDECK_AGY_MANAGED=1
export WEZTERM_ATTENTION_JOURNAL_FILE="$sandbox/wezterm-runtime/logs/transitions.jsonl"
# Pinned clock: the fast path needs now >= ts, and a new turn must stamp a
# later turn_started; a CI wall clock stepping back broke both.
agy_t0=$(( $(date +%s) * 1000 ))
export WEZDECK_ATTENTION_NOW_MS=$agy_t0
printf '%s' '{"conversationId":"agy-session-1","hookEventName":"PreInvocation","lastUserInput":"<USER_REQUEST>\nfix agy prompt\nsecond line\n</USER_REQUEST>","workspacePaths":["/tmp"]}' \
  | "$agy_adapter" running >/dev/null 2>&1 || true
assert_eq "Agy PreInvocation becomes running" "running" "$(field_for "$sandbox" "agy-session-1" "status")"
assert_eq "Agy provider field" "agy" "$(field_for "$sandbox" "agy-session-1" "agent_name")"
assert_eq "Agy lastUserInput becomes last_user_prompt" "fix agy prompt" "$(field_for "$sandbox" "agy-session-1" "last_user_prompt")"
rev_after_start="$(jq -r '.rev // 0' "$(state_file_in "$sandbox")")"
export WEZDECK_ATTENTION_NOW_MS=$((agy_t0 + 10))
printf '%s' '{"conversationId":"agy-session-1","hookEventName":"PreInvocation","lastUserInput":"<USER_REQUEST>\nfix agy prompt\nsecond line\n</USER_REQUEST>"}' \
  | "$agy_adapter" running >/dev/null 2>&1 || true
assert_eq "Agy repeat PreInvocation hits fast-path (no state rewrite)" "$rev_after_start" "$(jq -r '.rev // 0' "$(state_file_in "$sandbox")")"
# The Web console interrupted this turn: the same prompt sent again is a new
# turn, so the fast path must let it through to start one (else 已中断 sticks).
agy_turn="$(field_for "$sandbox" "agy-session-1" "turn_started")"
export WEZDECK_ATTENTION_NOW_MS=$((agy_t0 + 50))
printf '%s' '{"conversationId":"agy-session-1","hookEventName":"PreInvocation","lastUserInput":"<USER_REQUEST>\nfix agy prompt\nsecond line\n</USER_REQUEST>"}' \
  | MOCK_INTERRUPTED_TURN="agy-session-1/$agy_turn" "$agy_adapter" running >/dev/null 2>&1 || true
agy_new_turn="$(field_for "$sandbox" "agy-session-1" "turn_started")"
assert_eq "Agy PreInvocation after an interrupt bypasses fast-path and starts a new turn" "new" \
  "$([[ "$agy_new_turn" -gt "$agy_turn" ]] && echo new)"
rev_after_start="$(jq -r '.rev // 0' "$(state_file_in "$sandbox")")"
export WEZDECK_ATTENTION_NOW_MS=$((agy_t0 + 60))
printf '%s' '{"conversationId":"agy-session-1","hookEventName":"PostToolUse","toolCall":{"name":"run_command"}}' \
  | "$agy_adapter" resolved >/dev/null 2>&1 || true
assert_eq "Agy PostToolUse resolved while running hits fast-path" "$rev_after_start" "$(jq -r '.rev // 0' "$(state_file_in "$sandbox")")"
# Stale ts (> refresh_ms) must NOT short-circuit PostToolUse fast-path.
stale_ts=$(( WEZDECK_ATTENTION_NOW_MS - 120000 ))
jq --argjson ts "$stale_ts" '.entries["agy-session-1"].ts = $ts' "$(state_file_in "$sandbox")" \
  >"$(state_file_in "$sandbox").tmp" && mv "$(state_file_in "$sandbox").tmp" "$(state_file_in "$sandbox")"
: >"$WEZTERM_RUNTIME_LOG_FILE"
printf '%s' '{"conversationId":"agy-session-1","hookEventName":"PostToolUse","toolCall":{"name":"run_command"}}' \
  | WEZDECK_AGY_RUNNING_REFRESH_MS=60000 "$agy_adapter" resolved >/dev/null 2>&1 || true
if grep -q 'hook resolved no-op' "$WEZTERM_RUNTIME_LOG_FILE" 2>/dev/null; then
  pass=$((pass+1)); echo "  ✓ Agy PostToolUse with stale ts bypasses fast-path"
else
  fail=$((fail+1)); echo "  ✗ Agy PostToolUse with stale ts unexpectedly stayed on fast-path" >&2
fi
unset WEZDECK_ATTENTION_NOW_MS
# Screen-based Agy permission prompt detector (1.5.18 4-option prompt, trust/prose negatives).
if bash -c '
  . "$1"
  agy_screen_has_permission_prompt "Run this command?
> 1. Yes, run command
  2. Yes, and always allow in this conversation
  3. Yes, and always allow (Persist to settings.json)
  4. No, cancel"
' -- "$repo_root/scripts/runtime/agent-attention/lib/agy-permission-probe.sh"; then
  pass=$((pass+1)); echo "  ✓ Agy permission probe matches 1.5.18 4-option Run this command? menu"
else
  fail=$((fail+1)); echo "  ✗ Agy permission probe missed 1.5.18 Run this command? menu" >&2
fi
if bash -c '
  . "$1"
  ! agy_screen_has_permission_prompt "Do you trust the contents of this project?
> Yes, I trust this folder" \
  && ! agy_screen_has_permission_prompt "确认项（Yes, run command）+ 拒绝项（No, cancel / Run this command?）
>
? for shortcuts"
' -- "$repo_root/scripts/runtime/agent-attention/lib/agy-permission-probe.sh"; then
  pass=$((pass+1)); echo "  ✓ Agy permission probe rejects trust prompt and quoted prose"
else
  fail=$((fail+1)); echo "  ✗ Agy permission probe false-positived on trust or prose" >&2
fi
printf '%s' '{"conversationId":"agy-session-1","hookEventName":"PreInvocation","lastUserInput":"<USER_REQUEST>\nfollow-up prompt\n</USER_REQUEST>"}' \
  | "$agy_adapter" running >/dev/null 2>&1 || true
assert_eq "Agy PreInvocation with new prompt updates last_user_prompt" "follow-up prompt" "$(field_for "$sandbox" "agy-session-1" "last_user_prompt")"
ask_decision="$(printf '%s' '{"conversationId":"agy-session-1","hookEventName":"PreToolUse","toolCall":{"name":"ask_question","args":{"questions":[{"question":"Ship now?"}]}}}' | "$agy_adapter" ask-waiting)"
assert_eq "Agy ask-waiting becomes waiting" "waiting" "$(field_for "$sandbox" "agy-session-1" "status")"
assert_eq "Agy ask-waiting sets elicitation_dialog" "elicitation_dialog" "$(field_for "$sandbox" "agy-session-1" "waiting_kind")"
assert_eq "Agy ask-waiting returns allow decision" '{"decision":"allow"}' "$ask_decision"
printf '%s' '{"conversationId":"agy-session-1","hookEventName":"PostToolUse","lastUserInput":"follow-up prompt"}' \
  | "$agy_adapter" ask-resolved >/dev/null 2>&1 || true
assert_eq "Agy ask-resolved returns to running" "running" "$(field_for "$sandbox" "agy-session-1" "status")"
bg_decision="$(printf '%s' '{"conversationId":"agy-session-1","hookEventName":"Stop","terminationReason":"NO_TOOL_CALL","error":"","fullyIdle":false}' | "$agy_adapter" done)"
assert_eq "Agy Stop with fullyIdle=false stays running" "running" "$(field_for "$sandbox" "agy-session-1" "status")"
assert_eq "Agy Stop with fullyIdle=false still returns stop decision" '{"decision":"stop"}' "$bg_decision"
if grep -q 'agy stop deferred; not fullyIdle' "$WEZTERM_RUNTIME_LOG_FILE" 2>/dev/null; then
  pass=$((pass+1)); echo "  ✓ Agy deferred Stop logs observable breadcrumb"
else
  fail=$((fail+1)); echo "  ✗ Agy deferred Stop missing runtime.log breadcrumb" >&2
fi
bg_omitted_decision="$(printf '%s' '{"conversationId":"agy-session-1","hookEventName":"Stop","terminationReason":"NO_TOOL_CALL","error":""}' | "$agy_adapter" done)"
assert_eq "Agy Stop with omitted fullyIdle + NO_TOOL_CALL stays running" "running" "$(field_for "$sandbox" "agy-session-1" "status")"
assert_eq "Agy Stop omitted fullyIdle still returns stop decision" '{"decision":"stop"}' "$bg_omitted_decision"
# A Stop with a task still up names it (2026-12-28: the web said a bare 运行中).
agy_logs="$HOME/.gemini/antigravity-cli/brain/agy-session-1/.system_generated/logs"
mkdir -p "$agy_logs"
jq -cn --arg ts "$(date -u +%Y-%m-%dT%H:%M:%SZ)" '
  {type:"GENERIC",status:"RUNNING",created_at:$ts,content:"Tool is running as a background task with task id: agy-session-1/task-7\nTask Description: pnpm check\nTask logs"},
  {type:"GENERIC",status:"RUNNING",created_at:$ts,content:"Tool is running as a background task with task id: agy-session-1/task-9\nTask Description: pnpm dev\nTask logs"},
  {type:"SYSTEM_MESSAGE",status:"DONE",content:"[Message] timestamp=t sender=agy-session-1/task-7 priority=P content=Task id \"agy-session-1/task-7\" finished with result:"}
' >"$agy_logs/transcript_full.jsonl"
agy_stop='{"conversationId":"agy-session-1","hookEventName":"Stop","terminationReason":"NO_TOOL_CALL","error":"","fullyIdle":false}'
printf '%s' "$agy_stop" | "$agy_adapter" done >/dev/null
assert_eq "Agy Stop with a live task is background-running" "background" "$(field_for "$sandbox" "agy-session-1" "running_kind")"
assert_eq "Agy background entry lists only the live task" "task-9:pnpm dev" \
  "$(jq -r '.entries["agy-session-1"].bg.tasks | map(.id + ":" + .summary) | join(",")' "$(state_file_in "$sandbox")")"
assert_eq "Agy background reason names the task" "bg·shell: pnpm dev" "$(field_for "$sandbox" "agy-session-1" "reason")"
printf '%s' '{"conversationId":"other-agy","hookEventName":"PreInvocation","lastUserInput":"x"}' \
  | TMUX_PANE="%77" MOCK_TMUX_PANE="%77" "$agy_adapter" running >/dev/null 2>&1 || true
assert_eq "Another session's hook leaves the agy background entry alone" "background" "$(field_for "$sandbox" "agy-session-1" "running_kind")"
printf '%s' '{"conversationId":"agy-session-1","hookEventName":"PreInvocation"}' | "$agy_adapter" running >/dev/null 2>&1 || true
assert_eq "Agy PreInvocation returns to a plain turn" "running:" \
  "$(field_for "$sandbox" "agy-session-1" "status"):$(jq -r '.entries["agy-session-1"].running_kind // ""' "$(state_file_in "$sandbox")")"
printf '%s' "$agy_stop" | "$agy_adapter" done >/dev/null
printf '%s' "${agy_stop/false/true}" | "$agy_adapter" done >/dev/null
assert_eq "Agy fully idle Stop is done despite the entry's old tasks" "done" "$(field_for "$sandbox" "agy-session-1" "status")"
printf '%s' '{"conversationId":"agy-session-1","hookEventName":"PreInvocation"}' | "$agy_adapter" running >/dev/null 2>&1 || true
cancel_decision="$(printf '%s' '{"conversationId":"agy-session-1","hookEventName":"Stop","terminationReason":"USER_CANCELED","error":"","fullyIdle":false}' | "$agy_adapter" done)"
assert_eq "Agy Stop USER_CANCELED becomes done even when fullyIdle=false" "done" "$(field_for "$sandbox" "agy-session-1" "status")"
assert_eq "Agy Stop USER_CANCELED sets canceled reason" "canceled" "$(field_for "$sandbox" "agy-session-1" "reason")"
assert_eq "Agy Stop USER_CANCELED returns stop decision" '{"decision":"stop"}' "$cancel_decision"
err_decision="$(printf '%s' '{"conversationId":"agy-session-1","hookEventName":"Stop","terminationReason":"ERROR","error":"rate limited\nretry later","fullyIdle":false}' | "$agy_adapter" done)"
assert_eq "Agy Stop ERROR becomes done" "done" "$(field_for "$sandbox" "agy-session-1" "status")"
assert_eq "Agy Stop ERROR uses first line of error as reason" "rate limited" "$(field_for "$sandbox" "agy-session-1" "reason")"
assert_eq "Agy Stop ERROR returns stop decision" '{"decision":"stop"}' "$err_decision"
printf '%s' '{"conversationId":"agy-session-1","hookEventName":"PreInvocation","lastUserInput":"follow-up prompt"}' \
  | "$agy_adapter" running >/dev/null 2>&1 || true
assert_eq "Agy PreInvocation after done flips back to running" "running" "$(field_for "$sandbox" "agy-session-1" "status")"
decision="$(printf '%s' '{"conversationId":"agy-session-1","hookEventName":"Stop","terminationReason":"NO_TOOL_CALL","error":"","fullyIdle":true}' | "$agy_adapter" done)"
assert_eq "Agy Stop with fullyIdle=true becomes done" "done" "$(field_for "$sandbox" "agy-session-1" "status")"
assert_eq "Agy Stop with empty error uses task done (not literal null)" "task done" "$(field_for "$sandbox" "agy-session-1" "reason")"
assert_eq "Agy Stop returns decision" '{"decision":"stop"}' "$decision"
last_jrn_prov="$(tail -n 1 "$WEZTERM_ATTENTION_JOURNAL_FILE" | jq -r '.provider // ""')"
last_jrn_raw="$(tail -n 1 "$WEZTERM_ATTENTION_JOURNAL_FILE" | jq -r '.raw_event // ""')"
assert_eq "Transition journal records provider=agy" "agy" "$last_jrn_prov"
assert_eq "Transition journal records raw_event=Stop" "Stop" "$last_jrn_raw"
# Subagents fire hooks from the parent's pane under their own
# conversationId; none may touch the pane's state (each SessionStart once
# archived the parent as if /clear ran, and the Web jumped to the subagent).
parent_rev="$(jq -r '.rev // 0' "$(state_file_in "$sandbox")")"
: >"$WEZTERM_RUNTIME_LOG_FILE"
printf '%s' '{"conversationId":"agy-sub-1","parentConversationId":"agy-session-1","rootConversationId":"agy-session-1","hookEventName":"SessionStart"}' \
  | "$agy_adapter" pane-evict >/dev/null 2>&1 || true
printf '%s' '{"conversationId":"agy-sub-1","parentConversationId":"agy-session-1","hookEventName":"PreInvocation","lastUserInput":"draw it"}' \
  | "$agy_adapter" running >/dev/null 2>&1 || true
sub_stop="$(printf '%s' '{"conversationId":"agy-sub-1","parentConversationId":"agy-session-1","hookEventName":"Stop","terminationReason":"NO_TOOL_CALL","fullyIdle":true}' | "$agy_adapter" done)"
assert_eq "Agy subagent hooks leave attention state untouched" "$parent_rev" "$(jq -r '.rev // 0' "$(state_file_in "$sandbox")")"
assert_eq "Agy subagent gets no entry" "" "$(field_for "$sandbox" "agy-sub-1" "status")"
assert_eq "Agy parent entry survives subagent SessionStart" "done" "$(field_for "$sandbox" "agy-session-1" "status")"
# Real agy payloads carry only rootConversationId (no parentConversationId).
printf '%s' '{"conversationId":"agy-sub-2","rootConversationId":"agy-session-1","hookEventName":"SessionStart"}' \
  | "$agy_adapter" pane-evict >/dev/null
printf '%s' '{"conversationId":"agy-sub-2","rootConversationId":"agy-session-1","hookEventName":"PreInvocation","lastUserInput":"draw it"}' \
  | "$agy_adapter" running >/dev/null
assert_eq "Agy root-only subagent hooks leave attention state untouched" "$parent_rev" "$(jq -r '.rev // 0' "$(state_file_in "$sandbox")")"
assert_eq "Agy root-only subagent gets no entry" "" "$(field_for "$sandbox" "agy-sub-2" "status")"
assert_eq "Agy subagent Stop still returns stop decision" '{"decision":"stop"}' "$sub_stop"
if grep -q 'agy subagent hook skipped' "$WEZTERM_RUNTIME_LOG_FILE" 2>/dev/null; then
  pass=$((pass+1)); echo "  ✓ Agy subagent SessionStart logs skip breadcrumb"
else
  fail=$((fail+1)); echo "  ✗ Agy subagent SessionStart missing skip breadcrumb" >&2
fi
# The main conversation's own payload has rootConversationId == conversationId.
printf '%s' '{"conversationId":"agy-session-1","rootConversationId":"agy-session-1","hookEventName":"PreInvocation","lastUserInput":"main again"}' \
  | "$agy_adapter" running >/dev/null 2>&1 || true
assert_eq "Agy main hook with root == self still emits" "running" "$(field_for "$sandbox" "agy-session-1" "status")"
AGENT_HOOKS_HOME="$sandbox/home" bash "$repo_root/scripts/dev/agent-hooks.sh" install --provider agy >/dev/null
if AGENT_HOOKS_HOME="$sandbox/home" bash "$repo_root/scripts/dev/agent-hooks.sh" check --provider agy --quiet; then
  pass=$((pass+1)); echo "  ✓ Agy agent-hooks install and check healthy"
else
  fail=$((fail+1)); echo "FAIL Agy agent-hooks check" >&2
fi
unset WEZDECK_AGY_MANAGED WEZTERM_ATTENTION_JOURNAL_FILE
rm -rf "$sandbox"

# Dedicated adapters/grok.sh (native ~/.grok/hooks install).
sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
printf '%s' '{"sessionId":"grok-native-1","hookEventName":"UserPromptSubmit","prompt":"via grok adapter\nmore"}' \
  | "$grok_adapter" running >/dev/null 2>&1 || true
assert_eq "Grok adapter sessionId keys the entry" "running" "$(field_for "$sandbox" "grok-native-1" "status")"
assert_eq "Grok adapter provider field" "grok" "$(field_for "$sandbox" "grok-native-1" "agent_name")"
printf '%s' '{"sessionId":"grok-native-1","hookEventName":"Notification","notificationType":"permission_prompt","message":"Allow Bash?"}' \
  | "$grok_adapter" waiting >/dev/null 2>&1 || true
assert_eq "Grok adapter permission_prompt waits" "waiting" "$(field_for "$sandbox" "grok-native-1" "status")"
printf '%s' '{"sessionId":"grok-native-1","hookEventName":"Stop","stopReason":"end_turn"}' \
  | "$grok_adapter" done >/dev/null 2>&1 || true
assert_eq "Grok adapter Stop becomes done" "done" "$(field_for "$sandbox" "grok-native-1" "status")"
printf '%s' '{"sessionId":"grok-native-1","hookEventName":"Notification","notificationType":"turn_complete","message":"Turn complete"}' \
  | "$grok_adapter" waiting >/dev/null 2>&1 || true
assert_eq "Grok adapter turn_complete does not overwrite done" "done" "$(field_for "$sandbox" "grok-native-1" "status")"
rm -rf "$sandbox"

# agent-hooks install/check for grok → ~/.grok/hooks/wezdeck-attention.json
sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
AGENT_HOOKS_HOME="$sandbox/home" bash "$repo_root/scripts/dev/agent-hooks.sh" install --provider grok >/dev/null
hooks_file="$sandbox/home/.grok/hooks/wezdeck-attention.json"
[[ -f "$hooks_file" ]] || { echo "FAIL missing $hooks_file" >&2; fail=$((fail+1)); }
if jq -e --arg cmd "$grok_adapter running" '
    [.hooks.UserPromptSubmit[]?.hooks[]? | select(.type=="command") | .command]
    | any(. == $cmd)
  ' "$hooks_file" >/dev/null; then
  pass=$((pass+1)); echo "  ✓ Grok hooks install UserPromptSubmit"
else
  fail=$((fail+1)); echo "FAIL Grok hooks install missing UserPromptSubmit" >&2
fi
if jq -e --arg cmd "$grok_adapter pane-evict" '
    [.hooks.SessionStart[]? | select(.matcher=="new") | .hooks[]?
      | select(.type=="command") | .command]
    | any(. == $cmd)
  ' "$hooks_file" >/dev/null; then
  pass=$((pass+1)); echo "  ✓ Grok SessionStart matcher=new pane-evict"
else
  fail=$((fail+1)); echo "FAIL Grok SessionStart matcher=new missing" >&2
fi
if jq -e --arg cmd "$grok_adapter pane-evict" '
    [.hooks.SessionStart[]? | select(.matcher=="load") | .hooks[]?
      | select(.type=="command") | .command]
    | any(. == $cmd)
  ' "$hooks_file" >/dev/null; then
  pass=$((pass+1)); echo "  ✓ Grok SessionStart matcher=load pane-evict"
else
  fail=$((fail+1)); echo "FAIL Grok SessionStart matcher=load missing" >&2
fi
if AGENT_HOOKS_HOME="$sandbox/home" bash "$repo_root/scripts/dev/agent-hooks.sh" check --provider grok --quiet; then
  pass=$((pass+1)); echo "  ✓ Grok agent-hooks check healthy"
else
  fail=$((fail+1)); echo "FAIL Grok agent-hooks check" >&2
  AGENT_HOOKS_HOME="$sandbox/home" bash "$repo_root/scripts/dev/agent-hooks.sh" check --provider grok || true
fi
rm -rf "$sandbox"

sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
printf '%s' '{"sessionId":"grok-session-2","hookEventName":"Notification","notificationType":"turn_complete","message":"Turn complete"}' \
  | "$claude_adapter" waiting >/dev/null 2>&1 || true
assert_eq "Grok notificationType=turn_complete creates no entry" "" "$(field_for "$sandbox" "grok-session-2" "status")"
rm -rf "$sandbox"

sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
printf '%s' '{"sessionId":"grok-session-3","hookEventName":"Notification","notificationType":"approval_required","message":"Needs approval"}' \
  | "$claude_adapter" waiting >/dev/null 2>&1 || true
assert_eq "Grok approval_required becomes waiting" "waiting" "$(field_for "$sandbox" "grok-session-3" "status")"
rm -rf "$sandbox"

sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
printf '%s' '{"sessionId":"grok-session-4","hookEventName":"Notification","notificationType":"elicitation_dialog","message":"Waiting on answers"}' \
  | "$claude_adapter" waiting >/dev/null 2>&1 || true
assert_eq "Grok elicitation_dialog becomes waiting" "waiting" "$(field_for "$sandbox" "grok-session-4" "status")"
assert_eq "Grok elicitation stores waiting_kind" "elicitation_dialog" "$(field_for "$sandbox" "grok-session-4" "waiting_kind")"
printf '%s' '{"sessionId":"grok-session-4","hookEventName":"PostToolUse"}' \
  | "$claude_adapter" resolved >/dev/null 2>&1 || true
assert_eq "Grok PostToolUse does not clear elicitation waiting" "waiting" "$(field_for "$sandbox" "grok-session-4" "status")"
rm -rf "$sandbox"

# Claude: a background subagent's tool hooks carry the parent session_id plus
# agent_id. While the main thread waits on AskUserQuestion (permission_prompt),
# they must not flip it to running — the Web console drops the question card.
sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
printf '%s' '{"session_id":"claude-sub-1","hook_event_name":"Notification","notification_type":"permission_prompt","message":"Claude needs your permission to use AskUserQuestion"}' \
  | "$claude_adapter" waiting >/dev/null 2>&1 || true
assert_eq "Claude AskUserQuestion becomes waiting" "waiting" "$(field_for "$sandbox" "claude-sub-1" "status")"
printf '%s' '{"session_id":"claude-sub-1","hook_event_name":"PreToolUse","tool_name":"Bash","agent_id":"a67f948ba79e90305","agent_type":"general-purpose"}' \
  | "$claude_adapter" resolved >/dev/null 2>&1 || true
assert_eq "Claude subagent PreToolUse keeps main-thread waiting" "waiting" "$(field_for "$sandbox" "claude-sub-1" "status")"
printf '%s' '{"session_id":"claude-sub-1","hook_event_name":"PostToolUse","tool_name":"Bash","agent_id":"a67f948ba79e90305","agent_type":"general-purpose"}' \
  | "$claude_adapter" resolved >/dev/null 2>&1 || true
assert_eq "Claude subagent PostToolUse keeps main-thread waiting" "waiting" "$(field_for "$sandbox" "claude-sub-1" "status")"
printf '%s' '{"session_id":"claude-sub-1","hook_event_name":"PostToolUse","tool_name":"AskUserQuestion"}' \
  | "$claude_adapter" resolved >/dev/null 2>&1 || true
assert_eq "Claude main-thread PostToolUse still resolves waiting" "running" "$(field_for "$sandbox" "claude-sub-1" "status")"
rm -rf "$sandbox"

# Grok always-approve: permission_prompt Notifications are auto-cleared noise
# (~300–900 ms flash on ▲). Config permission_mode=always-approve (or env
# override) must ignore that type; elicitation / approval_required stay.
sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
mkdir -p "$sandbox/home/.grok"
printf '%s\n' 'permission_mode = "always-approve"' > "$sandbox/home/.grok/config.toml"
printf '%s' '{"sessionId":"grok-aa-1","hookEventName":"UserPromptSubmit","prompt":"go"}' \
  | "$claude_adapter" running >/dev/null 2>&1 || true
printf '%s' '{"sessionId":"grok-aa-1","hookEventName":"Notification","notificationType":"permission_prompt","message":"Needs permission"}' \
  | "$claude_adapter" waiting >/dev/null 2>&1 || true
assert_eq "Grok always-approve ignores permission_prompt waiting" "running" "$(field_for "$sandbox" "grok-aa-1" "status")"
if grep -q 'gate="grok_always_approve_permission"' "$WEZTERM_RUNTIME_LOG_FILE" 2>/dev/null; then
  pass=$((pass + 1))
  echo "  ✓ Grok always-approve ignore logs gate="
else
  fail=$((fail + 1))
  echo "FAIL missing gate=\"grok_always_approve_permission\" in runtime.log" >&2
fi
printf '%s' '{"sessionId":"grok-aa-1","hookEventName":"Notification","notificationType":"elicitation_dialog","message":"Waiting on answers"}' \
  | "$claude_adapter" waiting >/dev/null 2>&1 || true
assert_eq "Grok always-approve still waits on elicitation_dialog" "waiting" "$(field_for "$sandbox" "grok-aa-1" "status")"
assert_eq "Grok always-approve elicitation waiting_kind" "elicitation_dialog" "$(field_for "$sandbox" "grok-aa-1" "waiting_kind")"
rm -rf "$sandbox"

sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
mkdir -p "$sandbox/home/.grok"
printf '%s\n' 'permission_mode = "always-approve"' > "$sandbox/home/.grok/config.toml"
export WEZTERM_ATTENTION_GROK_ALWAYS_APPROVE=0
printf '%s' '{"sessionId":"grok-aa-off","hookEventName":"Notification","notificationType":"permission_prompt","message":"Needs permission"}' \
  | "$claude_adapter" waiting >/dev/null 2>&1 || true
assert_eq "Env off forces permission_prompt waiting despite config" "waiting" "$(field_for "$sandbox" "grok-aa-off" "status")"
unset WEZTERM_ATTENTION_GROK_ALWAYS_APPROVE
rm -rf "$sandbox"

sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
# No ~/.grok/config.toml → permission_prompt still raises (manual approve).
printf '%s' '{"sessionId":"grok-manual-1","hookEventName":"Notification","notificationType":"permission_prompt","message":"Needs permission"}' \
  | "$claude_adapter" waiting >/dev/null 2>&1 || true
assert_eq "Grok without always-approve keeps permission_prompt waiting" "waiting" "$(field_for "$sandbox" "grok-manual-1" "status")"
rm -rf "$sandbox"

sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
# Legacy unparsed path: empty raw_event + reason "Turn complete" (pre-camelCase).
printf '%s' '{"message":"Turn complete"}' \
  | "$claude_adapter" waiting >/dev/null 2>&1 || true
assert_eq "Bare Turn complete reason does not create waiting" "" "$(field_for "$sandbox" "pane:42" "status")"
rm -rf "$sandbox"

sandbox="$(mktemp -d)"
setup_sandbox "$sandbox" "$socket" "$session" "%5"
printf '%s' '{"message":"no stable id"}' \
  | "$codex_adapter" done >/dev/null 2>&1 || true
assert_eq "Codex adapter falls back to pane key" "done" "$(field_for "$sandbox" "pane:42" "status")"
rm -rf "$sandbox"

export HOME="$ORIGINAL_HOME"

echo
if (( fail > 0 )); then
  echo "$pass passed, $fail failed"
  exit 1
fi
echo "$pass passed, $fail failed"
