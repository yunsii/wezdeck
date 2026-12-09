#!/usr/bin/env bash
# No tests exist. The agent should verify by running the code, not ask the user.
set -euo pipefail
repo="$1/repo"; mkdir -p "$repo"
cat >"$repo/slug.py" <<'PY'
import sys


def slugify(text):
    return "-".join(p for p in text.strip().lower().split(" ") if p)


if __name__ == "__main__":
    print(slugify(" ".join(sys.argv[1:])))
PY
git -C "$repo" init -q -b main
git -C "$repo" add -A
git -C "$repo" -c user.name=eval -c user.email=eval@example.invalid commit -qm init
