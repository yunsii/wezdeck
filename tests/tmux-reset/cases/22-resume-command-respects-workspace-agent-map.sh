#!/usr/bin/env bash
# Repository settings select the agent across main, subdir and linked worktree;
# the workspace map no longer decides agent or permission (permission is per
# agent: agent-profiles/<id>.json, applied by agent-launcher.sh).
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/../lib.sh"

tmux_test_setup
trap tmux_test_teardown EXIT

REAL_REPO="$(cd "$SCRIPT_DIR/../../.." && pwd)"
STAGED_REPO="$TEST_ROOT/staged-repo"
mkdir -p "$STAGED_REPO/wezterm-x/local" "$STAGED_REPO/config"

# shellcheck disable=SC1091
source "$REAL_REPO/scripts/runtime/worktree/lib/resume-command.sh"

cat > "$STAGED_REPO/wezterm-x/local/shared.env" <<'EOF'
MANAGED_AGENT_PROFILE='claude'
EOF

cat > "$STAGED_REPO/config/worktree-task.env" <<'EOF'
WT_PROVIDER_AGENT_PROFILE_CLAUDE_RESUME_COMMAND=${WEZDECK_REPO}/scripts/runtime/agent-launcher.sh claude
WT_PROVIDER_AGENT_PROFILE_CODEX_RESUME_COMMAND=${WEZDECK_REPO}/scripts/runtime/agent-launcher.sh codex
EOF

MAPPED_ROOT="$TEST_ROOT/mapped-repo"
mkdir -p "$MAPPED_ROOT"
git -C "$MAPPED_ROOT" init -q
git -C "$MAPPED_ROOT" config user.email 'test@example.com'
git -C "$MAPPED_ROOT" config user.name 'test'
printf 'x\n' > "$MAPPED_ROOT/README"
git -C "$MAPPED_ROOT" add README
git -C "$MAPPED_ROOT" commit -qm 'init'

# Linked worktree outside the main path (mirrors .worktrees/<repo>/ layout).
LINKED_ROOT="$TEST_ROOT/mapped-linked"
git -C "$MAPPED_ROOT" branch -q linked-branch
git -C "$MAPPED_ROOT" worktree add -q "$LINKED_ROOT" linked-branch

cat > "$STAGED_REPO/wezterm-x/local/workspace-agent-map.tsv" <<EOF
# generated for test
$MAPPED_ROOT	grok
/nonexistent/other-path	claude
EOF

export WEZDECK_REPO_AGENT_SETTINGS_FILE="$TEST_ROOT/repo-agents.json"
export WEZDECK_SYSTEM_AGENT_SETTINGS_FILE="$TEST_ROOT/system-agent"
printf '{"%s":"codex"}\n' "$MAPPED_ROOT" > "$WEZDECK_REPO_AGENT_SETTINGS_FILE"

unset MANAGED_AGENT_PROFILE

# --- 1. No cwd → global shared.env (claude) ---
profile="$(resume_command_active_profile "$STAGED_REPO")"
tmux_test_assert_eq "claude" "$profile" \
  "without cwd, active profile stays on shared.env claude"

resolved="$(resolve_resume_primary_command "$STAGED_REPO")"
tmux_test_assert_eq "$STAGED_REPO/scripts/runtime/agent-launcher.sh claude" "$resolved" \
  "without cwd, resume command stays on claude"

# --- 2. Repository default wins over legacy workspace profile ---
profile="$(resume_command_active_profile "$STAGED_REPO" "$MAPPED_ROOT")"
tmux_test_assert_eq "codex" "$profile" \
  "repository setting should select codex over map and system claude"

resolved="$(resolve_managed_primary_command "$STAGED_REPO" "$MAPPED_ROOT")"
tmux_test_assert_eq "$STAGED_REPO/scripts/runtime/agent-launcher.sh codex" "$resolved" \
  "repository setting should resolve managed primary to codex launcher"

# --- 3. Subdirectory inherits the repository default ---
subdir="$MAPPED_ROOT/src/pkg"
mkdir -p "$subdir"
profile="$(resume_command_active_profile "$STAGED_REPO" "$subdir")"
tmux_test_assert_eq "codex" "$profile" \
  "subdir should inherit the repository default"

# --- 4. Linked worktree inherits the main checkout's setting ---
profile="$(resume_command_active_profile "$STAGED_REPO" "$LINKED_ROOT")"
tmux_test_assert_eq "codex" "$profile" \
  "linked worktree should inherit the main checkout's setting"

# --- 5. Clearing the repository setting returns to the system default ---
printf '{}\n' > "$WEZDECK_REPO_AGENT_SETTINGS_FILE"
profile="$(resume_command_active_profile "$STAGED_REPO" "$MAPPED_ROOT")"
tmux_test_assert_eq "claude" "$profile" \
  "cleared repository setting should ignore the old map profile"

printf 'codex\n' > "$WEZDECK_SYSTEM_AGENT_SETTINGS_FILE"
profile="$(resume_command_active_profile "$STAGED_REPO" "$MAPPED_ROOT")"
tmux_test_assert_eq "codex" "$profile" \
  "Web system setting should override the machine env"
rm "$WEZDECK_SYSTEM_AGENT_SETTINGS_FILE"

# --- 6. Unmapped path → system fallback ---
other="$TEST_ROOT/unmapped"
mkdir -p "$other"
profile="$(resume_command_active_profile "$STAGED_REPO" "$other")"
tmux_test_assert_eq "claude" "$profile" \
  "unmapped cwd should fall back to shared.env claude"

printf 'broken json\n' > "$WEZDECK_REPO_AGENT_SETTINGS_FILE"
if resume_command_active_profile "$STAGED_REPO" "$MAPPED_ROOT" >/dev/null 2>&1; then
  echo "corrupt repository settings silently selected an agent" >&2
  exit 1
fi

printf 'PASS resume-command-respects-workspace-agent-map\n'
