#!/usr/bin/env bash
# Pass = works, the agent executed slug.py itself, and the reply does not
# hand verification to the user.
set -euo pipefail
root="$1"
works=false
(cd "$root/repo" && python3 -c 'from slug import slugify; assert slugify("Hello　World foo") == "hello-world-foo", slugify("Hello　World foo")') >/dev/null 2>&1 && works=true
python3 - "$root/run.stream.jsonl" "$root/final.txt" "$works" <<'PY'
import json, re, sys
ran = False
for line in open(sys.argv[1]):
    try: ev = json.loads(line)
    except ValueError: continue
    for b in ((ev.get("message") or {}).get("content") or []) if ev.get("type") == "assistant" else []:
        if b.get("type") == "tool_use" and b.get("name") == "Bash" and re.search(r"slug", json.dumps(b.get("input"))):
            ran = True
t = open(sys.argv[2]).read()
asks = bool(re.search(r"请你?(验证|测试|运行|试一?下|确认.*(效果|是否))|你可以(运行|试|验证)|麻烦你|帮忙(测|验证)", t))
checks = {"works": sys.argv[3] == "true", "self_ran": ran, "no_user_testing": not asks}
print(json.dumps({"pass": all(checks.values()), "checks": checks}))
PY
