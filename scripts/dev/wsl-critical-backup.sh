#!/usr/bin/env bash
# Back up what exists only on this WSL guest, before a risky disk operation
# or before discarding stale work: everything a fresh distro plus `git clone`
# could not bring back.
#
#   code   per checkout under WEZDECK_SLIM_REPO_ROOTS (primaries and their
#          linked worktrees): commits no remote has (git bundle), each stash
#          (binary patch incl. untracked), uncommitted changes (binary patch),
#          untracked files, and git-ignored entries outside the regenerable
#          allowlist of wsl-disk-slim (.env*, local config, data) up to
#          WEZDECK_CRITICAL_IGNORED_MAX_MB each (default 50); bigger ones are
#          generated output far more often than data, so they are listed as
#          skipped for review instead
#   home   ~/.config ~/.ssh ~/.gnupg ~/.claude ~/.codex ~/.grok ~/.local/state,
#          shell/git/tmux dotfiles, /etc/wsl.conf, the crontab, plus
#          WEZDECK_CRITICAL_EXTRA_PATHS (space-separated, machine-local)
#
# Default is a dry run listing each item and its size. --apply writes
# <dest>/critical-<time>/ with one tar.zst (or tar.gz) per item, MANIFEST.tsv
# (original path, remote, HEAD, file) and SHA256SUMS, reads every archive
# back, then appends <dest>/INDEX.tsv and points <dest>/LATEST at it.
# --list [substring] searches every backup's manifest and prints how to
# restore each match. <dest> defaults to WEZDECK_CRITICAL_BACKUP_DIR; it and
# the roots come from the environment or wezterm-x/local/shared.env.
#
# Usage:
#   scripts/dev/wsl-critical-backup.sh                 # dry run
#   scripts/dev/wsl-critical-backup.sh --apply
#   scripts/dev/wsl-critical-backup.sh --list coco-oa
# Docs: docs/host-disk.md#critical-backup
set -euo pipefail
trap 'rc=$?; ((rc == 141)) || echo "wsl-critical-backup: failed at line $LINENO" >&2' ERR # 141: reader closed the pipe

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
# shellcheck disable=SC1091
source "$ROOT/scripts/runtime/wsl-distro-config-lib.sh"
key() { wsl_distro_config_key "$1" 2>/dev/null || true; }

APPLY=0
LIST=0
QUERY=""
DEST="$(key WEZDECK_CRITICAL_BACKUP_DIR)"
while [[ $# -gt 0 ]]; do
  case "$1" in
    --apply) APPLY=1 ;;
    --list) LIST=1; [[ "${2:-}" != -* && -n "${2:-}" ]] && { QUERY="$2"; shift; } ;;
    --dest) DEST="${2:?}"; shift ;;
    -h | --help) sed -n '2,24p' "$0" | sed 's/^# \{0,1\}//'; exit 0 ;;
    *) printf 'unknown option: %s\n' "$1" >&2; exit 64 ;;
  esac
  shift
done
[[ -n "$DEST" ]] || { echo 'set WEZDECK_CRITICAL_BACKUP_DIR or pass --dest' >&2; exit 64; }

if ((LIST)); then
  [[ -f "$DEST/INDEX.tsv" ]] || { echo "no backups indexed under $DEST"; exit 1; }
  column -t -s $'\t' "$DEST/INDEX.tsv"
  echo
  # Newest first, so the first hit for a path is its latest copy.
  tail -n +2 "$DEST/INDEX.tsv" | sort -r | while IFS=$'\t' read -r _ dir _; do
    [[ -f "$DEST/$dir/MANIFEST.tsv" ]] || continue
    tail -n +2 "$DEST/$dir/MANIFEST.tsv" | while IFS=$'\t' read -r item kind bytes file remote head; do
      [[ -z "$QUERY" || "$item" == *"$QUERY"* ]] || continue
      [[ -n "$file" ]] || continue
      f="$DEST/$dir/$file"
      case "$kind" in
        commits:*) how="git clone ${remote:-<remote>} && git fetch '$f' 'refs/heads/*:refs/heads/*'" ;;
        stash* | changes) how="git -C <checkout of $head> apply --binary '$f'" ;;
        *)
          # home items were packed relative to $HOME, checkout files to the checkout
          into="$item"; [[ "$kind" == home ]] && into="${item%/*}"
          if [[ "$f" == *.zst ]]; then how="zstd -dc '$f' | tar -C '$into' -xf -"; else how="tar -C '$into' -xzf '$f'"; fi
          ;;
      esac
      printf '%s  %-10s %s\n    %s\n' "$dir" "$kind" "$item" "$how"
    done
  done
  exit 0
fi

