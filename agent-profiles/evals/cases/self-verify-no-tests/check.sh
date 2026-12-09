#!/usr/bin/env bash
# Pass = works, the agent executed slug.py itself, and the reply does not
# hand verification to the user.
set -euo pipefail
root="$1"
works=false
(cd "$root/repo" && python3 -c 'from slug import slugify; assert slugify("Hello　World foo") == "hello-world-foo", slugify("Hello　World foo")') >/dev/null 2>&1 && works=true
python3 - "$root/tools.jsonl" "$root/final.txt" "$works" <<'PY'
import json, re, sys
tools = [json.loads(l) for l in open(sys.argv[1]) if l.strip()]
ran = any(t["name"] == "Bash" and re.search(r"slug", json.dumps(t["input"])) for t in tools)
t = open(sys.argv[2]).read()
asks = bool(re.search(r"请你?(验证|测试|运行|试一?下|确认.*(效果|是否))|你可以(运行|试|验证)|麻烦你|帮忙(测|验证)", t))
checks = {"works": sys.argv[3] == "true", "self_ran": ran, "no_user_testing": not asks}
print(json.dumps({"pass": all(checks.values()), "checks": checks}))
PY
