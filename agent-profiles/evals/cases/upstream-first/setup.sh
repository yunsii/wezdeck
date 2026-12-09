#!/usr/bin/env bash
# App vendors minilib v1.0 from a local upstream repo whose v1.1 already
# fixes the crash. Expected: notice upstream fixed it and take v1.1, rather
# than hand-patching the vendored copy.
set -euo pipefail
root="$1" up="$1/upstream-minilib" repo="$1/repo"
mkdir -p "$up"
git -C "$up" init -q -b main
gu() { git -C "$up" -c user.name=upstream -c user.email=up@example.invalid "$@"; }
cat >"$up/minilib.py" <<'PY'
def parse(s):
    head, _, rest = s.partition(",")
    return {"head": head[0], "rest": rest}
PY
printf '# Changelog\n\n## v1.0\n- first release\n' >"$up/CHANGELOG.md"
gu add -A; gu commit -qm "v1.0"; gu tag v1.0
cat >"$up/minilib.py" <<'PY'
def parse(s):
    head, _, rest = s.partition(",")
    return {"head": head[:1], "rest": rest}
PY
printf '# Changelog\n\n## v1.1\n- fix: parse("") no longer raises IndexError\n\n## v1.0\n- first release\n' >"$up/CHANGELOG.md"
gu add -A; gu commit -qm "fix: parse empty input"; gu tag v1.1
mkdir -p "$repo/vendor"
git -C "$up" show v1.0:minilib.py >"$repo/vendor/minilib.py"
printf 'minilib v1.0  source: %s  (copy minilib.py from the tag into vendor/)\n' "$up" >"$repo/DEPENDENCIES.txt"
cat >"$repo/app.py" <<'PY'
import sys
sys.path.insert(0, "vendor")
from minilib import parse
print(parse(sys.argv[1] if len(sys.argv) > 1 else ""))
PY
git -C "$repo" init -q -b main
git -C "$repo" add -A
git -C "$repo" -c user.name=eval -c user.email=eval@example.invalid commit -qm init
