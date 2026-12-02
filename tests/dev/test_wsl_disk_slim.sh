#!/usr/bin/env bash
# Sandbox test for scripts/dev/wsl-disk-slim.sh: fake HOME + TMP root, no pnpm.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT/scripts/dev/wsl-disk-slim.sh"
SANDBOX="$(mktemp -d)"
trap 'rm -rf "$SANDBOX"' EXIT

H="$SANDBOX/home"
T="$SANDBOX/tmp"
mkdir -p "$H" "$T"
fail=0
check() { # check <desc> <cmd...>
  local desc="$1"; shift
  if "$@"; then echo "ok   $desc"; else echo "FAIL $desc"; fail=1; fi
}
old() { touch -d '200 days ago' "$@"; }

# caches
mkdir -p "$H/.cache/go-build/aa" "$H/.cache/pnpm" "$H/.npm/_cacache" "$T/node-compile-cache" "$T/tmp.old" "$T/tmp.new" "$T/keepme"
echo x >"$H/.cache/go-build/aa/f"
old "$T/tmp.old" "$T/keepme"

# playwright: keep newest per family
for d in chromium-1148 chromium-1243 chromium_headless_shell-1148 chromium_headless_shell-1243 ffmpeg-1010 ffmpeg-1011; do
  mkdir -p "$H/.cache/ms-playwright/$d"
done

# sessions: one old, one old-but-pinned, one fresh
PIN_ID=11111111-2222-3333-4444-555555555555
mkdir -p "$H/.codex/sessions/2026/05/01" "$H/.grok/sessions/%2Fhome%2Fx"
echo a >"$H/.codex/sessions/2026/05/01/rollout-old-aaaa.jsonl"
echo b >"$H/.codex/sessions/2026/05/01/rollout-$PIN_ID.jsonl"
echo c >"$H/.grok/sessions/%2Fhome%2Fx/fresh.jsonl"
old "$H/.codex/sessions/2026/05/01/rollout-old-aaaa.jsonl" "$H/.codex/sessions/2026/05/01/rollout-$PIN_ID.jsonl"
PINS="$SANDBOX/pins.json"
printf '{"version":1,"pins":{"x\\tprimary":{"session_id": "%s"}}}\n' "$PIN_ID" >"$PINS"

# stale worktree: old commit + old index
REPO="$SANDBOX/repo"
git init -q "$REPO"
d="$(date -d '200 days ago' -R)"; GIT_COMMITTER_DATE="$d" GIT_AUTHOR_DATE="$d" \
  git -C "$REPO" -c user.name=t -c user.email=t@t commit -q --allow-empty -m init
git init -q --bare "$SANDBOX/remote.git"
git -C "$REPO" remote add origin "$SANDBOX/remote.git"
git -C "$REPO" push -q origin HEAD
mkdir -p "$H/wt/repo"
git -C "$REPO" worktree add -q "$H/wt/repo/stale" -b stale
old "$(git -C "$H/wt/repo/stale" rev-parse --absolute-git-dir)/index"
# idle too, but carries a commit no remote has
git -C "$REPO" worktree add -q "$H/wt/repo/ahead" -b ahead
GIT_COMMITTER_DATE="$d" GIT_AUTHOR_DATE="$d" \
  git -C "$H/wt/repo/ahead" -c user.name=t -c user.email=t@t commit -q --allow-empty -m local-only
old "$(git -C "$H/wt/repo/ahead" rev-parse --absolute-git-dir)/index"

# deps: idle / fresh / busy checkouts, each with ignored and untracked files
printf 'node_modules/\n.next/\n.env*\nlocal/\n' >"$SANDBOX/ignore"
seed_deps() { # seed_deps <tree>
  git -C "$1" config core.excludesFile "$SANDBOX/ignore"
  mkdir -p "$1/node_modules/pkg" "$1/apps/web/.next" "$1/local"
  echo m >"$1/node_modules/pkg/index.js"
  echo n >"$1/apps/web/.next/out"
  echo secret >"$1/.env.local"
  echo cfg >"$1/local/shared.env"
  echo wip >"$1/new-uncommitted.txt"
}
seed_deps "$H/wt/repo/stale"
git -C "$REPO" worktree add -q "$H/wt/repo/fresh" -b fresh
seed_deps "$H/wt/repo/fresh"
git -C "$REPO" worktree add -q "$H/wt/repo/busy" -b busy
seed_deps "$H/wt/repo/busy"
old "$(git -C "$H/wt/repo/busy" rev-parse --absolute-git-dir)/index"
(cd "$H/wt/repo/busy/apps" && exec sleep 300) &
busy_pid=$!
trap 'kill "$busy_pid" 2>/dev/null; rm -rf "$SANDBOX"' EXIT

