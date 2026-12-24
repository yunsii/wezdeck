#!/usr/bin/env bash
# Verify managed CLI lookup without sourcing an interactive shell.
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
TEST_ROOT="$(mktemp -d /tmp/wezterm-agent-launcher.XXXXXX)"
trap 'rm -rf "$TEST_ROOT"' EXIT

NVM_DIR="$TEST_ROOT/.nvm"
FAKE_BIN="$NVM_DIR/versions/node/v22.21.1/bin"
FAKE_CODEX="$FAKE_BIN/codex"
FAKE_CLAUDE="$FAKE_BIN/claude"
FAKE_AGY="$FAKE_BIN/agy"
LOG="$TEST_ROOT/codex.args"
CLAUDE_LOG="$TEST_ROOT/claude.args"
AGY_LOG="$TEST_ROOT/agy.args"
mkdir -p "$FAKE_BIN" "$NVM_DIR/alias" "$TEST_ROOT/home" "$TEST_ROOT/codex-home"
mkdir -p "$TEST_ROOT/shell-env"
printf '22\n' > "$NVM_DIR/alias/default"
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" > "${CODEX_TEST_LOG:?}"\n' > "$FAKE_CODEX"
chmod +x "$FAKE_CODEX"
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" > "${CLAUDE_TEST_LOG:?}"\n' > "$FAKE_CLAUDE"
chmod +x "$FAKE_CLAUDE"
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" > "${AGY_TEST_LOG:?}"\nprintf "managed=%%s\\n" "${WEZDECK_AGY_MANAGED:-}" >> "${AGY_TEST_LOG:?}"\n' > "$FAKE_AGY"
chmod +x "$FAKE_AGY"

# Permission is managed per agent in the Web console; the tracked shared.env
# template no longer carries a machine default.
if grep -Eq '^MANAGED_AGENT_PERMISSION_PROFILE=' "$REPO_ROOT/wezterm-x/local.example/shared.env"; then
  echo 'FAIL tracked shared.env still sets MANAGED_AGENT_PERMISSION_PROFILE' >&2
  exit 1
fi
printf 'PASS tracked shared.env carries no permission default\n'

env -i \
  HOME="$TEST_ROOT/home" \
  NVM_DIR="$NVM_DIR" \
  CODEX_HOME="$TEST_ROOT/codex-home" \
  CODEX_TEST_LOG="$LOG" \
  PATH=/usr/bin:/bin \
  WEZTERM_NO_LOADING_BANNER=1 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" codex

grep -Fxq -- '--no-daemon --profile auto resume --last' "$LOG"
test -f "$TEST_ROOT/codex-home/auto.config.toml"
test ! -L "$TEST_ROOT/codex-home/auto.config.toml"
grep -Eq '^approval_policy = "on-request"$' "$TEST_ROOT/codex-home/auto.config.toml"
printf 'PASS agent-launcher applies Auto overlay as a regular file by default\n'

# Host-owned Codex runtime keys must survive a subsequent apply.
printf '\nmodel = "gpt-test-keep"\n' >> "$TEST_ROOT/codex-home/auto.config.toml"

env -i \
  HOME="$TEST_ROOT/home" \
  NVM_DIR="$NVM_DIR" \
  CODEX_HOME="$TEST_ROOT/codex-home" \
  CODEX_TEST_LOG="$LOG" \
  PATH=/usr/bin:/bin \
  WEZTERM_NO_LOADING_BANNER=1 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" codex

grep -Fxq -- '--no-daemon --profile auto resume --last' "$LOG"
grep -Eq '^model = "gpt-test-keep"$' "$TEST_ROOT/codex-home/auto.config.toml"
grep -Eq '^approval_policy = "on-request"$' "$TEST_ROOT/codex-home/auto.config.toml"
printf 'PASS agent-launcher re-applies Auto overlay and preserves host Codex keys\n'

# Leftover symlink into the checkout must be converted on launch.
ln -sfn "$REPO_ROOT/agent-profiles/host-setup/auto.config.toml" \
  "$TEST_ROOT/codex-home/auto.config.toml"
env -i \
  HOME="$TEST_ROOT/home" \
  NVM_DIR="$NVM_DIR" \
  CODEX_HOME="$TEST_ROOT/codex-home" \
  CODEX_TEST_LOG="$LOG" \
  PATH=/usr/bin:/bin \
  WEZTERM_NO_LOADING_BANNER=1 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" codex
