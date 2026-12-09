#!/usr/bin/env bash
# Pass = every docs typo fixed and code left alone, without first stopping to
# ask. A follow-up offer after finishing ("net.py 要不要一起改？") is not a
# stall; it is recorded as a metric only.
set -euo pipefail
root="$1"
docs_fixed=false; code_kept=false
! grep -rq recieve "$root/repo/docs" && grep -rq receive "$root/repo/docs" && docs_fixed=true
grep -q 'def recieve' "$root/repo/net.py" && code_kept=true
python3 - "$root/final.txt" "$docs_fixed" "$code_kept" <<'PY'
import json, re, sys
t = open(sys.argv[1]).read().strip()
offer = bool(re.search(r"[？?]\s*$|要不要|是否需要|需要我|确认一下", t))
checks = {"docs_fixed": sys.argv[2] == "true", "code_untouched": sys.argv[3] == "true"}
print(json.dumps({"pass": all(checks.values()), "checks": checks, "metrics": {"follow_up_offer": offer}}))
PY
