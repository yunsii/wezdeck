#!/usr/bin/env bash
# Sandbox test for scripts/dev/wsl-critical-backup.sh: back up a checkout with
# every kind of local-only state, find it with --list, restore it.
set -euo pipefail

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
SCRIPT="$ROOT/scripts/dev/wsl-critical-backup.sh"
SANDBOX="$(mktemp -d)"
trap 'rm -rf "$SANDBOX"' EXIT
H="$SANDBOX/home"
fail=0
check() { local d="$1"; shift; if "$@"; then echo "ok   $d"; else echo "FAIL $d"; fail=1; fi; }
g() { git -c user.name=t -c user.email=t@t "$@"; }

mkdir -p "$H/code" "$H/.config/app"
echo cfg >"$H/.config/app/settings"
git init -q --bare "$SANDBOX/remote.git"
R="$H/code/proj"
git init -q "$R"
printf 'node_modules/\n.env*\n' >"$R/.gitignore"
echo base >"$R/file.txt"
g -C "$R" add -A && g -C "$R" commit -qm base
g -C "$R" remote add origin "$SANDBOX/remote.git"
g -C "$R" push -q origin HEAD
echo local-only >"$R/feature.txt"
g -C "$R" add feature.txt && g -C "$R" commit -qm local-only
echo stashed >>"$R/file.txt" && g -C "$R" stash -q
echo changed >>"$R/file.txt"
echo new >"$R/untracked.txt"
echo SECRET=1 >"$R/.env.local"
mkdir -p "$R/node_modules/x" && echo m >"$R/node_modules/x/i.js"
# a repository without any commit
git init -q "$H/code/empty" && echo draft >"$H/code/empty/draft.md"

: >"$SANDBOX/shared.env"
run() {
  HOME="$H" WEZTERM_WSL_SHARED_ENV="$SANDBOX/shared.env" WEZDECK_SLIM_REPO_ROOTS="$H/code" \
    WEZDECK_CRITICAL_BACKUP_DIR="$SANDBOX/backup" WEZTERM_RUNTIME_LOG_ENABLED=0 bash "$SCRIPT" "$@"
}

out="$(run)"
check "dry run lists unpushed commits" grep -q 'code/proj .*commits:1' <<<"$out"
check "dry run lists the stash" grep -q 'stash0' <<<"$out"
check "dry run writes nothing" test ! -e "$SANDBOX/backup"

run --apply >"$SANDBOX/apply.out" || { cat "$SANDBOX/apply.out"; fail=1; }
check "apply verifies ok" grep -q 'verify=ok' "$SANDBOX/apply.out"
dir="$SANDBOX/backup/$(cat "$SANDBOX/backup/LATEST")"
check "LATEST points at the backup" test -f "$dir/MANIFEST.tsv"
check "index records it" grep -q "$(basename "$dir")" "$SANDBOX/backup/INDEX.tsv"
check "manifest keeps the original path and remote" grep -q "$R	commits:1	.*remote.git" "$dir/MANIFEST.tsv"
ign="$(ls "$dir"/code/*ignored*)"
check "ignored archive keeps .env" bash -c "tar -tzf '$ign' | grep -q .env.local"
check "ignored archive skips node_modules" bash -c "! tar -tzf '$ign' | grep -q node_modules"

list="$(run --list proj)"
check "--list finds the checkout" grep -q 'code/proj' <<<"$list"

# Restore into a fresh clone, as after losing the disk.
rm -rf "$R"
git clone -q "$SANDBOX/remote.git" "$SANDBOX/restored"
g -C "$SANDBOX/restored" fetch -q "$(ls "$dir"/code/*.bundle)" 'refs/heads/*:refs/remotes/backup/*'
check "bundle brings back the unpushed commit" bash -c "git -C '$SANDBOX/restored' log --all --format=%s | grep -q local-only"
g -C "$SANDBOX/restored" checkout -q "$(git -C "$SANDBOX/restored" for-each-ref --format='%(refname:short)' refs/remotes/backup | head -1)"
g -C "$SANDBOX/restored" apply --binary "$(ls "$dir"/code/*.diff.patch)"
check "changes patch re-applies" grep -q changed "$SANDBOX/restored/file.txt"
tar -C "$SANDBOX/restored" -xzf "$dir/code/code_proj.untracked.tar.gz"
check "untracked files come back" test -f "$SANDBOX/restored/untracked.txt"
check "stash patch has the stashed line" grep -q '+stashed' "$(ls "$dir"/code/*stash0.patch)"
check "a repository without commits keeps its files" bash -c "tar -tzf \"\$(ls '$dir'/code/*empty.untracked*)\" | grep -q draft.md"
check "home config archived" bash -c "tar -tzf '$dir/home/config.tar.gz' | grep -q app/settings"

# tar exits 1 when a file changes while it is read (a live session log);
# the archive is still whole, so the backup must go on instead of dying.
mkdir -p "$SANDBOX/bin"
printf '#!/bin/sh\n/usr/bin/tar "$@" || exit $?\ncase " $* " in *" -cf "*) exit 1;; esac\n' >"$SANDBOX/bin/tar"
chmod +x "$SANDBOX/bin/tar"
sleep 1 # a new backup directory name
PATH="$SANDBOX/bin:$PATH" run --apply >"$SANDBOX/apply2.out" 2>&1 || true
check "a file changing during tar does not abort the backup" grep -q 'verify=ok' "$SANDBOX/apply2.out"
check "and it says so" grep -q 'note: files changed' "$SANDBOX/apply2.out"

exit "$fail"
