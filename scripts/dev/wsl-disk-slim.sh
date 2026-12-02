#!/usr/bin/env bash
# Slim the WSL guest before a backup / compaction: regenerable caches, old
# agent transcripts, stale worktrees.
#
# Default is a dry run (sizes only). Nothing is deleted without --apply.
#
# Steps (each can be skipped with WEZDECK_SLIM_SKIP=name,name):
#   deps      in worktrees and primary checkouts idle > --deps-days (default
#             14), git-ignored directories whose name is on a regenerable
#             allowlist (node_modules, .next, .turbo, dist, coverage, ...).
#             Other ignored files (.env*, local config, data) are never
#             touched; a tree some process has its cwd in is skipped. Runs
#             before pnpm so the prune drops packages only those trees used.
#   pnpm      `pnpm store prune` for every store version present (v3 = pnpm 8/9,
#             v10, v11); refuses while a pnpm install/add is running
#   caches    go build caches, ~/.cache/pnpm, npm _cacache, node compile cache,
#             /tmp/tmp.* older than 7 days
#   browsers  old ms-playwright revisions (newest per browser kept)
#   sessions  Codex / Grok transcripts older than --session-days, skipping any
#             session id still referenced by agent-session-pins.json
#             (Claude transcripts are swept by Claude's own cleanupPeriodDays)
#   worktrees linked worktrees idle > --stale-days with a clean tree and no
#             commits missing from a remote: listed; removed only with
#             --reclaim-stale (worktree-task reclaim --keep-branch)
#
# Where checkouts live and the idle thresholds are machine-local: set
# WEZDECK_SLIM_REPO_ROOTS (space-separated parents of primary checkouts),
# WEZDECK_SLIM_DEPS_DAYS and WEZDECK_SLIM_STALE_DAYS in the environment or in
# wezterm-x/local/shared.env. Linked worktrees are found under each root's
# `.worktrees/<repo>/` (config/worktree-task.env). Without roots, the deps and
# worktrees steps are skipped.
#
# Freed space stays inside ext4.vhdx until fstrim + compaction; see
# docs/host-disk.md#guest-slimming.
#
# Usage:
#   scripts/dev/wsl-disk-slim.sh                 # dry run
#   scripts/dev/wsl-disk-slim.sh --apply
#   scripts/dev/wsl-disk-slim.sh --apply --reclaim-stale --stale-days 90
#   scripts/dev/wsl-disk-slim.sh --deps-days 30   # keep a month of deps
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
# shellcheck disable=SC1091
source "$ROOT/scripts/runtime/wsl-distro-config-lib.sh"
slim_key() { wsl_distro_config_key "$1" 2>/dev/null || true; }

APPLY=0
RECLAIM_STALE=0
SESSION_DAYS="${WEZDECK_SLIM_SESSION_DAYS:-30}"
STALE_DAYS="$(slim_key WEZDECK_SLIM_STALE_DAYS)"
STALE_DAYS="${STALE_DAYS:-90}"
DEPS_DAYS="$(slim_key WEZDECK_SLIM_DEPS_DAYS)"
DEPS_DAYS="${DEPS_DAYS:-14}"
REPO_ROOTS="$(slim_key WEZDECK_SLIM_REPO_ROOTS)"
TMP_ROOT="${WEZDECK_SLIM_TMP_ROOT:-/tmp}"
SKIP=",${WEZDECK_SLIM_SKIP:-},"
WORKTREE_ROOTS="${WEZDECK_SLIM_WORKTREE_ROOTS:-}"
if [[ -z "$WORKTREE_ROOTS" ]]; then
  for _root in $REPO_ROOTS; do WORKTREE_ROOTS+="${WORKTREE_ROOTS:+ }$_root/.worktrees"; done
fi
PINS_FILE="${WEZDECK_SLIM_PINS_FILE:-${XDG_STATE_HOME:-$HOME/.local/state}/wezterm-runtime/state/agent-session-pins.json}"

