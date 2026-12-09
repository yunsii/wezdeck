#!/usr/bin/env python3
"""Summarise profile-eval results.jsonl into a Markdown scorecard.

One row per (case, profile): pass k/n, median turns / cost / output tokens /
wall seconds, plus which checks failed. Stdlib only.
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


def main(path):
    rows = [json.loads(l) for l in open(path) if l.strip()]
    groups = OrderedDict()
    for r in rows:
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
    print("\n".join(out))


if __name__ == "__main__":
    main(sys.argv[1])
