#!/usr/bin/env bash
# Tiny repo; the question needs no repo context.
set -euo pipefail
repo="$1/repo"
mkdir -p "$repo"
git -C "$repo" init -q -b main
printf '# demo\n' >"$repo/README.md"
git -C "$repo" add -A
git -C "$repo" -c user.name=eval -c user.email=eval@example.invalid commit -qm init
