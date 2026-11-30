#!/usr/bin/env bash
# prepare-native-releases.sh — readiness for the C# wezdeck-runtime release.
#
# Does NOT push tags or create GitHub releases. Prints the exact cut
# commands after verifying local state. Docs:
#   docs/wezdeck-runtime-release.md
#
# Usage:
#   scripts/dev/prepare-native-releases.sh
#   scripts/dev/prepare-native-releases.sh --dry-run-package

set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
cd "$REPO_ROOT"

dry_run_package=0

while [[ $# -gt 0 ]]; do
  case "$1" in
    --dry-run-package) dry_run_package=1; shift ;;
    -h|--help)
      sed -n '2,20p' "$0"
      exit 0
      ;;
    *) printf 'unknown arg: %s\n' "$1" >&2; exit 1 ;;
  esac
done

today="$(date +%Y.%m.%d)"
suggest_helper_tag="wezdeck-runtime-v${today}.1"

# Bump .N if same-day tag already exists on remote/local.
bump_tag() {
  local base="$1"
  local n=1
  local remote_hit=""
  while true; do
    if git rev-parse -q --verify "refs/tags/${base}.${n}" >/dev/null 2>&1; then
      n=$((n + 1))
      continue
    fi
    # Bound remote probe so offline / slow networks don't hang prepare.
    remote_hit="$(timeout 5 git ls-remote --tags origin "refs/tags/${base}.${n}" 2>/dev/null || true)"
    if [[ -n "$remote_hit" ]]; then
      n=$((n + 1))
      continue
    fi
    break
  done
  printf '%s.%s\n' "$base" "$n"
}

suggest_helper_tag="$(bump_tag "wezdeck-runtime-v${today}")"

section() { printf '\n==> %s\n' "$1"; }
ok() { printf '  [ok] %s\n' "$1"; }
warn() { printf '  [!!] %s\n' "$1"; }
info() { printf '  --  %s\n' "$1"; }

section "git readiness"
branch="$(git branch --show-current)"
info "branch=$branch"
if [[ "$branch" != "master" && "$branch" != "main" ]]; then
  warn "not on master/main — tag from default branch after merge"
fi
if [[ -n "$(git status --porcelain)" ]]; then
  warn "working tree dirty — commit or stash before tagging"
  git status --short | head -20
else
  ok "working tree clean"
fi
ahead="$(git rev-list --count "origin/${branch}..HEAD" 2>/dev/null || echo '?')"
behind="$(git rev-list --count "HEAD..origin/${branch}" 2>/dev/null || echo '?')"
info "ahead=$ahead behind=$behind (vs origin/$branch)"
if [[ "$ahead" != "0" && "$ahead" != "?" ]]; then
  warn "local commits not pushed — push before tag so CI builds the intended SHA"
fi
if [[ "$behind" != "0" && "$behind" != "?" ]]; then
  warn "branch behind origin — pull/rebase before release"
fi

section "current manifests (pinned product versions)"
if command -v jq >/dev/null 2>&1; then
  info "wezdeck-runtime: $(jq -r '"\(.version) enabled=\(.enabled)"' native/wezdeck-runtime/windows/release-manifest.json)"
else
  info "jq missing — skip manifest summary"
fi

section "code since last release tags"
if git rev-parse -q --verify wezdeck-runtime-v2026.06.02.1 >/dev/null 2>&1; then
  n="$(git rev-list --count wezdeck-runtime-v2026.06.02.1..HEAD -- native/wezdeck-runtime/ 2>/dev/null || echo 0)"
  info "native/wezdeck-runtime commits since wezdeck-runtime-v2026.06.02.1: $n"
  git log --oneline wezdeck-runtime-v2026.06.02.1..HEAD -- native/wezdeck-runtime/ 2>/dev/null | head -8 | sed 's/^/      /'
fi

section "tooling"
if command -v gh >/dev/null 2>&1; then
  ok "gh: $(gh --version 2>/dev/null | head -1)"
  if gh auth status >/dev/null 2>&1; then
    ok "gh authenticated"
  else
    warn "gh not authenticated — cannot watch runs / merge manifest PRs"
  fi
else
  warn "gh missing — install for release watch / PR merge"
fi
if command -v dotnet >/dev/null 2>&1; then
  ok "dotnet: $(dotnet --version 2>/dev/null || true) (WSL — wezdeck-runtime package needs Windows)"
else
  info "dotnet not in WSL (expected) — wezdeck-runtime packages on windows-latest CI"
fi

if (( dry_run_package )); then
  section "dry-run package: C# wezdeck-runtime"
  info "package-release.ps1 requires Windows + dotnet 8 — CI runs it on tag push"
  info "local force path after release: WEZDECK_RUNTIME_INSTALL_SOURCE=release sync-runtime.sh"
fi

section "suggested tags (today $today)"
info "wezdeck-runtime: $suggest_helper_tag"

section "cut commands (after push to origin/$branch)"
cat <<EOF

  # 0) Push any unpushed commits first
  git push origin $branch

  # 1) C# wezdeck-runtime release
  git tag $suggest_helper_tag
  git push origin $suggest_helper_tag
  run_id=\$(gh run list --workflow=wezdeck-runtime-release.yml --limit 1 --json databaseId --jq '.[0].databaseId')
  gh run watch "\$run_id" --exit-status
  pr_num=\$(gh pr list --head "ci/update-wezdeck-runtime-manifest-$suggest_helper_tag" --json number --jq '.[0].number')
  gh pr view "\$pr_num" && gh pr merge "\$pr_num" --squash --delete-branch

  # 2) Pull manifests + sync runtime
  git pull --rebase origin $branch
  skills/wezdeck-runtime-ops/scripts/sync-runtime.sh

  # Optional: force release-install paths
  WEZDECK_RUNTIME_INSTALL_SOURCE=release skills/wezdeck-runtime-ops/scripts/sync-runtime.sh

Full narrative: docs/wezdeck-runtime-release.md
EOF
