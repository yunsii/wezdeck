#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
test_root="$(mktemp -d /tmp/wezdeck-agy-auto.XXXXXX)"
trap 'rm -rf "$test_root"' EXIT

fake_bin="$test_root/.nvm/versions/node/v22.21.1/bin"
mkdir -p "$fake_bin" "$test_root/.nvm/alias" "$test_root/home" "$test_root/shell-env"
printf '22\n' > "$test_root/.nvm/alias/default"
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" > "${AGY_TEST_LOG:?}"\n' > "$fake_bin/agy"
chmod +x "$fake_bin/agy"
printf "MODEL='gemini-4-neon-medium'\n" > "$test_root/model"
mkdir -p "$test_root/home/.config/wezdeck/agent-models"
cp "$test_root/model" "$test_root/home/.config/wezdeck/agent-models/agy.env"

run_agy() {
  local profile="$1"
  env -i HOME="$test_root/home" NVM_DIR="$test_root/.nvm" \
    SHELL_ENV_DIR="$test_root/shell-env" MANAGED_AGENT_PERMISSION_PROFILE="$profile" \
    AGY_TEST_LOG="$test_root/argv" WEZDECK_RESUME_SESSION_ID=agy-session-001 \
    PATH=/usr/bin:/bin WEZTERM_NO_LOADING_BANNER=1 \
    bash "$repo_root/scripts/runtime/agent-launcher.sh" agy
}

run_agy auto
grep -Fxq -- '--mode auto --model gemini-4-neon-medium --conversation agy-session-001' "$test_root/argv"
run_agy ''
grep -Fxq -- '--model gemini-4-neon-medium --conversation agy-session-001' "$test_root/argv"
run_agy full-access
grep -Fxq -- '--dangerously-skip-permissions --model gemini-4-neon-medium --conversation agy-session-001' "$test_root/argv"
printf 'PASS Agy auto, base, and full-access launch arguments\n'

# Per-repository permission override scoped to Agy (inherited by linked worktrees,
# never spilling onto Claude in the same repo).
repo_a="$test_root/repo-a"
repo_b="$test_root/repo-b"
wt_a="$test_root/wt-a"
mkdir -p "$repo_a" "$repo_b" "$test_root/home/.config/wezdeck/agent-profiles"
git -C "$repo_a" init -q
git -C "$repo_a" -c user.name=t -c user.email=t@t commit --allow-empty -qm init
git -C "$repo_a" worktree add -q -b dev/wt "$wt_a"
git -C "$repo_b" init -q
printf '#!/usr/bin/env bash\nprintf "%%s\\n" "$*" > "${CLAUDE_TEST_LOG:?}"\n' > "$fake_bin/claude"
chmod +x "$fake_bin/claude"

repo_a_real="$(cd "$repo_a" && pwd -P)"
printf '{"permission":"","repo_permissions":{"%s":"full-access"}}\n' "$repo_a_real" \
  > "$test_root/home/.config/wezdeck/agent-profiles/agy.json"

run_in() {
  local dir="$1" agent="$2"
  shift 2
  (
    cd "$dir"
    env -i HOME="$test_root/home" NVM_DIR="$test_root/.nvm" \
      SHELL_ENV_DIR="$test_root/shell-env" \
      AGY_TEST_LOG="$test_root/argv" CLAUDE_TEST_LOG="$test_root/claude-argv" \
      WEZDECK_FORCE_FRESH_SESSION=1 \
      PATH=/usr/bin:/bin WEZTERM_NO_LOADING_BANNER=1 "$@" \
      bash "$repo_root/scripts/runtime/agent-launcher.sh" "$agent"
  )
}

run_in "$repo_a" agy
grep -Fxq -- '--dangerously-skip-permissions --model gemini-4-neon-medium' "$test_root/argv"
run_in "$wt_a" agy
grep -Fxq -- '--dangerously-skip-permissions --model gemini-4-neon-medium' "$test_root/argv"
run_in "$repo_b" agy
grep -Fxq -- '--mode auto --model gemini-4-neon-medium' "$test_root/argv"
# Inline override beats repo override (used by in-session mode switch)
run_in "$wt_a" agy MANAGED_AGENT_PERMISSION_PROFILE=auto
grep -Fxq -- '--mode auto --model gemini-4-neon-medium' "$test_root/argv"
# Claude in repo_a stays on its own default (auto, no bypassPermissions)
run_in "$repo_a" claude
! grep -q -- 'bypassPermissions' "$test_root/claude-argv"
printf 'PASS Agy per-repository permission override (primary, linked worktree, isolation)\n'