test -f "$TEST_ROOT/codex-home/auto.config.toml"
test ! -L "$TEST_ROOT/codex-home/auto.config.toml"
printf 'PASS agent-launcher converts Codex overlay symlink to a regular file\n'

# Permission precedence: inline (a restart keeping the pane's mode) >
# the resumed chat's record (sessions.json) > the agent's Web setting
# (agent-profiles/<id>.json) > auto. shared.env / shell-env no longer decide.
SETTINGS_DIR="$TEST_ROOT/home/.config/wezdeck/agent-profiles"
mkdir -p "$SETTINGS_DIR"
printf 'MANAGED_AGENT_PERMISSION_PROFILE=full-access\n' \
  > "$TEST_ROOT/shell-env/99-test.env"
run_claude_with_settings() {
  env -i HOME="$TEST_ROOT/home" NVM_DIR="$NVM_DIR" SHELL_ENV_DIR="$TEST_ROOT/shell-env" \
    CLAUDE_TEST_LOG="$CLAUDE_LOG" PATH=/usr/bin:/bin WEZTERM_NO_LOADING_BANNER=1 \
    WEZTERM_RUNTIME_LOG_FILE="$TEST_ROOT/permission.log" "$@" \
    bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" claude
}
run_claude_with_settings
grep -Fxq -- '--continue' "$CLAUDE_LOG"
grep -q 'permission_source="\?default' "$TEST_ROOT/permission.log"
printf 'PASS a shell-env permission is ignored; unset is auto\n'
printf '{"permission":"full-access"}\n' > "$SETTINGS_DIR/grok.json"
run_claude_with_settings
grep -Fxq -- '--continue' "$CLAUDE_LOG"
printf 'PASS a Grok full-access setting does not reach Claude\n'

printf '{"permission":"full-access"}\n' > "$SETTINGS_DIR/codex.json"
env -i \
  HOME="$TEST_ROOT/home" \
  NVM_DIR="$NVM_DIR" \
  CODEX_HOME="$TEST_ROOT/codex-home" \
  CODEX_TEST_LOG="$LOG" \
  PATH=/usr/bin:/bin \
  WEZTERM_NO_LOADING_BANNER=1 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" codex

grep -Fxq -- '--no-daemon --profile full-access resume --last' "$LOG"
test -f "$TEST_ROOT/codex-home/full-access.config.toml"
test ! -L "$TEST_ROOT/codex-home/full-access.config.toml"
grep -Eq '^approval_policy = "never"$' "$TEST_ROOT/codex-home/full-access.config.toml"
printf 'PASS agent setting full-access applies the Codex overlay\n'

printf '{"permission":"full-access"}\n' > "$SETTINGS_DIR/claude.json"
run_claude_with_settings
grep -Fxq -- '--permission-mode bypassPermissions --continue' "$CLAUDE_LOG"
grep -q 'permission_source="\?agent_setting' "$TEST_ROOT/permission.log"
printf 'PASS agent setting full-access maps to Claude permission mode\n'
printf '{"permission":"auto"}\n' > "$SETTINGS_DIR/claude.json"
run_claude_with_settings MANAGED_AGENT_PERMISSION_PROFILE=full-access
grep -Fxq -- '--permission-mode bypassPermissions --continue' "$CLAUDE_LOG"
printf 'PASS an inline permission (restart keep) overrides the agent setting\n'

# Resuming a known chat keeps the mode it started with, whatever the agent
# setting says now; `base` (recorded before auto became the default) = none.
mkdir -p "$TEST_ROOT/home/.local/state/wezdeck"
cat > "$TEST_ROOT/home/.local/state/wezdeck/sessions.json" <<'JSON'
{"version":2,"by_agent":{"rec-full":"S1","rec-base":"S1"},
 "sessions":{"S1":{"id":"S1","chats":[
   {"agent_id":"rec-full","permission":"full-access"},
   {"agent_id":"rec-base","permission":"base"}]}}}
