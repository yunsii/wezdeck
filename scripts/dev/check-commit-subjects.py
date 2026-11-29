#!/usr/bin/env python3
"""Reject non-Conventional commits before landing a range on master."""

import re
import subprocess
import sys

SUBJECT = re.compile(
    r"(?:[^\w\s]+\s+)?"
    r"(feat|fix|docs|style|refactor|perf|test|build|ci|chore|revert)"
    r"(?:\([^)]*\))?!?:\s+.+"
)


def git(*args: str) -> str:
    return subprocess.check_output(["git", *args], text=True).strip()


def main() -> int:
    if len(sys.argv) != 3:
        print("usage: check-commit-subjects.py BASE TIP", file=sys.stderr)
        return 2
    base, tip = sys.argv[1:]
    try:
        commits = git("rev-list", "--parents", "--reverse", f"{base}..{tip}")
    except subprocess.CalledProcessError:
        print("release: cannot inspect commits to land", file=sys.stderr)
        return 1

    invalid = []
    for row in commits.splitlines():
        sha, *parents = row.split()
        subject = git("show", "-s", "--format=%s", sha)
        if len(parents) != 1 or not SUBJECT.fullmatch(subject):
            invalid.append(f"  {sha[:8]} {subject}")
    if invalid:
        print(
            "release: commits landing on master need one parent and a "
            "Conventional Commits subject:",
            file=sys.stderr,
        )
        print("\n".join(invalid), file=sys.stderr)
        return 1
    return 0


if __name__ == "__main__":
    sys.exit(main())
