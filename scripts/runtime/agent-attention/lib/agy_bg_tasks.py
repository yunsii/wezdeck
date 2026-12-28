"""Background tasks an agy conversation still waits on, from its transcript.

Agy's Stop hook only says fullyIdle=false, not what is running, so the web
showed a finished turn as a bare 运行中 with nothing named (2026-12-28). The
transcript records each task twice: a tool result with status RUNNING when
it goes to the background, and a [Message] from the task when it ends.

  agy_bg_tasks.py <session_id>   outstanding JSON array [{id, type, summary}]

The relay reads the same rows for the web's detail (native agy_tasks.go).
"""

import json
import os
import re
import subprocess
import sys
import time
from datetime import datetime
from pathlib import Path

STARTED = re.compile(r"^Tool is running as a background task with task id: (?:\S+/)?(task-\d+)$", re.M)
DESCRIPTION = re.compile(r"^Task Description: (.*)$", re.M)
MESSAGE = re.compile(r"^\[Message\] .*?\bsender=(?:\S+/)?(task-\d+) .*?content=(.*)$", re.M)
STILL_RUNNING = "Background command is still running"
TIMER = re.compile(r"^Timer: ((?:\d+[hms] ?)+)")
TIMER_GRACE = 30


def seconds(text):
    unit = {"h": 3600, "m": 60, "s": 1}
    return sum(int(n) * unit[u] for n, u in re.findall(r"(\d+)([hms])", text))


def agy_started():
    """When the agy this hook runs under started (epoch), or 0 if unknown."""
    try:
        pid = str(os.getppid())
        for _ in range(12):
            row = subprocess.run(
                ["ps", "-o", "ppid=,etime=,comm=", "-p", pid],
                capture_output=True, text=True, timeout=2,
            ).stdout.split(None, 2)
            if len(row) < 3:
                return 0
            if row[2].strip().rsplit("/", 1)[-1] == "agy":
                days, _, clock = row[1].rpartition("-")
                total = 0
                for part in clock.split(":"):
                    total = total * 60 + int(part)
                return time.time() - total - int(days or 0) * 86400
            pid = row[0]
    except (OSError, ValueError, subprocess.SubprocessError):
        pass
    return 0


def outstanding(lines, now, since):
    tasks = {}
    for line in lines:
        if "background task with task id" not in line and "[Message]" not in line:
            continue
        try:
            row = json.loads(line)
        except ValueError:
            continue
        content = row.get("content")
        if not isinstance(content, str):
            continue
        if row.get("type") == "SYSTEM_MESSAGE":
            for m in MESSAGE.finditer(content):
                if not m[2].startswith(STILL_RUNNING):
                    tasks.pop(m[1], None)
            continue
        m = STARTED.search(content)
        if row.get("status") != "RUNNING" or not m:
            continue
        try:
            at = datetime.fromisoformat(row["created_at"].replace("Z", "+00:00")).timestamp()
        except (KeyError, ValueError):
            continue
        d = DESCRIPTION.search(content)
        summary = d[1] if d else ""
        timer = TIMER.match(summary)
        tasks[m[1]] = {
            "task": {"id": m[1], "type": "timer" if timer else "shell", "summary": summary[:120]},
            "at": at,
            # a timer cancelled by its condition leaves no message
            "expires": at + seconds(timer[1]) + TIMER_GRACE if timer else None,
        }
    return [
        t["task"] for t in tasks.values()
        # a restarted agy took its old tasks with it (etime is whole seconds)
        if t["at"] >= since - 1 and (t["expires"] is None or now <= t["expires"])
    ]


def main(argv):
    sid = argv[1] if len(argv) > 1 else ""
    rows = []
    if re.fullmatch(r"[A-Za-z0-9_-]+", sid):
        path = Path.home() / ".gemini/antigravity-cli/brain" / sid / ".system_generated/logs/transcript_full.jsonl"
        try:
            with open(path, encoding="utf-8", errors="replace") as f:
                rows = outstanding(f, time.time(), agy_started())
        except OSError:
            pass
    print(json.dumps(rows, ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv)