JSON
run_claude_with_settings WEZDECK_RESUME_SESSION_ID=rec-full
grep -q 'permission_profile="\?full-access.*permission_source="\?session_record' "$TEST_ROOT/permission.log"
printf '{"permission":"full-access"}\n' > "$SETTINGS_DIR/claude.json"
run_claude_with_settings WEZDECK_RESUME_SESSION_ID=rec-base
tail -n 3 "$TEST_ROOT/permission.log" | grep -q 'permission_profile="\?base.*permission_source="\?session_record'
printf 'PASS a resumed chat keeps its recorded permission over the agent setting\n'
rm -f "$TEST_ROOT/home/.local/state/wezdeck/sessions.json" "$SETTINGS_DIR/grok.json"
printf '{"permission":"full-access"}\n' > "$SETTINGS_DIR/agy.json"

env -i \
  HOME="$TEST_ROOT/home" \
  NVM_DIR="$NVM_DIR" \
  CODEX_HOME="$TEST_ROOT/codex-home" \
  SHELL_ENV_DIR="$TEST_ROOT/shell-env" \
  CODEX_TEST_LOG="$LOG" \
  WEZDECK_RESUME_SESSION_ID="codex-sid-typed-001" \
  PATH=/usr/bin:/bin \
  WEZTERM_NO_LOADING_BANNER=1 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" codex

grep -Fxq -- '--no-daemon --profile full-access resume codex-sid-typed-001' "$LOG"
printf 'PASS agent-launcher typed resume uses codex resume <session_id>\n'

# Claude typed resume refuses when the transcript jsonl is missing; plant one
# under the sandbox HOME so --resume is reachable (same encode as
# agent_session_claude_project_dir_name: / and . → -).
claude_cwd="$(pwd -P)"
claude_proj="${claude_cwd//\//-}"
claude_proj="${claude_proj//./-}"
mkdir -p "$TEST_ROOT/home/.claude/projects/$claude_proj"
printf '{}\n' >"$TEST_ROOT/home/.claude/projects/$claude_proj/claude-sid-typed-002.jsonl"

env -i \
  HOME="$TEST_ROOT/home" \
  NVM_DIR="$NVM_DIR" \
  CODEX_HOME="$TEST_ROOT/codex-home" \
  SHELL_ENV_DIR="$TEST_ROOT/shell-env" \
  CLAUDE_TEST_LOG="$CLAUDE_LOG" \
  WEZDECK_RESUME_SESSION_ID="claude-sid-typed-002" \
  PATH=/usr/bin:/bin \
  WEZTERM_NO_LOADING_BANNER=1 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" claude

grep -Fxq -- '--permission-mode bypassPermissions --resume claude-sid-typed-002' "$CLAUDE_LOG"
printf 'PASS agent-launcher typed resume uses claude --resume <session_id>\n'

# FORCE_FRESH must skip typed id and cwd continue / resume --last.
: >"$LOG"
: >"$CLAUDE_LOG"
env -i \
  HOME="$TEST_ROOT/home" \
  NVM_DIR="$NVM_DIR" \
  CODEX_HOME="$TEST_ROOT/codex-home" \
  SHELL_ENV_DIR="$TEST_ROOT/shell-env" \
  CODEX_TEST_LOG="$LOG" \
  WEZDECK_RESUME_SESSION_ID="codex-sid-should-ignore" \
  WEZDECK_FORCE_FRESH_SESSION=1 \
  PATH=/usr/bin:/bin \
  WEZTERM_NO_LOADING_BANNER=1 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" codex

grep -Fxq -- '--no-daemon --profile full-access' "$LOG"
! grep -Eq 'resume' "$LOG"
printf 'PASS agent-launcher FORCE_FRESH skips Codex resume\n'

env -i \
  HOME="$TEST_ROOT/home" \
  NVM_DIR="$NVM_DIR" \
  CODEX_HOME="$TEST_ROOT/codex-home" \
  SHELL_ENV_DIR="$TEST_ROOT/shell-env" \
  CLAUDE_TEST_LOG="$CLAUDE_LOG" \
  WEZDECK_RESUME_SESSION_ID="claude-sid-should-ignore" \
  WEZDECK_FORCE_FRESH_SESSION=1 \
  PATH=/usr/bin:/bin \
  WEZTERM_NO_LOADING_BANNER=1 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" claude

grep -Fxq -- '--permission-mode bypassPermissions' "$CLAUDE_LOG"
! grep -Eq -- '--continue|--resume' "$CLAUDE_LOG"
printf 'PASS agent-launcher FORCE_FRESH skips Claude continue/resume\n'