while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --reclaim-stale) RECLAIM_STALE=1 ;;
    --session-days) SESSION_DAYS="${2:?}"; shift ;;
    --stale-days) STALE_DAYS="${2:?}"; shift ;;
    --deps-days) DEPS_DAYS="${2:?}"; shift ;;
    -h | --help) sed -n '2,36p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) printf 'unknown option: %s\n' "$1" >&2; exit 64 ;;
  esac
  shift
done

TOTAL_KB=0
mode() { ((APPLY)) && echo apply || echo dry-run; }
skipped() { [[ "$SKIP" == *",$1,"* ]]; }
kb_of() { [[ $# -gt 0 ]] || { echo 0; return; }; du -x -s -k -c "$@" 2>/dev/null | tail -1 | cut -f1; }
human() { awk -v k="$1" 'BEGIN{ if (k>=1048576) printf "%.1fG", k/1048576; else printf "%.0fM", k/1024 }'; }
report() { # report <label> <kb>
  TOTAL_KB=$((TOTAL_KB + $2))
  printf '  %-44s %8s\n' "$1" "$(human "$2")"
}
section() { printf '\n== %s\n' "$1"; }

# Remove paths (dry run: measure only).
drop_paths() { # drop_paths <label> <path>...
  local label="$1"; shift
  local existing=() p
  for p in "$@"; do [[ -e "$p" ]] && existing+=("$p"); done
  ((${#existing[@]})) || return 0
  report "$label" "$(kb_of "${existing[@]}")"
  ((APPLY)) && rm -rf -- "${existing[@]}"
  return 0
}

step_pnpm() {
  section pnpm
  local store="${PNPM_STORE_ROOT:-$HOME/.local/share/pnpm/store}" v pin kb
  [[ -d "$store" ]] || { echo "  no store at $store"; return 0; }
  if ((APPLY)) && pgrep -u "$(id -u)" -f 'pnpm(\.cjs)? (install|i|add|update|up)( |$)' >/dev/null; then
    echo "  skipped: a pnpm install/add is running" >&2
    return 0
  fi
  for v in "$store"/v*; do
    [[ -d "$v" ]] || continue
    case "$(basename "$v")" in
      v3) pin=9 ;;
      v10) pin=10 ;;
      v11) pin=11 ;;
      *) echo "  unknown store layout $(basename "$v"), left alone"; continue ;;
    esac
    # Files with link count 1 are referenced by no node_modules on this fs.
    kb=$(find "$v" -type f -links 1 -printf '%k\n' 2>/dev/null | awk '{s+=$1}END{print s+0}')
    report "pnpm store $(basename "$v") unreferenced" "$kb"
    ((APPLY)) && npx -y "pnpm@$pin" store prune --store-dir "$store" >/dev/null
  done
  return 0
}

step_caches() {
  section caches
  local tmp_old=()
  while IFS= read -r -d '' p; do tmp_old+=("$p"); done < <(
    find "$TMP_ROOT" -mindepth 1 -maxdepth 1 -user "$(id -u)" -name 'tmp.*' -mtime +7 -print0 2>/dev/null)
  drop_paths "go build cache" "$HOME/.cache/go-build" "$TMP_ROOT/wezdeck-go-cache"
  drop_paths "pnpm metadata cache" "$HOME/.cache/pnpm"
  drop_paths "npm download cache" "$HOME/.npm/_cacache"
  drop_paths "node compile cache" "$TMP_ROOT/node-compile-cache"
  ((${#tmp_old[@]})) && drop_paths "$TMP_ROOT/tmp.* older than 7d (${#tmp_old[@]})" "${tmp_old[@]}"
  return 0
}

step_browsers() {
  section browsers
  local dir="$HOME/.cache/ms-playwright" fam newest old=() d
  [[ -d "$dir" ]] || return 0
  for fam in $(find "$dir" -mindepth 1 -maxdepth 1 -type d -name '*-[0-9]*' -printf '%f\n' | sed 's/-[0-9]*$//' | sort -u); do
    newest=$(find "$dir" -mindepth 1 -maxdepth 1 -type d -name "$fam-[0-9]*" -printf '%f\n' | sed "s/^$fam-//" | grep -E '^[0-9]+$' | sort -n | tail -1)
    for d in "$dir/$fam"-*; do
      [[ "$d" == "$dir/$fam-$newest" ]] && continue
      [[ "${d##*-}" =~ ^[0-9]+$ ]] && old+=("$d")
    done
  done
  ((${#old[@]})) && drop_paths "playwright old revisions (${#old[@]})" "${old[@]}"
  return 0
}

step_sessions() {
  section "sessions (> ${SESSION_DAYS}d)"
  local pinned=() root files=() f id keep
  if [[ -f "$PINS_FILE" ]]; then
    while IFS= read -r id; do [[ -n "$id" ]] && pinned+=("$id"); done < <(
      grep -oE '"session_id": *"[^"]+"' "$PINS_FILE" | sed -E 's/.*"([^"]+)"$/\1/')
  fi
  for root in "$HOME/.codex/sessions" "$HOME/.grok/sessions"; do
    [[ -d "$root" ]] || continue
    files=()
    while IFS= read -r -d '' f; do
      keep=0
      for id in "${pinned[@]}"; do [[ "$f" == *"$id"* ]] && { keep=1; break; }; done
      ((keep)) || files+=("$f")
    done < <(find "$root" -type f -mtime +"$SESSION_DAYS" -print0 2>/dev/null)
    ((${#files[@]})) || continue
    report "$(basename "$(dirname "$root")")/sessions (${#files[@]} files)" "$(printf '%s\0' "${files[@]}" | du -x -c -k --files0-from=- 2>/dev/null | tail -1 | cut -f1)"
    if ((APPLY)); then
      printf '%s\0' "${files[@]}" | xargs -0 rm -f --
      find "$root" -mindepth 1 -type d -empty -delete 2>/dev/null || true
    fi
  done
  return 0
}

# Newest activity of a worktree in days: max(last commit, index touch).
worktree_idle_days() {
  local w="$1" now ct it gd
  now=$(date +%s)
  ct=$(git -C "$w" log -1 --format=%ct 2>/dev/null || echo 0)
  gd=$(git -C "$w" rev-parse --absolute-git-dir 2>/dev/null) || { echo -1; return; }
  it=$(stat -c %Y "$gd/index" 2>/dev/null || echo 0)
  ((it > ct)) && ct=$it
  echo $(((now - ct) / 86400))
}

# Regenerable, git-ignored directory names. Anything else ignored (.env*,
# wezterm-x/local/, databases, certificates) may be the only copy.
DEPS_ALLOW=" node_modules .next .turbo .cache .vite .nuxt .output .svelte-kit .parcel-cache coverage dist storybook-static __pycache__ .pytest_cache "

# Every git checkout under the worktree and repo roots, primaries included.
each_checkout() {
  local root w
  for root in $WORKTREE_ROOTS; do
    [[ -d "$root" ]] || continue
    for w in "$root"/*/*/; do [[ -f "$w/.git" ]] && printf '%s\n' "${w%/}"; done
  done
  for root in $REPO_ROOTS; do
    [[ -d "$root" ]] || continue
    for w in "$root"/*/; do [[ -d "$w/.git" ]] && printf '%s\n' "${w%/}"; done
  done
  return 0
}

no_roots() {
  [[ -z "$REPO_ROOTS$WORKTREE_ROOTS" ]] || return 1
  echo "  skipped: set WEZDECK_SLIM_REPO_ROOTS (wezterm-x/local/shared.env)"
}

step_deps() {
  section "deps in checkouts idle > ${DEPS_DAYS}d"
  no_roots && return 0
  local w idle line dir kb busy_cwds found=0
  local -a dirs
  # A dev server or agent with its cwd inside a tree means it is in use,
  # whatever git says.
  busy_cwds="$(for c in /proc/[0-9]*/cwd; do readlink "$c" 2>/dev/null; done | sort -u)"
  while IFS= read -r w; do
    idle=$(worktree_idle_days "$w")
    ((idle > DEPS_DAYS)) || continue
    if grep -qxF -e "$w" <<<"$busy_cwds" || grep -qF -e "$w/" <<<"$busy_cwds"; then
      printf '  %-60s idle=%sd (a process runs here; kept)\n' "${w#"$HOME"/}" "$idle"
      continue
    fi
    dirs=()
    while IFS= read -r line; do
      line="${line%/}"
      [[ "$DEPS_ALLOW" == *" ${line##*/} "* && -d "$w/$line" ]] && dirs+=("$w/$line")
    done < <(git -C "$w" ls-files -o -i --exclude-standard --directory 2>/dev/null)
    ((${#dirs[@]})) || continue
    found=1
    # Only single-link files free space now; node_modules links into the
    # pnpm store come back through the pnpm step's prune.
    kb=$(find "${dirs[@]}" -xdev -type f -links 1 -printf '%k\n' 2>/dev/null | awk '{s+=$1}END{print s+0}')
    report "${w#"$HOME"/} (idle ${idle}d, ${#dirs[@]} dirs)" "$kb"
    if ((APPLY)); then
      for dir in "${dirs[@]}"; do rm -rf -- "$dir"; done
    fi
  done < <(each_checkout)
  ((found)) || echo "  none"
  return 0
}

step_worktrees() {
  section "worktrees idle > ${STALE_DAYS}d"
  no_roots && return 0
  local root w idle dirty unpushed found=0
  for root in $WORKTREE_ROOTS; do
    [[ -d "$root" ]] || continue
    for w in "$root"/*/*/; do
      w="${w%/}"
      [[ -f "$w/.git" ]] || continue
      idle=$(worktree_idle_days "$w")
      ((idle > STALE_DAYS)) || continue
      dirty=$(git -C "$w" status --porcelain 2>/dev/null | wc -l)
      found=1
      if ((dirty)); then
        printf '  %-60s idle=%sd dirty=%s (kept)\n' "${w#"$HOME"/}" "$idle" "$dirty"
        continue
      fi
      # Commits no remote has would exist only in this clone's branch.
      unpushed=$(git -C "$w" rev-list --count HEAD --not --remotes 2>/dev/null || echo '?')
      if [[ "$unpushed" != 0 ]]; then
        printf '  %-60s idle=%sd unpushed=%s (kept)\n' "${w#"$HOME"/}" "$idle" "$unpushed"
        continue
      fi
      report "${w#"$HOME"/} (idle ${idle}d, excl. node_modules)" "$(du -x -s -k --exclude=node_modules "$w" 2>/dev/null | cut -f1)"
      if ((APPLY && RECLAIM_STALE)); then
        "$ROOT/scripts/runtime/worktree/worktree-task" reclaim --worktree-root "$w" --keep-branch >/dev/null
      fi
    done
  done
  ((found)) || echo "  none"
  ((RECLAIM_STALE)) || echo "  (listed only; add --reclaim-stale to remove)"
  return 0
}

used_before=$(df -B1 --output=used / | tail -1 | tr -d ' ')
printf 'wsl-disk-slim mode=%s guest_used=%s\n' "$(mode)" "$(human $((used_before / 1024)))"

skipped deps || step_deps
skipped pnpm || step_pnpm
skipped caches || step_caches
skipped browsers || step_browsers
skipped sessions || step_sessions
skipped worktrees || step_worktrees

used_after=$(df -B1 --output=used / | tail -1 | tr -d ' ')
freed_kb=$(((used_before - used_after) / 1024))
printf '\nestimated=%s' "$(human "$TOTAL_KB")"
((APPLY)) && printf ' freed=%s guest_used=%s' "$(human "$freed_kb")" "$(human $((used_after / 1024)))"
printf '\n'
((APPLY)) && echo "next: space returns to the host only after fstrim + compaction (scripts/dev/wsl-reclaim-restart.sh)"

if [[ -f "$ROOT/scripts/runtime/runtime-log-lib.sh" && "${WEZDECK_SLIM_NO_LOG:-0}" != 1 ]]; then
  # shellcheck disable=SC1091
  source "$ROOT/scripts/runtime/runtime-log-lib.sh"
  runtime_log_info disk "wsl disk slim finished" mode="$(mode)" estimated_kb="$TOTAL_KB" \
    freed_kb="$((APPLY ? freed_kb : 0))" guest_used_bytes="$used_after" reclaim_stale="$RECLAIM_STALE" deps_days="$DEPS_DAYS" || true
fi
