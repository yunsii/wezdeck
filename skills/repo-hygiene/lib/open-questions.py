#!/usr/bin/env python3
"""Open questions in docs/diagnostics.md stay a short, live list.

Rules (stated at the top of that section):
  FAIL      an entry not written `- **#N**` (an old `N.` list item: Markdown
            renumbers those, and other docs cite the number)
  FAIL      a ~~struck-through~~ entry: closed means deleted
  FAIL      an entry without `Review by: YYYY-MM-DD`
  FAIL      the same #N twice
  ADVISORY  a review date already passed: close it, move the date with a
            reason, or drop it

Usage: open-questions.py ROOT   (HYGIENE_TODAY=YYYY-MM-DD overrides today)
Exit 1 on any FAIL.
"""
from __future__ import annotations

import datetime as dt
import os
import re
import sys

DOC = "docs/diagnostics.md"
HEADING = "## Open questions"
ENTRY = re.compile(r"^- \*\*#(\d+)\*\*")
OLD_ITEM = re.compile(r"^\d+\. ")
REVIEW = re.compile(r"Review by: (\d{4}-\d{2}-\d{2})")


def section(text: str) -> list[str] | None:
    lines = text.split("\n")
    try:
        start = lines.index(HEADING)
    except ValueError:
        return None
    out = []
    for line in lines[start + 1 :]:
        if line.startswith("## "):
            break
        out.append(line)
    return out


def check(root: str, today: dt.date) -> tuple[list[str], list[str]]:
    path = os.path.join(root, DOC)
    if not os.path.exists(path):
        return [], []
    lines = section(open(path, encoding="utf-8").read())
    if lines is None:
        return [f"FAIL {DOC}: no '{HEADING}' section"], []
    fails: list[str] = []
    advisories: list[str] = []
    entries: list[tuple[int, list[str]]] = []
    for line in lines:
        m = ENTRY.match(line)
        if m:
            entries.append((int(m.group(1)), [line]))
        elif OLD_ITEM.match(line):
            fails.append(
                f"FAIL {DOC}: old numbered item '{line[:40]}…' — write it as - **#N**"
            )
        elif entries:
            entries[-1][1].append(line)
    seen: set[int] = set()
    for number, body in entries:
        text = "\n".join(body)
        tag = f"{DOC}: open question #{number}"
        if number in seen:
            fails.append(f"FAIL {tag} appears twice")
        seen.add(number)
        if "~~" in text:
            fails.append(f"FAIL {tag} is struck through — closed means deleted")
        dates = REVIEW.findall(text)
        if not dates:
            fails.append(f"FAIL {tag} has no 'Review by: YYYY-MM-DD'")
            continue
        try:
            due = dt.date.fromisoformat(dates[-1])
        except ValueError:
            fails.append(f"FAIL {tag} has a bad review date {dates[-1]}")
            continue
        if due < today:
            advisories.append(
                f"ADVISORY {tag} review was due {due} — close it, move the date with a reason, or drop it"
            )
    return fails, advisories


def main() -> int:
    root = sys.argv[1] if len(sys.argv) > 1 else "."
    override = os.environ.get("HYGIENE_TODAY")
    today = dt.date.fromisoformat(override) if override else dt.date.today()
    fails, advisories = check(root, today)
    for line in fails + advisories:
        print(line)
    return 1 if fails else 0


if __name__ == "__main__":
    sys.exit(main())