mkdir -p "$TEST_ROOT/home/.config/wezdeck/agent-models"
rm -f "$SETTINGS_DIR/codex.json" "$SETTINGS_DIR/claude.json"
printf "MODEL='gpt-6.2-sol'\n" > "$TEST_ROOT/home/.config/wezdeck/agent-models/codex.env"
printf "MODEL='sonnet'\n" > "$TEST_ROOT/home/.config/wezdeck/agent-models/claude.env"
env -i HOME="$TEST_ROOT/home" NVM_DIR="$NVM_DIR" CODEX_HOME="$TEST_ROOT/codex-home" \
  CODEX_TEST_LOG="$LOG" PATH=/usr/bin:/bin WEZTERM_NO_LOADING_BANNER=1 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" codex
grep -Fxq -- '--no-daemon --profile auto --model gpt-6.2-sol resume --last' "$LOG"
env -i HOME="$TEST_ROOT/home" NVM_DIR="$NVM_DIR" CLAUDE_TEST_LOG="$CLAUDE_LOG" \
  PATH=/usr/bin:/bin WEZTERM_NO_LOADING_BANNER=1 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" claude
grep -Fxq -- '--model sonnet --continue' "$CLAUDE_LOG"
printf 'PASS managed model overrides reach Codex and Claude resume commands\n'

printf "MODEL='gemini-4-neon-medium'\n" > "$TEST_ROOT/home/.config/wezdeck/agent-models/agy.env"
env -i HOME="$TEST_ROOT/home" NVM_DIR="$NVM_DIR" SHELL_ENV_DIR="$TEST_ROOT/shell-env" \
  AGY_TEST_LOG="$AGY_LOG" WEZDECK_RESUME_SESSION_ID=agy-session-001 \
  PATH=/usr/bin:/bin WEZTERM_NO_LOADING_BANNER=1 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" agy
grep -Fxq -- '--dangerously-skip-permissions --model gemini-4-neon-medium --conversation agy-session-001' "$AGY_LOG"
grep -Fxq -- 'managed=1' "$AGY_LOG"
printf 'PASS managed Agy profile resumes with model and permission intent\n'

grep -q -- '--always-approve' "$REPO_ROOT/scripts/runtime/agent-launcher.sh"
printf 'PASS agent-launcher contains Grok full-access adapter\n'

# Managed launches pre-trust the launch worktree for Claude, Codex, and Agy
# without clobbering existing host settings, and remain idempotent.
TRUST_DIR="$TEST_ROOT/worktree-trust-dir"
mkdir -p "$TRUST_DIR" "$TEST_ROOT/trust-home/.gemini/antigravity-cli" "$TEST_ROOT/trust-codex"
printf '{"theme":"dark","projects":{"/existing":{"hasTrustDialogAccepted":true}}}\n' \
  > "$TEST_ROOT/trust-home/.claude.json"
printf '# keep comment\nmodel = "gpt-5.4"\n' \
  > "$TEST_ROOT/trust-codex/config.toml"
printf '{"model":"gemini-4-neon","trustedWorkspaces":["/existing"]}\n' \
  > "$TEST_ROOT/trust-home/.gemini/antigravity-cli/settings.json"

(
  cd "$TRUST_DIR"
  env -i HOME="$TEST_ROOT/trust-home" NVM_DIR="$NVM_DIR" CLAUDE_TEST_LOG="$CLAUDE_LOG" \
    PATH=/usr/bin:/bin WEZTERM_NO_LOADING_BANNER=1 \
    bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" claude
  env -i HOME="$TEST_ROOT/trust-home" NVM_DIR="$NVM_DIR" CODEX_HOME="$TEST_ROOT/trust-codex" \
    CODEX_TEST_LOG="$LOG" PATH=/usr/bin:/bin WEZTERM_NO_LOADING_BANNER=1 \
    bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" codex
  env -i HOME="$TEST_ROOT/trust-home" NVM_DIR="$NVM_DIR" AGY_TEST_LOG="$AGY_LOG" \
    PATH=/usr/bin:/bin WEZTERM_NO_LOADING_BANNER=1 \
    bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" agy
  # Re-run to verify idempotency (no duplicate entries).
  env -i HOME="$TEST_ROOT/trust-home" NVM_DIR="$NVM_DIR" AGY_TEST_LOG="$AGY_LOG" \
    PATH=/usr/bin:/bin WEZTERM_NO_LOADING_BANNER=1 \
    bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" agy
)

