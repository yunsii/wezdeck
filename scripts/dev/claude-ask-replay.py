#!/usr/bin/env python3
"""Replay the web console's Claude AskUserQuestion answers on a live Claude Code.

The phone compiles a whole answer into key steps (web/src/features/
claude-ask-keys.ts buildClaudeAskSteps); the unit test pins that compiler to
web/tests/fixtures/claude-ask-scenarios.json. This script pins the TUI: for
each scenario it starts a throwaway `claude --model haiku` in its own tmux
socket (hooks off, so nothing reaches attention.json or the web console),
asks it to call AskUserQuestion with the scenario's input, plays the steps
150 ms apart like the host (agent_claude_ask_answer.go) once the first
question is on screen, and checks the tool_result Claude wrote (the
transcript only gets the tool_use line once the question is answered). Run it after a Claude Code upgrade.

  scripts/dev/claude-ask-replay.py [NAME...]   # default: every scenario

Each scenario is one short haiku turn; they run in parallel (~1 min).
Exit 0 = all pass, 1 = a mismatch, 2 = inconclusive (the model changed the
input, or the dialog never opened).
"""

import json
import os
import shutil
import shlex
import subprocess
import sys
import tempfile
import threading
import time
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
FIXTURE = REPO / "web/tests/fixtures/claude-ask-scenarios.json"
GAP = 0.15  # the host's askStepGap
OPEN_TIMEOUT = 90
ANSWER_TIMEOUT = 60


def tmux(sock, *args, stdin=None):
    return subprocess.run(
        ["tmux", "-S", sock, *args],
        input=stdin,
        capture_output=True,
        text=True,
    )


def transcript_rows(cwd):
    """Rows of the newest transcript Claude wrote for this cwd."""
    projects = Path.home() / ".claude" / "projects"
    mangled = "".join(c if c.isalnum() else "-" for c in str(cwd))
    files = sorted(
        (projects / mangled).glob("*.jsonl"), key=lambda p: p.stat().st_mtime
    )
    if not files:
        return []
    rows = []
    for line in files[-1].read_text(errors="replace").splitlines():
        try:
            rows.append(json.loads(line))
        except ValueError:
            pass
    return rows


def ask_call(rows):
    """(tool_use input, tool_result text or None) of the AskUserQuestion call."""
    call, result = None, None
    for row in rows:
        content = (row.get("message") or {}).get("content")
        if not isinstance(content, list):
            continue
        for block in content:
            if block.get("type") == "tool_use" and block.get("name") == "AskUserQuestion":
                call = block
            elif call and block.get("type") == "tool_result" and block.get("tool_use_id") == call.get("id"):
                body = block.get("content")
                if isinstance(body, list):
                    body = "".join(b.get("text", "") for b in body if isinstance(b, dict))
                result = body or ""
    return (call or {}).get("input"), result


def same_questions(want, got):
    if not isinstance(got, dict):
        return False
    norm = lambda qs: [
        (q.get("question"), bool(q.get("multiSelect")), [o.get("label") for o in q.get("options", [])])
        for q in qs
    ]
    return norm(want["questions"]) == norm(got.get("questions", []))


def run(scenario, sock, results):
    name = scenario["name"]
    cwd = Path(tempfile.mkdtemp(prefix=f"ask-{name}-", dir=os.path.dirname(sock)))
    prompt = (
        "Call the AskUserQuestion tool exactly once, with exactly this JSON as its input "
        "(verbatim: do not translate, reword or reorder anything):\n"
        + json.dumps(scenario["input"], ensure_ascii=False)
        + "\nAfter the answer, reply with the single word done and stop."
    )
    cmd = [
        "claude", "--model", "haiku",
        "--settings", json.dumps({"disableAllHooks": True}),
        prompt,
    ]
    tmux(sock, "new-session", "-d", "-x", "120", "-y", "50", "-s", name, "-c", str(cwd),
         shlex.join(cmd))
    try:
        first_question = scenario["input"]["questions"][0]["question"]
        deadline = time.time() + OPEN_TIMEOUT
        while time.time() < deadline:
            screen = tmux(sock, "capture-pane", "-p", "-t", name).stdout
            # the transcript gets the tool_use line only after the answer,
            # so the screen says when the dialog is up
            if "Esc to cancel" in screen and first_question in screen:
                break
            time.sleep(0.5)
        else:
            results[name] = ("inconclusive", "the question dialog never opened")
            return
        time.sleep(0.5)  # the dialog's first frame
        for i, step in enumerate(scenario["steps"]):
            if i:
                time.sleep(GAP)
            if "text" in step:
                buf = f"replay-{name}"
                tmux(sock, "load-buffer", "-b", buf, "-", stdin=step["text"])
                tmux(sock, "paste-buffer", "-p", "-d", "-b", buf, "-t", name)
            else:
                tmux(sock, "send-keys", "-t", name, step["key"])
        deadline = time.time() + ANSWER_TIMEOUT
        given, result = None, None
        while time.time() < deadline:
            given, result = ask_call(transcript_rows(cwd))
            if result is not None:
                break
            time.sleep(0.5)
        if result is None:
            screen = tmux(sock, "capture-pane", "-p", "-t", name).stdout
            tail = "\n".join(l for l in screen.splitlines() if l.strip())[-900:]
            results[name] = ("fail", f"no answer reached Claude; the pane shows:\n{tail}")
            return
        if not same_questions(scenario["input"], given):
            results[name] = ("inconclusive", f"the model changed the input: {json.dumps(given, ensure_ascii=False)[:300]}")
            return
        missing = [e for e in scenario["expect"] if e not in result]
        if missing:
            results[name] = ("fail", f"missing {missing} in: {result[:400]}")
        else:
            results[name] = ("pass", result.split(". Read the answers")[0][:200])
    finally:
        tmux(sock, "kill-session", "-t", name)


def main(argv):
    scenarios = json.loads(FIXTURE.read_text())["scenarios"]
    if argv:
        unknown = set(argv) - {s["name"] for s in scenarios}
        if unknown:
            sys.exit(f"unknown scenario(s): {', '.join(sorted(unknown))}")
        scenarios = [s for s in scenarios if s["name"] in argv]
    version = subprocess.run(["claude", "--version"], capture_output=True, text=True).stdout.strip()
    print(f"claude {version}: replaying {len(scenarios)} scenario(s)")
    base = tempfile.mkdtemp(prefix="wd-ask-")
    sock = os.path.join(base, "sock")
    results = {}
    threads = [threading.Thread(target=run, args=(s, sock, results)) for s in scenarios]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    tmux(sock, "kill-server")
    # throwaway sessions: keep them out of ~/.claude/projects (and so out of
    # the web console's session search); an exiting claude still writes a
    # last line, so wait for it first
    time.sleep(2)
    for cwd in Path(base).glob("ask-*"):
        mangled = "".join(c if c.isalnum() else "-" for c in str(cwd))
        shutil.rmtree(Path.home() / ".claude" / "projects" / mangled, ignore_errors=True)
    shutil.rmtree(base, ignore_errors=True)
    for s in scenarios:
        outcome, detail = results.get(s["name"], ("inconclusive", "no result"))
        print(f"{outcome.upper():13} {s['name']}: {detail}")
    outcomes = {o for o, _ in results.values()} | (
        {"inconclusive"} if len(results) < len(scenarios) else set()
    )
    sys.exit(1 if "fail" in outcomes else 2 if "inconclusive" in outcomes else 0)

if __name__ == "__main__":
    main(sys.argv[1:])
