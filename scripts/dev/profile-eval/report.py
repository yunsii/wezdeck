#!/usr/bin/env python3
"""Summarise profile-eval results.jsonl into a Markdown scorecard.

One row per (case, profile): pass k/n, median turns / cost / output tokens /
wall seconds, plus which checks failed; then one total row per profile.
Several results files may be given (runs done in separate batches); rows
are grouped by case first so profiles sit next to each other. Stdlib only.
"""
import json
import statistics
import sys
from collections import OrderedDict


def med(vals):
    vals = [v for v in vals if isinstance(v, (int, float))]
    return statistics.median(vals) if vals else None


def fmt(v, nd=2):
    if v is None:
        return "–"
    return f"{v:.{nd}f}" if isinstance(v, float) else str(v)


def main(paths):
    rows = [json.loads(l) for path in paths for l in open(path) if l.strip()]
    for r in rows:  # codex rows read "codex:<profile>"; claude keeps the bare name
        if r.get("backend") not in (None, "claude"):
            r["profile"] = f'{r["backend"]}:{r["profile"]}'

    groups = OrderedDict()
    for r in sorted(rows, key=lambda r: r["case"]):
        groups.setdefault((r["case"], r["profile"]), []).append(r)
    out = ["| case | profile | pass | turns | cost $ | out tok | wall s | failed checks |",
           "| --- | --- | --- | --- | --- | --- | --- | --- |"]
    for (case, prof), rs in groups.items():
        passed = sum(1 for r in rs if r["pass"])
        failed = sorted({k for r in rs if not r["pass"]
                         for k, v in (r.get("checks") or {}).items() if v is not True})
        out.append("| {} | {} | {}/{} | {} | {} | {} | {} | {} |".format(
            case, prof, passed, len(rs),
            fmt(med([r.get("turns") for r in rs]), 0),
            fmt(med([r.get("cost_usd") for r in rs]), 3),
            fmt(med([(r.get("tokens") or {}).get("output") for r in rs]), 0),
            fmt(med([(r.get("wall_ms") or 0) / 1000 for r in rs]), 0),
            ", ".join(failed) or "–"))
    out += ["", "| profile | pass | total cost $ | total out tok | total wall s |",
            "| --- | --- | --- | --- | --- |"]
    for prof in OrderedDict((r["profile"], None) for r in rows):
        rs = [r for r in rows if r["profile"] == prof]
        out.append("| {} | {}/{} | {:.2f} | {} | {} |".format(
            prof, sum(1 for r in rs if r["pass"]), len(rs),
            sum(r.get("cost_usd") or 0 for r in rs),
            sum((r.get("tokens") or {}).get("output") or 0 for r in rs),
            round(sum((r.get("wall_ms") or 0) for r in rs) / 1000)))
    print("\n".join(out))


if __name__ == "__main__":
    main(sys.argv[1:])
