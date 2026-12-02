#!/usr/bin/env python3
"""Split the old single rime-commits.jsonl into one file per local day.

Usage: migrate-daily.py <wezterm-runtime/state dir>

Run after the per-day writer is live (install.sh restarts WeaselServer
first): rows are appended to <state>/rime-commits/YYYY-MM-DD.jsonl, so a
commit the new writer adds meanwhile is never overwritten. The old file is
renamed to .migrating before the split and .migrated after; a leftover
.migrating means an interrupted run — check the day files before retrying.
"""

from __future__ import annotations

import json
import sys
from collections import defaultdict
from datetime import datetime
from pathlib import Path


def local_day(ts: str) -> str | None:
    try:
        parsed = datetime.fromisoformat(ts.replace("Z", "+00:00"))
    except ValueError:
        return None
    if parsed.tzinfo is None:
        return None
    return parsed.astimezone().strftime("%Y-%m-%d")


def main(state: Path) -> int:
    legacy = state / "rime-commits.jsonl"
    staging = state / "rime-commits.jsonl.migrating"
    done = state / "rime-commits.jsonl.migrated"
    days_dir = state / "rime-commits"
    if staging.exists():
        print(f"migrate: {staging} left by an interrupted run; check {days_dir} first", file=sys.stderr)
        return 1
    if not legacy.is_file():
        print("migrate: no single-file log; nothing to split")
        return 0
    days_dir.mkdir(parents=True, exist_ok=True)
    legacy.rename(staging)
    by_day: dict[str, list[str]] = defaultdict(list)
    skipped = 0
    with staging.open(encoding="utf-8", errors="replace") as handle:
        for line in handle:
            line = line.rstrip("\n")
            if not line:
                continue
            try:
                day = local_day(str(json.loads(line).get("ts") or ""))
            except (json.JSONDecodeError, AttributeError):
                day = None
            if day is None:
                skipped += 1
                continue
            by_day[day].append(line)
    for day in sorted(by_day):
        with (days_dir / f"{day}.jsonl").open("a", encoding="utf-8", newline="\n") as out:
            out.write("\n".join(by_day[day]) + "\n")
    staging.rename(done)
    rows = sum(len(v) for v in by_day.values())
    print(f"migrate: rows={rows} days={len(by_day)} skipped={skipped} kept={done}")
    return 0


if __name__ == "__main__":
    if len(sys.argv) != 2:
        print(__doc__, file=sys.stderr)
        sys.exit(2)
    sys.exit(main(Path(sys.argv[1])))
