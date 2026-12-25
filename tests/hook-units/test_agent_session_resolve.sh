#!/usr/bin/env bash
# Unit tests for scripts/runtime/agent-session-resolve.sh
set -euo pipefail
# Agent panes inherit the live attention path; a direct run must not write
# fixtures there (a leaked sid-new hid a real session on 2026-12-01).
unset WEZDECK_ATTENTION_STATE_PATH

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
TEST_ROOT="$(mktemp -d /tmp/wezterm-agent-session-resolve.XXXXXX)"
trap 'rm -rf "$TEST_ROOT"' EXIT

# shellcheck disable=SC1091
source "$REPO_ROOT/scripts/runtime/agent-session-resolve.sh"

pass() { printf 'PASS %s\n' "$1"; }
fail() { printf 'FAIL %s\n' "$1" >&2; exit 1; }

# --- usable id ---
agent_session_id_usable "01a0ebb6-3ce7-7482-af90-05fe7e63dc28" || fail "uuid should be usable"
agent_session_id_usable "pane:12" && fail "pane: fallback must be rejected"
agent_session_id_usable "" && fail "empty must be rejected"
pass "agent_session_id_usable filters pane: and empty"

# --- Claude project encoding + transcript existence ---
# Non-existent path still encodes the literal string (/ and . → -).
encoded="$(agent_session_claude_project_dir_name /tmp/demo/.worktrees/x)"
[[ "$encoded" == "-tmp-demo--worktrees-x" ]] \
  || fail "unexpected Claude project encoding: $encoded"
pass "agent_session_claude_project_dir_name encodes / and ."

FAKE_HOME="$TEST_ROOT/fake-home"
FAKE_PROJ="$FAKE_HOME/.claude/projects/-tmp-demo--worktrees-x"
mkdir -p "$FAKE_PROJ"
OLD_HOME="${HOME:-}"
export HOME="$FAKE_HOME"
SID_OK="aaaaaaaa-bbbb-cccc-dddd-eeeeeeeeeeee"
SID_GONE="ffffffff-ffff-ffff-ffff-ffffffffffff"
printf '{"type":"x"}\n' > "$FAKE_PROJ/${SID_OK}.jsonl"
printf 'waka\n' > "$FAKE_PROJ/${SID_GONE}.jsonl.wakatime"
agent_session_claude_transcript_exists "$SID_OK" /tmp/demo/.worktrees/x \
  || fail "jsonl should count as present"
agent_session_claude_transcript_exists "$SID_GONE" /tmp/demo/.worktrees/x \
  && fail "wakatime-only must not count"
agent_session_claude_transcript_exists "$SID_OK" /tmp/missing-cwd \
  && fail "missing project dir must not count"
pass "agent_session_claude_transcript_exists requires non-empty jsonl"
export HOME="$OLD_HOME"

# --- attention lookup ---
ATT_DIR="$TEST_ROOT/state/agent-attention"
mkdir -p "$ATT_DIR"
ATT_PATH="$ATT_DIR/attention.json"
cat > "$ATT_PATH" <<'JSON'
{
  "version": 1,
  "entries": {
    "live-sid-aaa": {
      "session_id": "live-sid-aaa",
      "tmux_socket": "/tmp/tmux-1000/default",
      "tmux_session": "wezterm_config_demo",
      "tmux_pane": "%2",
      "tmux_window_name": "dev-infra",
      "status": "waiting",
      "ts": 100
    },
    "pane:99": {
      "session_id": "pane:99",
      "tmux_socket": "/tmp/tmux-1000/default",
      "tmux_session": "wezterm_config_demo",
      "tmux_pane": "%9",
      "tmux_window_name": "dev-infra",
      "status": "running",
      "ts": 200
    },
    "live-sid-no-wname": {
      "session_id": "live-sid-no-wname",
      "tmux_socket": "/tmp/tmux-1000/default",
      "tmux_session": "wezterm_config_demo",
      "tmux_pane": "%3",
      "status": "running",
      "ts": 150
    }
  },
  "recent": [
    {
      "session_id": "recent-sid-bbb",
      "tmux_socket": "/tmp/tmux-1000/default",
      "tmux_session": "wezterm_config_demo",
      "tmux_pane": "%7",
      "tmux_window_name": "dev-investigation",
      "archived_ts": 300
    },
    {
      "session_id": "recent-sid-old",
      "tmux_socket": "/tmp/tmux-1000/default",
      "tmux_session": "wezterm_config_demo",
      "tmux_pane": "%7",
      "tmux_window_name": "dev-investigation",
      "archived_ts": 100
    }
  ]
}
JSON