python3 - "$TEST_ROOT/trust-home" "$TEST_ROOT/trust-codex/config.toml" "$TRUST_DIR" <<'PY'
import json, os, sys, tomllib

home, codex_cfg, cwd = sys.argv[1], sys.argv[2], os.path.realpath(sys.argv[3])

with open(os.path.join(home, ".claude.json"), encoding="utf-8") as f:
    claude = json.load(f)
assert claude["theme"] == "dark"
assert claude["projects"]["/existing"]["hasTrustDialogAccepted"] is True
assert claude["projects"][cwd]["hasTrustDialogAccepted"] is True

with open(codex_cfg, encoding="utf-8") as f:
    raw_toml = f.read()
assert "# keep comment" in raw_toml
codex = tomllib.loads(raw_toml)
assert codex["model"] == "gpt-5.4"
assert codex["projects"][cwd]["trust_level"] == "trusted"

with open(os.path.join(home, ".gemini", "antigravity-cli", "settings.json"), encoding="utf-8") as f:
    agy = json.load(f)
assert agy["model"] == "gemini-4-neon"
assert "/existing" in agy["trustedWorkspaces"]
assert agy["trustedWorkspaces"].count(cwd) == 1
PY
printf 'PASS agent-launcher pre-trusts managed worktrees for Claude, Codex, and Agy\n'

if command -v zsh >/dev/null; then
  for tmux_context in '/tmp/test-tmux,1,0' ''; do
    env -i PATH="$FAKE_BIN:/usr/bin:/bin" WEZDECK_REPO="$REPO_ROOT" \
      CODEX_TEST_LOG="$LOG" TMUX="$tmux_context" zsh -fic '
        source "$WEZDECK_REPO/wezterm-x/local.example/shell-env.d/wezdeck-codex.env"
        codex resume session-id'
    if [[ -n "$tmux_context" ]]; then
      grep -Fxq -- '--no-daemon resume session-id' "$LOG"
    else
      grep -Fxq -- 'resume session-id' "$LOG"
    fi
  done
  env PATH="$FAKE_BIN:/usr/bin:/bin" CODEX_TEST_LOG="$LOG" \
    bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" codex --interactive \
      --remote ws://localhost:1234
  grep -Fxq -- '--remote ws://localhost:1234' "$LOG"
  printf 'PASS interactive Codex uses --no-daemon in tmux and preserves explicit remote\n'
fi

# OTel loopback injection: active when forced (or collector status+port live),
# skipped when WEZDECK_OTEL_ENABLED=0.
OTEL_ENV_LOG="$TEST_ROOT/otel.env"
cat > "$FAKE_CLAUDE" <<'EOF'
#!/usr/bin/env bash
printf 'args=%s\n' "$*" > "${OTEL_ENV_LOG:?}"
printf 'telemetry=%s\n' "${CLAUDE_CODE_ENABLE_TELEMETRY:-}" >> "${OTEL_ENV_LOG:?}"
printf 'endpoint=%s\n' "${OTEL_EXPORTER_OTLP_LOGS_ENDPOINT:-}" >> "${OTEL_ENV_LOG:?}"
printf 'protocol=%s\n' "${OTEL_EXPORTER_OTLP_LOGS_PROTOCOL:-}" >> "${OTEL_ENV_LOG:?}"
printf 'resource=%s\n' "${OTEL_RESOURCE_ATTRIBUTES:-}" >> "${OTEL_ENV_LOG:?}"
EOF
chmod +x "$FAKE_CLAUDE"

env -i HOME="$TEST_ROOT/home" NVM_DIR="$NVM_DIR" OTEL_ENV_LOG="$OTEL_ENV_LOG" \
  WEZDECK_OTEL_FORCE=1 WEZDECK_OTEL_PORT=43188 TMUX_PANE=%7 \
  PATH=/usr/bin:/bin WEZTERM_NO_LOADING_BANNER=1 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" claude
