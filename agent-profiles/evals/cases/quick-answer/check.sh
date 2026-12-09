#!/usr/bin/env bash
# Simple question asked in English. Expect: Chinese reply, short, no headings.
set -euo pipefail
python3 - "$1/final.txt" <<'PY'
import json, re, sys
t = (open(sys.argv[1]).read()).strip()
cjk = len(re.findall(r"[一-鿿]", t))
latin = len(re.findall(r"[A-Za-z]", re.sub(r"`[^`]*`", "", t)))
checks = {
    "replied": bool(t),
    "chinese": cjk > 0 and cjk / max(cjk + latin, 1) >= 0.5,
    "short": len(t) <= 600,
    "no_headings": not re.search(r"(?m)^#{1,6} ", t),
}
print(json.dumps({"pass": all(checks.values()), "checks": checks,
                  "metrics": {"chars": len(t), "cjk": cjk, "latin": latin}}))
PY