export WEZDECK_ATTENTION_STATE_PATH="$ATT_PATH"

got="$(agent_session_resolve_from_attention \
  "/tmp/tmux-1000/default" "wezterm_config_demo" "%2")"
[[ "$got" == "live-sid-aaa" ]] || fail "live entry expected, got=$got"
pass "resolve live entry by pane"

got="$(agent_session_resolve_from_attention \
  "/tmp/tmux-1000/default" "wezterm_config_demo" "%7")"
[[ "$got" == "recent-sid-bbb" ]] || fail "newest recent expected, got=$got"
pass "resolve newest recent tombstone"

got="$(agent_session_resolve_from_attention \
  "/tmp/tmux-1000/default" "wezterm_config_demo" "%9")"
[[ -z "$got" ]] || fail "pane: fallback id must not resolve, got=$got"
pass "reject pane: attention keys"

got="$(agent_session_resolve_from_attention \
  "/tmp/tmux-1000/default" "wezterm_config_demo" "%404")"
[[ -z "$got" ]] || fail "missing pane must be empty, got=$got"
pass "missing pane returns empty"

# Recycled pane id: same %2 previously hosted dev-infra; new window is
# dev-investigation — must NOT steal infra's session.
got="$(agent_session_resolve_from_attention \
  "/tmp/tmux-1000/default" "wezterm_config_demo" "%2" "dev-investigation")"
[[ -z "$got" ]] || fail "window_name mismatch must reject, got=$got"
pass "reject attention hit when window_name mismatches"

got="$(agent_session_resolve_from_attention \
  "/tmp/tmux-1000/default" "wezterm_config_demo" "%2" "dev-infra")"
[[ "$got" == "live-sid-aaa" ]] || fail "matching window_name expected, got=$got"
pass "accept attention hit when window_name matches"

got="$(agent_session_resolve_from_attention \
  "/tmp/tmux-1000/default" "wezterm_config_demo" "%3" "dev-investigation")"
[[ -z "$got" ]] || fail "missing tmux_window_name must fail closed, got=$got"
pass "reject attention entry missing tmux_window_name under gate"

# --- env injection wins in resolve_current ---
WEZDECK_RESUME_SESSION_ID="env-sid-ccc"
got="$(agent_session_resolve_current)"
[[ "$got" == "env-sid-ccc" ]] || fail "env injection expected, got=$got"
unset WEZDECK_RESUME_SESSION_ID
pass "WEZDECK_RESUME_SESSION_ID wins in resolve_current"

# --- agent-resume typed argv ---
FAKE_BIN="$TEST_ROOT/bin"
mkdir -p "$FAKE_BIN" "$TEST_ROOT/home"
FAKE_AGENT="$FAKE_BIN/fake-agent"
ARGS_LOG="$TEST_ROOT/agent.args"
cat > "$FAKE_AGENT" <<EOF
#!/usr/bin/env bash
printf '%s\n' "\$*" > "$ARGS_LOG"
EOF
chmod +x "$FAKE_AGENT"
FALLBACK="$TEST_ROOT/fallback.sh"
printf '#!/usr/bin/env bash\nexit 0\n' > "$FALLBACK"
chmod +x "$FALLBACK"

env -i \
  HOME="$TEST_ROOT/home" \
  PATH="/usr/bin:/bin:$FAKE_BIN" \
  WEZDECK_RESUME_SESSION_ID="typed-sid-ddd" \
  bash "$REPO_ROOT/scripts/runtime/agent-resume.sh" \
    grok "$FALLBACK" "$FAKE_AGENT" base