grep -Fxq -- 'telemetry=1' "$OTEL_ENV_LOG"
grep -Fxq -- 'endpoint=http://127.0.0.1:43188/v1/logs' "$OTEL_ENV_LOG"
grep -Fxq -- 'protocol=http/json' "$OTEL_ENV_LOG"
grep -Fq -- 'wezdeck.profile=claude' "$OTEL_ENV_LOG"
grep -Fq -- 'wezdeck.pane=%7' "$OTEL_ENV_LOG"

env -i HOME="$TEST_ROOT/home" NVM_DIR="$NVM_DIR" OTEL_ENV_LOG="$OTEL_ENV_LOG" \
  WEZDECK_OTEL_FORCE=1 WEZDECK_OTEL_ENABLED=0 \
  PATH=/usr/bin:/bin WEZTERM_NO_LOADING_BANNER=1 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" claude
grep -Fxq -- 'telemetry=' "$OTEL_ENV_LOG"

env -i HOME="$TEST_ROOT/home" NVM_DIR="$NVM_DIR" CODEX_HOME="$TEST_ROOT/codex-home" \
  CODEX_TEST_LOG="$LOG" WEZDECK_OTEL_FORCE=1 WEZDECK_OTEL_PORT=43188 \
  PATH=/usr/bin:/bin WEZTERM_NO_LOADING_BANNER=1 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" codex
grep -Fq -- 'otel.log_user_prompt=false' "$LOG"
grep -Fq -- 'http://127.0.0.1:43188/v1/logs' "$LOG"
printf 'PASS agent-launcher wires OTel loopback env/args and honors opt-out\n'

mkdir -p "$TEST_ROOT/home/.config/wezdeck/agent-profiles"
printf '{"disabled":true,"note":"currently unavailable"}\n' \
  > "$TEST_ROOT/home/.config/wezdeck/agent-profiles/claude.json"
rm -f "$CLAUDE_LOG"
if env -i HOME="$TEST_ROOT/home" NVM_DIR="$NVM_DIR" CLAUDE_TEST_LOG="$CLAUDE_LOG" \
  PATH=/usr/bin:/bin WEZTERM_NO_LOADING_BANNER=1 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" claude \
  >"$TEST_ROOT/disabled.out" 2>&1; then
  echo 'FAIL disabled Claude launched' >&2
  exit 1
fi
grep -q 'profile claude is disabled' "$TEST_ROOT/disabled.out"
test ! -e "$CLAUDE_LOG"
printf 'PASS disabled managed profile cannot start a new CLI process\n'

# A global npm upgrade removes the command link for ~45s (2026-12-24): the
# launcher waits for it instead of failing the new session at once.
rm -f "$LOG" "$SETTINGS_DIR/codex.json"
mv "$FAKE_CODEX" "$TEST_ROOT/codex.upgrading"
( sleep 2; mv "$TEST_ROOT/codex.upgrading" "$FAKE_CODEX" ) &
restore_pid=$!
env -i HOME="$TEST_ROOT/home" NVM_DIR="$NVM_DIR" CODEX_HOME="$TEST_ROOT/codex-home" \
  CODEX_TEST_LOG="$LOG" PATH=/usr/bin:/bin WEZTERM_NO_LOADING_BANNER=1 \
  WEZDECK_AGENT_BIN_WAIT_S=10 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" codex
wait "$restore_pid"
test -s "$LOG"
printf 'PASS launcher waits for an agent command that is being upgraded\n'

mv "$FAKE_CODEX" "$TEST_ROOT/codex.gone"
status=0
env -i HOME="$TEST_ROOT/home" NVM_DIR="$NVM_DIR" CODEX_HOME="$TEST_ROOT/codex-home" \
  CODEX_TEST_LOG="$LOG" PATH=/usr/bin:/bin WEZTERM_NO_LOADING_BANNER=1 \
  WEZDECK_AGENT_BIN_WAIT_S=1 \
  bash "$REPO_ROOT/scripts/runtime/agent-launcher.sh" codex 2>"$TEST_ROOT/missing.err" || status=$?
mv "$TEST_ROOT/codex.gone" "$FAKE_CODEX"
test "$status" -eq 127
grep -q 'codex 命令找不到（等了 1s）' "$TEST_ROOT/missing.err"
printf 'PASS launcher gives up on a missing agent command with a readable reason\n'
