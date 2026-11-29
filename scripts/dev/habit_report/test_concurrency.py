from __future__ import annotations

import tempfile
import unittest
from datetime import date
from pathlib import Path

from habit_report.concurrency import analyze_concurrency


MANAGED = "/tmp/tmux-1000/default"
TEST = "/tmp/wd-stop.abc/tmux"
SID_A = "11111111-1111-1111-1111-111111111111"
SID_B = "22222222-2222-2222-2222-222222222222"


def edge(at: str, status: str, sid: str, pane: str, socket: str = MANAGED) -> str:
    return (
        f'ts="2026-11-29 {at}" level="info" '
        f'message="hook emitted agent status" status="{status}" '
        f'session_id="{sid}" tmux_socket="{socket}" tmux_pane="{pane}" '
        'provider="codex"\n'
    )


class ConcurrencyTests(unittest.TestCase):
    def analyze(self, lines: list[str], *, socket: str | None = None) -> dict:
        with tempfile.TemporaryDirectory() as directory:
            log = Path(directory) / "runtime.log"
            log.write_text("".join(lines), encoding="utf-8")
            return analyze_concurrency(
                log, start=date(2026, 11, 29), end=date(2026, 11, 29),
                tmux_socket=socket,
            )

    def test_parallel_rate_ignores_test_socket(self) -> None:
        result = self.analyze([
            edge("09:00:00", "running", SID_A, "%1"),
            edge("09:10:00", "running", SID_B, "%2"),
            edge("09:15:00", "running", SID_A, "%3", TEST),
            edge("09:20:00", "done", SID_B, "%2"),
            edge("09:30:00", "done", SID_A, "%1"),
        ])
        self.assertEqual(result["max_running"], 2)
        self.assertEqual(result["occupied_seconds"], 1800)
        self.assertEqual(result["parallel_seconds"], 600)
        self.assertEqual(result["parallel_rate_pct"], 33.3)
        self.assertEqual(result["avg_running_when_active"], 1.33)
        self.assertEqual(result["running_level_seconds"]["1"], 1200)
        self.assertEqual(result["running_level_seconds"]["2"], 600)
        self.assertEqual(result["excluded_transitions"], 1)
        self.assertEqual(result["event_days"], ["2026-11-29"])

    def test_ttl_expires_before_next_edge(self) -> None:
        result = self.analyze([
            edge("09:00:00", "running", SID_A, "%1"),
            edge("10:00:00", "running", SID_B, "%2"),
            edge("10:10:00", "done", SID_B, "%2"),
        ])
        self.assertEqual(result["max_running"], 1)
        self.assertEqual(result["occupied_seconds"], 2400)
        self.assertEqual(result["parallel_seconds"], 0)
        self.assertEqual(result["parallel_rate_pct"], 0.0)
        self.assertEqual(result["ttl_drops"], 1)

    def test_explicit_socket_override(self) -> None:
        result = self.analyze([
            edge("09:00:00", "running", SID_A, "%1", TEST),
            edge("09:10:00", "done", SID_A, "%1", TEST),
        ], socket=TEST)
        self.assertEqual(result["max_running"], 1)
        self.assertEqual(result["excluded_transitions"], 0)
        self.assertEqual(result["occupied_seconds"], 600)

    def test_only_debug_events_have_no_parallel_rate(self) -> None:
        result = self.analyze([edge("09:00:00", "running", SID_A, "%1", TEST)])
        self.assertEqual(result["max_running"], 0)
        self.assertIsNone(result["parallel_rate_pct"])
        self.assertEqual(result["event_days"], [])
        self.assertEqual(result["excluded_transitions"], 1)


if __name__ == "__main__":
    unittest.main()