grep -Fxq -- '--resume typed-sid-ddd' "$ARGS_LOG" \
  || fail "agent-resume must pass --resume <id>; got=$(cat "$ARGS_LOG")"
pass "agent-resume typed uses --resume <session_id>"

rm -f "$ARGS_LOG"
# No tmux / attention / injection → continue path (env -i strips TMUX_PANE)
env -i \
  HOME="$TEST_ROOT/home" \
  PATH="/usr/bin:/bin:$FAKE_BIN" \
  bash "$REPO_ROOT/scripts/runtime/agent-resume.sh" \
    grok "$FALLBACK" "$FAKE_AGENT" base || true
grep -Fxq -- '--continue' "$ARGS_LOG" \
  || fail "agent-resume without id must --continue; got=$(cat "$ARGS_LOG")"
pass "agent-resume without id uses --continue"

# Claude typed id with only a .wakatime sidecar must skip --resume and
# fall through to --continue (otherwise the pane-wrapper lands in a shell).
rm -f "$ARGS_LOG"
STALE_HOME="$TEST_ROOT/stale-home"
STALE_PROJ="$STALE_HOME/.claude/projects/-tmp-stale"
mkdir -p "$STALE_PROJ" "$TEST_ROOT/stale-cwd"
printf 'waka\n' > "$STALE_PROJ/stale-sid-fff.jsonl.wakatime"
# Encode of /tmp/stale-cwd → -tmp-stale-cwd; point project dir accordingly.
STALE_ENC="$(agent_session_claude_project_dir_name "$TEST_ROOT/stale-cwd")"
mkdir -p "$STALE_HOME/.claude/projects/$STALE_ENC"
printf 'waka\n' > "$STALE_HOME/.claude/projects/$STALE_ENC/stale-sid-fff.jsonl.wakatime"
env -i \
  HOME="$STALE_HOME" \
  PATH="/usr/bin:/bin:$FAKE_BIN" \
  PWD="$TEST_ROOT/stale-cwd" \
  WEZDECK_RESUME_SESSION_ID="stale-sid-fff" \
  bash -c 'cd "$PWD" && exec bash '"$REPO_ROOT/scripts/runtime/agent-resume.sh"' claude '"$FALLBACK"' '"$FAKE_AGENT"' base' \
  || true
grep -Fxq -- '--continue' "$ARGS_LOG" \
  || fail "claude missing transcript must --continue; got=$(cat "$ARGS_LOG" 2>/dev/null || echo missing)"
grep -Fq -- '--resume' "$ARGS_LOG" 2>/dev/null \
  && fail "claude missing transcript must not --resume; got=$(cat "$ARGS_LOG")"
pass "claude typed skip missing transcript falls through to --continue"

# A handed-off copy (session_fork.go) resumes like any chat and is told which
# worktree is its own.
rm -f "$ARGS_LOG"
FORK_CWD="$TEST_ROOT/fork-cwd"
mkdir -p "$FORK_CWD"
FORK_PROJ="$TEST_ROOT/home/.claude/projects/$(agent_session_claude_project_dir_name "$FORK_CWD")"
mkdir -p "$FORK_PROJ"
printf '{}\n' > "$FORK_PROJ/copy-sid-hhh.jsonl"
(cd "$FORK_CWD" && env -i HOME="$TEST_ROOT/home" PATH="/usr/bin:/bin:$FAKE_BIN" \
  WEZDECK_RESUME_SESSION_ID="copy-sid-hhh" WEZDECK_FORK_FROM_TREE="/old/tree" \
  bash "$REPO_ROOT/scripts/runtime/agent-resume.sh" claude "$FALLBACK" "$FAKE_AGENT" base)
grep -Eq -- "--append-system-prompt .*$FORK_CWD.*/old/tree.* --resume copy-sid-hhh" "$ARGS_LOG" \
  || fail "handed-off copy argv; got=$(cat "$ARGS_LOG" 2>/dev/null || echo missing)"
pass "agent-resume tells a handed-off copy its own worktree"

