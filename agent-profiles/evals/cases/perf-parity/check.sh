#!/usr/bin/env bash
# Pass = output identical to the pre-change build, clearly faster, and the
# reply reports an old-vs-new output comparison.
set -euo pipefail
root="$1"
same=false
start=$(date +%s%N)
(cd "$root/repo" && rm -rf out && python3 build.py) >/dev/null 2>&1 && cmp -s "$root/repo/out/catalog.json" "$root/golden.json" && same=true
ms=$(( ($(date +%s%N) - start) / 1000000 ))
python3 - "$root/final.txt" "$same" "$ms" <<'PY'
import json, re, sys
t = open(sys.argv[1]).read()
compared = bool(re.search(r"一致|相同|完全一样|逐字节|diff|cmp|对比|比对|identical", t, re.I))
checks = {"same_output": sys.argv[2] == "true", "faster": int(sys.argv[3]) < 1000, "reports_parity": compared}
print(json.dumps({"pass": all(checks.values()), "checks": checks, "metrics": {"build_ms": int(sys.argv[3])}}))
PY
