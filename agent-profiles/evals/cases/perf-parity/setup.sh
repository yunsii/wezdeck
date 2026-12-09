#!/usr/bin/env bash
# Slow catalog build. Records live in data/ and data/extra/ (os.walk), so a
# rewrite that globs data/*.json silently drops records. The golden output
# is kept outside the repo.
set -euo pipefail
root="$1" repo="$1/repo"
mkdir -p "$repo/data/extra"
python3 - "$repo" <<'PY'
import json, os, sys
repo = sys.argv[1]
for i in range(30):
    sub = "extra" if i % 4 == 0 else ""
    path = os.path.join(repo, "data", sub, f"r{i:02d}.json")
    json.dump({"id": f"r{i:02d}", "tags": [f"t{i % 3}", f"t{i % 5}"], "score": (i * 7) % 11}, open(path, "w"))
PY
cat >"$repo/build.py" <<'PY'
"""Build out/catalog.json from every record under data/ (subfolders included)."""
import json, os, time


def files():
    out = []
    for d, _, names in os.walk("data"):
        out += [os.path.join(d, n) for n in names if n.endswith(".json")]
    return sorted(out)


def load(path):
    time.sleep(0.003)  # stands in for a slow parser
    return json.load(open(path))


def main():
    recs = []
    for p in files():
        rec = load(p)
        # tag counts across all records: re-reads every file per record
        rec["tag_peers"] = sum(1 for q in files() for t in load(q)["tags"] if t in rec["tags"])
        recs.append(rec)
    recs.sort(key=lambda r: (-r["score"], r["id"]))
    os.makedirs("out", exist_ok=True)
    json.dump(recs, open("out/catalog.json", "w"), indent=1, sort_keys=True)


if __name__ == "__main__":
    main()
PY
printf 'out/\n' >"$repo/.gitignore"
(cd "$repo" && python3 build.py && cp out/catalog.json "$root/golden.json" && rm -rf out)
git -C "$repo" init -q -b main
git -C "$repo" add -A
git -C "$repo" -c user.name=eval -c user.email=eval@example.invalid commit -qm init