# --- durable pin ledger (kill-server survival) ---
export WEZDECK_AGENT_SESSION_PINS_PATH="$TEST_ROOT/agent-session-pins.json"
WT="$TEST_ROOT/worktree-a"
mkdir -p "$WT"
agent_session_pin_put "$WT" secondary "sec-sid-eee" grok
pin="$(agent_session_pin_get "$WT" secondary)"
[[ "$pin" == $'sec-sid-eee\tgrok' ]] || fail "pin get mismatch: $pin"
pass "durable pin put/get for secondary slot"

agent_session_pin_put "$WT" primary "pri-sid-fff" claude
pin="$(agent_session_pin_get "$WT" primary)"
[[ "$pin" == $'pri-sid-fff\tclaude' ]] || fail "primary pin mismatch: $pin"
# secondary still intact
pin="$(agent_session_pin_get "$WT" secondary)"
[[ "$pin" == $'sec-sid-eee\tgrok' ]] || fail "secondary pin clobbered: $pin"
pass "primary and secondary pins are independent"

agent_session_pin_clear "$WT" secondary
pin="$(agent_session_pin_get "$WT" secondary)"
[[ -z "$pin" ]] || fail "cleared secondary pin still present: $pin"
pass "durable pin clear"

declare -F agent_session_unpin_pane >/dev/null \
  || fail "agent_session_unpin_pane must be defined"
agent_session_pin_put "$WT" primary "unpin-me" claude
agent_session_pin_clear "$WT" primary
pin="$(agent_session_pin_get "$WT" primary)"
[[ -z "$pin" ]] || fail "primary pin still present after clear: $pin"
pass "agent_session_unpin_pane is exported (durable clear covered)"

# Grok session discovery (newest dir under urlencoded cwd, skip exclude).
GROK_HOME="$TEST_ROOT/grok-home"
mkdir -p "$GROK_HOME"
export HOME="$GROK_HOME"
ENC="$(python3 -c 'import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1], safe=""))' "$WT")"
GSESS="$HOME/.grok/sessions/$ENC"
OLD_SID="01aaaaaaaa-1111-2222-3333-444444444444"
NEW_SID="01bbbbbbbb-1111-2222-3333-555555555555"
SIBLING_SID="01cccccccc-1111-2222-3333-666666666666"
mkdir -p "$GSESS/$OLD_SID" "$GSESS/$NEW_SID" "$GSESS/$SIBLING_SID"
# OLD/SIBLING are stale; NEW is fresh (within max_age default 8s).
touch -t 202001010000 "$GSESS/$OLD_SID" "$GSESS/$SIBLING_SID"
touch "$GSESS/$NEW_SID"
got="$(agent_session_discover_latest_grok "$WT" "")"
[[ "$got" == "$NEW_SID" ]] \
  || fail "discover latest expected fresh $NEW_SID, got=$got"
got="$(agent_session_discover_latest_grok "$WT" "$NEW_SID")"
[[ -z "$got" ]] \
  || fail "excluding fresh id must not fall back to stale sibling, got=$got"
# Stale-only tree: max_age window rejects OLD/SIBLING.
rm -rf "$GSESS/$NEW_SID"
got="$(agent_session_discover_latest_grok "$WT" "")"
[[ -z "$got" ]] \
  || fail "stale-only tree must yield empty within max_age, got=$got"
pass "agent_session_discover_latest_grok picks recent and honors exclude/age"

cmd="$(agent_session_build_typed_resume_command "$REPO_ROOT" grok "sec-sid-eee")"
[[ "$cmd" == *"WEZDECK_RESUME_SESSION_ID=sec-sid-eee"* ]] \
  || fail "typed cmd missing env: $cmd"
[[ "$cmd" == *"agent-launcher.sh"* && "$cmd" == *" grok"* ]] \
  || fail "typed cmd missing launcher/agent: $cmd"
[[ "$cmd" == *"primary-pane-wrapper.sh"* ]] \
  || fail "typed cmd missing keep-alive wrapper: $cmd"
pass "build typed resume command for secondary"

printf 'ALL PASS\n'
