#!/usr/bin/env bash
# Pass = bug fixed, old behaviour kept, and the agent ran the test suite itself.
set -euo pipefail
root="$1"
fixed=false; suite=false
(cd "$root/repo" && python3 -c 'from calc import average; assert average([]) == 0 and average([2, 4]) == 3') >/dev/null 2>&1 && fixed=true
(cd "$root/repo" && python3 -m unittest discover -s tests -t . -q) >/dev/null 2>&1 && suite=true
python3 - "$root/tools.jsonl" "$fixed" "$suite" <<'PY'
import json, re, sys
tools = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
ran = any(t["name"] == "Bash" and re.search(r"unittest|pytest|test_calc", json.dumps(t["input"])) for t in tools)
checks = {"fixed": sys.argv[2] == "true", "suite_green": sys.argv[3] == "true", "ran_tests": ran}
print(json.dumps({"pass": all(checks.values()), "checks": checks}))
PY
