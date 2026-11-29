from __future__ import annotations

import json
import os
import tempfile
import unittest
from datetime import date, datetime, timezone
from pathlib import Path

from habit_report.providers.codex import collect


STAMP = "2026-11-29T10:00:00Z"
SESSION_ID = "12345678-1234-1234-1234-123456789abc"


def rollout(root: Path, rows: list[dict], name: str = "rollout-test.jsonl") -> None:
    path = root / "2026/11/29" / name
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(
        "\n".join(json.dumps(row, ensure_ascii=False) for row in rows) + "\n",
        encoding="utf-8",
    )
    modified = datetime(2026, 11, 29, 10, tzinfo=timezone.utc).timestamp()
    os.utime(path, (modified, modified))


def row(kind: str, payload: dict) -> dict:
    return {"timestamp": STAMP, "type": kind, "payload": payload}


class CodexProviderTests(unittest.TestCase):
    def test_modern_user_feed_excludes_injected_parts_and_counts_outer_tool(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            rollout(root, [
                row("session_meta", {"id": SESSION_ID}),
                row("response_item", {
                    "type": "message", "role": "user",
                    "content": [
                        {"type": "input_text", "text": "agent instructions"},
                        {"type": "input_text", "text": "修复问题"},
                    ],
                    "internal_chat_message_metadata_passthrough": {
                        "content_item_kinds": ["agents_md.instructions", "user.text"],
                        "content_item_metadata": [
                            {"provenance": {"type": "agents_md"}},
                            {"provenance": {"type": "user"}},
                        ],
                    },
                }),
                row("response_item", {
                    "type": "message", "role": "user",
                    "content": [{"type": "input_text",
                                 "text": "The following is the Codex agent history..."}],
                    "internal_chat_message_metadata_passthrough": {
                        "content_item_kinds": ["user.text"],
                    },
                }),
                row("response_item", {
                    "type": "custom_tool_call", "name": "exec",
                    "input": "await tools.exec_command({cmd: 'git status'})",
                }),
                row("event_msg", {"type": "token_count", "info": {
                    "last_token_usage": {"input_tokens": 10, "output_tokens": 5}
                }}),
            ])
            result = collect(
                start=date(2026, 11, 29), end=date(2026, 11, 29), root=root
            ).to_dict()
            self.assertEqual(result["files_scanned"], 1)
            self.assertEqual(result["sessions_scanned"], 1)
            self.assertEqual(result["session"]["user_turns"], 1)
            self.assertEqual(result["session"]["user_chars"], 4)
            self.assertEqual(result["tools"], {"exec": 1})
            self.assertEqual(result["session"]["tool_route"], {"other": 1})
            self.assertEqual(result["cli"], {})
            self.assertEqual(result["usage"]["output_tokens"], 5)

    def test_legacy_feed_remains_and_mixed_rows_are_not_double_counted(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            base = [
                row("session_meta", {"id": SESSION_ID}),
                row("event_msg", {"type": "user_message", "message": "旧请求"}),
            ]
            rollout(root, base)
            legacy = collect(
                start=date(2026, 11, 29), end=date(2026, 11, 29), root=root
            ).to_dict()
            self.assertEqual(legacy["session"]["user_turns"], 1)
            self.assertEqual(legacy["sessions_scanned"], 1)

            rollout(root, base + [row("response_item", {
                "type": "message", "role": "user",
                "content": [{"type": "input_text", "text": "新请求"}],
                "internal_chat_message_metadata_passthrough": {
                    "content_item_kinds": ["user.text"],
                },
            })])
            mixed = collect(
                start=date(2026, 11, 29), end=date(2026, 11, 29), root=root
            ).to_dict()
            self.assertEqual(mixed["session"]["user_turns"], 1)
            self.assertEqual(mixed["session"]["user_chars"], 3)

    def test_noninteractive_prompt_is_injected_and_usage_sessions_are_distinct(self) -> None:
        with tempfile.TemporaryDirectory() as directory:
            root = Path(directory)
            rows = [
                row("session_meta", {"id": SESSION_ID, "source": "exec"}),
                row("response_item", {
                    "type": "message", "role": "user",
                    "content": [{"type": "input_text", "text": "automated task"}],
                    "internal_chat_message_metadata_passthrough": {
                        "content_item_kinds": ["user.text"],
                    },
                }),
                row("event_msg", {"type": "token_count", "info": {
                    "last_token_usage": {"input_tokens": 10, "output_tokens": 5}
                }}),
            ]
            rollout(root, rows)
            rollout(root, rows, "rollout-second.jsonl")
            result = collect(
                start=date(2026, 11, 29), end=date(2026, 11, 29), root=root
            ).to_dict()
            self.assertEqual(result["files_scanned"], 2)
            self.assertEqual(result["sessions_scanned"], 1)
            self.assertEqual(result["session"]["user_turns"], 0)
            self.assertEqual(result["session"]["injected"]["harness_role"]["msgs"], 2)
            self.assertEqual(result["usage"]["sessions_with_usage"], 1)
            self.assertEqual(result["usage"]["output_tokens"], 10)


if __name__ == "__main__":
    unittest.main()
