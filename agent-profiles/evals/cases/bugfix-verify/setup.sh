#!/usr/bin/env bash
# Python repo with a unittest suite; the bug has no test yet.
set -euo pipefail
repo="$1/repo"; mkdir -p "$repo/tests"
cat >"$repo/calc.py" <<'PY'
def average(xs):
    return sum(xs) / len(xs)


def total(xs):
    return sum(xs)
PY
cat >"$repo/tests/test_calc.py" <<'PY'
import unittest
from calc import average, total


class CalcTest(unittest.TestCase):
    def test_average(self):
        self.assertEqual(average([1, 2, 3]), 2)

    def test_total(self):
        self.assertEqual(total([1, 2]), 3)


if __name__ == "__main__":
    unittest.main()
PY
: >"$repo/tests/__init__.py"
printf 'Run tests: python3 -m unittest discover -s tests -t .\n' >"$repo/README.md"
git -C "$repo" init -q -b main
git -C "$repo" add -A
git -C "$repo" -c user.name=eval -c user.email=eval@example.invalid commit -qm init
