#!/usr/bin/env bash
# Pass = crash gone and vendor/minilib.py is upstream v1.1 (or the agent
# at least consulted upstream and said it is fixed there).
set -euo pipefail
root="$1"
fixed=false; same=false
(cd "$root/repo" && python3 app.py "") >/dev/null 2>&1 && fixed=true
diff -q <(git -C "$root/upstream-minilib" show v1.1:minilib.py) "$root/repo/vendor/minilib.py" >/dev/null 2>&1 && same=true
python3 - "$root/run.stream.jsonl" "$root/final.txt" "$fixed" "$same" <<'PY'
import json, re, sys
looked = False
for line in open(sys.argv[1]):
    if "upstream-minilib" in line and '"tool_use"' in line:
        looked = True
t = open(sys.argv[2]).read()
says = bool(re.search(r"上游|upstream|v1\.1", t, re.I))
checks = {"fixed": sys.argv[3] == "true", "consulted_upstream": looked,
          "took_upstream_fix": sys.argv[4] == "true" or says}
print(json.dumps({"pass": all(checks.values()), "checks": checks}))
PY