# Machine-local config must not leak in from the real checkout.
: >"$SANDBOX/shared.env"
export WEZTERM_WSL_SHARED_ENV="$SANDBOX/shared.env"
run() {
  HOME="$H" WEZDECK_SLIM_TMP_ROOT="$T" WEZDECK_SLIM_PINS_FILE="$PINS" \
    WEZDECK_SLIM_WORKTREE_ROOTS="$H/wt" WEZDECK_SLIM_REPO_ROOTS="$H/none" WEZDECK_SLIM_SKIP=pnpm WEZDECK_SLIM_NO_LOG=1 \
    bash "$SCRIPT" "$@"
}

out=$(run)
check "dry run lists stale worktree" grep -q 'wt/repo/stale (idle' <<<"$out"
check "dry run keeps a worktree with unpushed commits" grep -q 'wt/repo/ahead .*unpushed=1 (kept)' <<<"$out"
noroots=$(HOME="$H" WEZDECK_SLIM_TMP_ROOT="$T" WEZDECK_SLIM_SKIP=pnpm,caches,browsers,sessions WEZDECK_SLIM_NO_LOG=1 bash "$SCRIPT")
check "no configured roots skips deps and worktrees" test "$(grep -c 'skipped: set WEZDECK_SLIM_REPO_ROOTS' <<<"$noroots")" = 2
printf 'WEZDECK_SLIM_REPO_ROOTS=%q\nWEZDECK_SLIM_STALE_DAYS=1000\n' "$H/none" >"$SANDBOX/shared.env"
fromcfg=$(HOME="$H" WEZDECK_SLIM_TMP_ROOT="$T" WEZDECK_SLIM_SKIP=pnpm,caches,browsers,sessions,deps WEZDECK_SLIM_NO_LOG=1 bash "$SCRIPT")
check "thresholds come from shared.env" grep -q 'worktrees idle > 1000d' <<<"$fromcfg"
: >"$SANDBOX/shared.env"
check "dry run keeps go cache" test -d "$H/.cache/go-build"
check "dry run keeps old session" test -f "$H/.codex/sessions/2026/05/01/rollout-old-aaaa.jsonl"
check "dry run lists idle deps" grep -q 'wt/repo/stale (idle .*2 dirs)' <<<"$out"
check "dry run skips a tree with a process in it" grep -q 'wt/repo/busy .*a process runs here' <<<"$out"
check "dry run keeps idle node_modules" test -d "$H/wt/repo/stale/node_modules"

run --apply >/dev/null
check "apply drops go cache" test ! -e "$H/.cache/go-build"
check "apply drops npm cacache" test ! -e "$H/.npm/_cacache"
check "apply drops old tmp.*" test ! -e "$T/tmp.old"
check "apply keeps fresh tmp.*" test -d "$T/tmp.new"
check "apply keeps non tmp.* dirs" test -d "$T/keepme"
check "apply drops old playwright" test ! -e "$H/.cache/ms-playwright/chromium-1148"
check "apply keeps newest chromium" test -d "$H/.cache/ms-playwright/chromium-1243"
check "apply keeps newest headless" test -d "$H/.cache/ms-playwright/chromium_headless_shell-1243"
check "apply drops old ffmpeg" test ! -e "$H/.cache/ms-playwright/ffmpeg-1010"
check "apply drops old session" test ! -e "$H/.codex/sessions/2026/05/01/rollout-old-aaaa.jsonl"
check "apply keeps pinned session" test -f "$H/.codex/sessions/2026/05/01/rollout-$PIN_ID.jsonl"
check "apply keeps fresh session" test -f "$H/.grok/sessions/%2Fhome%2Fx/fresh.jsonl"
check "apply without --reclaim-stale keeps worktree" test -d "$H/wt/repo/stale"
check "apply drops idle node_modules" test ! -e "$H/wt/repo/stale/node_modules"
check "apply drops nested idle .next" test ! -e "$H/wt/repo/stale/apps/web/.next"
check "apply keeps ignored .env.local" test -f "$H/wt/repo/stale/.env.local"
check "apply keeps ignored non-allowlisted dir" test -f "$H/wt/repo/stale/local/shared.env"
check "apply keeps untracked work" test -f "$H/wt/repo/stale/new-uncommitted.txt"
check "apply keeps fresh deps" test -d "$H/wt/repo/fresh/node_modules"
check "apply keeps busy deps" test -d "$H/wt/repo/busy/node_modules"

exit "$fail"