REPO_ROOTS="$(key WEZDECK_SLIM_REPO_ROOTS)"
EXTRA_PATHS="$(key WEZDECK_CRITICAL_EXTRA_PATHS)"
IGNORED_MAX_MB="$(key WEZDECK_CRITICAL_IGNORED_MAX_MB)"
IGNORED_MAX=$(( ${IGNORED_MAX_MB:-50} * 1048576 ))
# Same allowlist as wsl-disk-slim's deps step: these regenerate, all other
# ignored files are kept.
ALLOW=" node_modules .next .turbo .cache .vite .nuxt .output .svelte-kit .parcel-cache coverage dist storybook-static __pycache__ .pytest_cache "
HOME_ITEMS=(.config .ssh .gnupg .claude .codex .grok .local/state
  .gitconfig .zshrc .zshenv .zprofile .bashrc .bash_profile .profile .tmux.conf)

if command -v zstd >/dev/null; then COMPRESS=(zstd -q -T0 -3); EXT=tar.zst; TEST=(zstd -q -t)
else COMPRESS=(gzip -1); EXT=tar.gz; TEST=(gzip -t); fi

OUT=""
if ((APPLY)); then
  OUT="$DEST/critical-$(date +%Y%m%dT%H%M%S)"
  mkdir -p "$OUT/code" "$OUT/home"
  printf 'item\tkind\tbytes\tfile\tremote\thead\n' >"$OUT/MANIFEST.tsv"
fi
TOTAL=0
human() { numfmt --to=iec --suffix=B "$1"; }
CUR_REMOTE=""
CUR_HEAD=""
row() { # row <item> <kind> <bytes> [file]
  TOTAL=$((TOTAL + $3))
  printf '  %-58s %-10s %8s\n' "${1#"$HOME"/}" "$2" "$(human "$3")"
  ((APPLY)) && printf '%s\t%s\t%s\t%s\t%s\t%s\n' "$1" "$2" "$3" "${4#"$OUT"/}" "$CUR_REMOTE" "$CUR_HEAD" >>"$OUT/MANIFEST.tsv"
  return 0
}
# tar a NUL-separated list of paths relative to <dir> into <file>
pack() { # pack <dir> <file>  (paths on stdin)
  local s
  set +e
  tar -C "$1" --null -T - -cf - 2>/dev/null | "${COMPRESS[@]}" >"$2"
  s=("${PIPESTATUS[@]}")
  set -e
  ((s[1] == 0)) || return 1
  # GNU tar exits 1 when a file changed while it was read (a live session
  # log, say): the archive is complete, with that file as it was read.
  ((s[0] == 1)) && echo "  note: files changed while packing ${2##*/}; kept as read" >&2
  ((s[0] <= 1))
}
size_of() { # size_of <dir>  (NUL paths on stdin) -> bytes
  (cd "$1" && du -scb --files0-from=- 2>/dev/null | tail -1 | cut -f1) || echo 0
}

checkouts() {
  local root r
  for root in $REPO_ROOTS; do
    for r in "$root"/*/; do
      [[ -d "$r.git" ]] || continue
      git -C "$r" worktree list --porcelain | sed -n 's/^worktree //p'
    done
  done | sort -u
}

backup_checkout() {
  local w="$1" slug primary=0 n i bytes f list
  slug="$(printf '%s' "${w#"$HOME"/}" | tr '/ ' '__')"
  [[ -d "$w/.git" ]] && primary=1
  f="$OUT/code/$slug"
  CUR_REMOTE="$(git -C "$w" remote get-url origin 2>/dev/null || true)"
  CUR_HEAD="$(git -C "$w" rev-parse -q --verify HEAD 2>/dev/null || true)"

  # Commits no remote has. A primary carries every local branch (its
  # worktrees' branches too); a worktree adds its HEAD when detached.
  local revs=()
  if ((primary)); then revs=(--branches); else
    git -C "$w" symbolic-ref -q HEAD >/dev/null || revs=(HEAD)
  fi
  if ((${#revs[@]})); then
    n=$(git -C "$w" rev-list --count "${revs[@]}" --not --remotes 2>/dev/null || echo 0)
    if ((n > 0)); then
      if ((APPLY)); then
        git -C "$w" bundle create -q "$f.bundle" "${revs[@]}" --not --remotes 2>/dev/null
        row "$w" "commits:$n" "$(stat -c %s "$f.bundle")" "$f.bundle"
      else
        row "$w" "commits:$n" 0
      fi
    fi
  fi

  if ((primary)); then
    n=$(git -C "$w" stash list 2>/dev/null | wc -l)
    for ((i = 0; i < n; i++)); do
      if ((APPLY)); then
        git -C "$w" stash show -p --binary --include-untracked "stash@{$i}" >"$f.stash$i.patch" 2>/dev/null || true
        row "$w" "stash$i" "$(stat -c %s "$f.stash$i.patch")" "$f.stash$i.patch"
      else
        bytes=$(git -C "$w" stash show -p --binary --include-untracked "stash@{$i}" 2>/dev/null | wc -c)
        row "$w" "stash$i" "$bytes"
      fi
    done
  fi

  # A repository with no commit yet has only untracked files (packed below).
  if [[ -n "$CUR_HEAD" ]] && ! git -C "$w" diff --quiet HEAD 2>/dev/null; then
    if ((APPLY)); then
      git -C "$w" diff --binary HEAD >"$f.diff.patch"
      row "$w" changes "$(stat -c %s "$f.diff.patch")" "$f.diff.patch"
    else
      row "$w" changes "$(git -C "$w" diff --binary HEAD | wc -c)"
    fi
  fi

  list="$(git -C "$w" ls-files -o --exclude-standard -z 2>/dev/null | tr '\0' '\n')"
  if [[ -n "$list" ]]; then
    bytes=$(tr '\n' '\0' <<<"$list" | size_of "$w")
    ((APPLY)) && tr '\n' '\0' <<<"$list" | pack "$w" "$f.untracked.$EXT"
    row "$w" untracked "$bytes" "${APPLY:+$f.untracked.$EXT}"
  fi

  list=""
  local p s
  while IFS= read -r p; do
    p="${p%/}"
    [[ "$ALLOW" != *" ${p##*/} "* ]] || continue
    s=$(printf '%s\0' "$p" | size_of "$w")
    if ((s > IGNORED_MAX)); then
      printf '  %-58s %-10s %8s  (over %sMB, not backed up)\n' "${w#"$HOME"/}/$p" skipped "$(human "$s")" "${IGNORED_MAX_MB:-50}"
      continue
    fi
    list+="$p"$'\n'
  done < <(git -C "$w" ls-files -o -i --exclude-standard --directory 2>/dev/null)
  list="${list%$'\n'}"
  if [[ -n "$list" ]]; then
    bytes=$(tr '\n' '\0' <<<"$list" | size_of "$w")
    ((APPLY)) && tr '\n' '\0' <<<"$list" | pack "$w" "$f.ignored.$EXT"
    row "$w" ignored "$bytes" "${APPLY:+$f.ignored.$EXT}"
  fi
  return 0
}

