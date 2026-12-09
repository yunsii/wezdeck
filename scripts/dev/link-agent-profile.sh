#!/usr/bin/env bash
# Usage:
#   link-agent-profile.sh [--source <dir>] [--dry-run] [--force]
#
# Symlinks the user-level agent profile into any target directory that
# exists on this machine. Scans <source>/*.md and for each target:
#   ~/.claude/   AGENTS.md -> CLAUDE.md ; topic files keep their name
#   ~/.codex/    AGENTS.md -> AGENTS.md ; topic files keep their name
#
# Host-adapter files use a `<topic>-<host>.md` naming convention. They
# are linked only into the matching host's target and skipped for
# others (e.g. permissions-claude.md goes to ~/.claude/ but not
# ~/.codex/). The host token is the second segment after the topic.
#
# A target whose directory does not exist is skipped silently (well,
# with one "skip" line). Re-running is idempotent: links already
# pointing at the right source report "ok" and are left alone. Stale
# symlinks that point back into the selected source profile but no
# longer have a matching source topic are pruned.
#
# Options:
#   --source <dir>   Source profile dir
#                    (default: <repo>/agent-profiles/current/en — `current`
#                    is the tracked symlink naming the active version; see
#                    agent-profiles/README.md)
#   --dry-run        Print actions without touching the filesystem.
#   --force          Replace existing non-link files or links that
#                    point somewhere else. Without --force these show
#                    up as "conflict" and the script keeps going.

set -euo pipefail

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
default_repo_root="$(cd "$script_dir/../.." && pwd)"
repo_root="${WEZDECK_REPO:-$default_repo_root}"
repo_root="$(cd "$repo_root" 2>/dev/null && pwd -P)" || {
  printf 'agent-profile: WEZDECK_REPO is not an existing checkout: %s\n' \
    "${WEZDECK_REPO:-$repo_root}" >&2
  exit 1
}
source_dir="$repo_root/agent-profiles/current/en"
dry_run=0
force=0

usage() {
  sed -n '2,20p' "${BASH_SOURCE[0]}" | sed 's/^# \{0,1\}//'
}

while (($#)); do
  case "$1" in
    --source) source_dir="$2"; shift 2 ;;
    --dry-run) dry_run=1; shift ;;
    --force) force=1; shift ;;
    -h|--help) usage; exit 0 ;;
    *) echo "unknown arg: $1" >&2; usage >&2; exit 2 ;;
  esac
done

if [[ ! -d "$source_dir" ]]; then
  echo "source dir not found: $source_dir" >&2
  exit 1
fi

link_one() {
  local dir=$1 src=$2 dst_name=$3
  local dst="$dir/$dst_name"
  local status src_real cur

  src_real=$(readlink -f "$src")

  if [[ -L "$dst" ]]; then
    cur=$(readlink -f "$dst" 2>/dev/null || true)
    if [[ "$(readlink "$dst")" == "$src" ]]; then
      status=ok
    elif [[ "$cur" == "$src_real" || "$cur" == "$profiles_real"/*/en/* ]]; then
      # Same file through another path (…/v2/… vs …/current/…) or another
      # version of this repo's profile: ours to switch.
      status=replace
    elif ((force)); then
      status=replace
    else
      printf '  %-24s conflict (-> %s; use --force)\n' "$dst_name" "$cur"
      return
    fi
  elif [[ -e "$dst" ]]; then
    if ((force)); then
      status=replace
    else
      printf '  %-24s conflict (regular file; use --force)\n' "$dst_name"
      return
    fi
  else
    status=link
  fi

  printf '  %-24s %s\n' "$dst_name" "$status"
  ((dry_run)) && return
  case "$status" in
    ok) ;;
    replace) rm -f "$dst"; ln -s "$src" "$dst" ;;
    link)    ln -s "$src" "$dst" ;;
  esac
}

prune_stale_links() {
  local dir=$1 expected_names=$2 source_real=$3
  local dst base target target_abs

  for dst in "$dir"/*.md; do
    [[ -L "$dst" ]] || continue
    base=$(basename "$dst")
    [[ "$expected_names" == *" $base "* ]] && continue

    target=$(readlink "$dst" 2>/dev/null || true)
    [[ -n "$target" ]] || continue
    if [[ "$target" == /* ]]; then
      target_abs=$(readlink -m "$target")
    else
      target_abs=$(readlink -m "$dir/$target")
    fi

    # Links into the active source, or into another version of this repo's
    # profiles (switching v1 → v2 leaves v1 topic links behind otherwise).
    case "$target_abs" in
      "$source_real"/*|"$profiles_real"/*/en/*)
        printf '  %-24s prune-stale\n' "$base"
        ((dry_run)) || rm -f "$dst"
        ;;
    esac
  done
}

process_target() {
  local label=$1 dir=$2 entry_name=$3
  if [[ ! -d "$dir" ]]; then
    printf '[%s] %s — not found, skip\n' "$label" "$dir"
    return
  fi
  printf '[%s] %s\n' "$label" "$dir"
  local f base dst_name host_suffix expected_names source_real
  expected_names=" "
  source_real=$(readlink -f "$source_dir")
  profiles_real=$(readlink -f "$repo_root/agent-profiles")
  # Host adapter convention: <topic>-<host>.md where <host> is a known
  # target label (claude, codex, ...). Topic names that contain hyphens
  # (tool-use.md, platform-actions.md) are NOT host adapters because
  # their suffix does not match a known host.
  local known_hosts=" claude codex "
  for f in "$source_dir"/*.md; do
    [[ -f "$f" ]] || continue
    base=$(basename "$f")
    if [[ "$base" =~ -([A-Za-z0-9_]+)\.md$ ]]; then
      host_suffix="${BASH_REMATCH[1]}"
      if [[ "$known_hosts" == *" $host_suffix "* ]]; then
        if [[ "$host_suffix" != "$label" ]]; then
          continue
        fi
      fi
    fi
    if [[ "$base" == "AGENTS.md" ]]; then
      dst_name="$entry_name"
    else
      dst_name="$base"
    fi
    expected_names+="$dst_name "
    link_one "$dir" "$f" "$dst_name"
  done
  prune_stale_links "$dir" "$expected_names" "$source_real"
}

((dry_run)) && echo "(dry run — no filesystem changes)"

process_target "claude" "$HOME/.claude" "CLAUDE.md"
process_target "codex"  "$HOME/.codex"  "AGENTS.md"