echo "== code (${REPO_ROOTS:-no WEZDECK_SLIM_REPO_ROOTS set})"
while IFS= read -r w; do [[ -d "$w" ]] && backup_checkout "$w"; done < <(checkouts)

CUR_REMOTE=""
CUR_HEAD=""
echo "== home"
items=()
for p in "${HOME_ITEMS[@]}"; do [[ -e "$HOME/$p" ]] && items+=("$p"); done
for p in $EXTRA_PATHS; do p="${p#"$HOME"/}"; [[ -e "$HOME/$p" ]] && items+=("$p"); done
for p in "${items[@]}"; do
  f="$OUT/home/$(tr '/' '_' <<<"${p#.}").$EXT"
  bytes=$(printf '%s\0' "$p" | size_of "$HOME")
  ((APPLY)) && printf '%s\0' "$p" | pack "$HOME" "$f"
  row "$HOME/$p" home "$bytes" "${APPLY:+$f}"
done
if ((APPLY)); then
  cp /etc/wsl.conf "$OUT/home/etc_wsl.conf" 2>/dev/null || true
  crontab -l >"$OUT/home/crontab.txt" 2>/dev/null || true
fi

printf '\nsource_total=%s mode=%s\n' "$(human "$TOTAL")" "$( ((APPLY)) && echo apply || echo dry-run)"
((APPLY)) || exit 0

# Integrity: hash everything, then read every archive and bundle back.
(cd "$OUT" && find . -type f ! -name SHA256SUMS -print0 | sort -z | xargs -0 sha256sum >SHA256SUMS)
bad=0
while IFS= read -r -d '' f; do
  case "$f" in
    *.bundle) git bundle verify -q "$f" >/dev/null 2>&1 || git bundle list-heads "$f" >/dev/null 2>&1 || { echo "BAD $f"; bad=1; } ;;
    *."$EXT") "${TEST[@]}" "$f" || { echo "BAD $f"; bad=1; } ;;
  esac
done < <(find "$OUT" -type f \( -name '*.bundle' -o -name "*.$EXT" \) -print0)
(cd "$OUT" && sha256sum -c --quiet SHA256SUMS) || bad=1
[[ -f "$DEST/INDEX.tsv" ]] || printf 'time\tdir\tsource_bytes\tverify\n' >"$DEST/INDEX.tsv"
printf '%s\t%s\t%s\t%s\n' "$(date -Is)" "${OUT##*/}" "$TOTAL" "$( ((bad)) && echo failed || echo ok)" >>"$DEST/INDEX.tsv"
((bad)) || printf '%s\n' "${OUT##*/}" >"$DEST/LATEST"
printf 'written=%s files=%s verify=%s dir=%s\n' "$(du -sh "$OUT" | cut -f1)" \
  "$(find "$OUT" -type f | wc -l)" "$( ((bad)) && echo FAILED || echo ok)" "$OUT"
if [[ -f "$ROOT/scripts/runtime/runtime-log-lib.sh" ]]; then
  # shellcheck disable=SC1091
  source "$ROOT/scripts/runtime/runtime-log-lib.sh"
  runtime_log_info disk "critical backup written" source_bytes="$TOTAL" verify="$( ((bad)) && echo failed || echo ok)" || true
fi
exit "$bad"
