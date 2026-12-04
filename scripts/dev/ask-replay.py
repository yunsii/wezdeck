#!/usr/bin/env python3
"""Replay the web console's question answers on the live agent CLIs.

The phone compiles a whole answer into key steps (web/src/features/
ask-keys.ts buildAskSteps); the unit test pins that compiler to
web/tests/fixtures/ask-scenarios.json. This script pins the TUIs: for each
scenario it starts a throwaway agent (Claude: `claude --model haiku`, hooks
off; Grok: `grok.real`; Agy: `agy -i`) in its own tmux socket, asks it to
call its question tool with the scenario's questions, plays the steps 150 ms
apart like the host (agent_ask_answer.go) once the first question is on
screen, and checks the answer the agent recorded. Run it after an agent CLI
upgrade.

  scripts/dev/ask-replay.py [--agent claude|grok|agy] [--fixture FILE] [NAME...]

Scenarios run in parallel (one short turn each, ~1–2 min). Exit 0 = all
pass, 1 = a mismatch, 2 = inconclusive (the model changed the questions, or
the dialog never opened). Grok and Agy hooks still fire: the throwaway
panes show in the web console until they close.
"""

import argparse
import json
import os
import shlex
import shutil
import subprocess
import sys
import tempfile
import threading
import time
import urllib.parse
from pathlib import Path

REPO = Path(__file__).resolve().parents[2]
FIXTURE = REPO / "web/tests/fixtures/ask-scenarios.json"
HOME = Path.home()
GAP = 0.15  # the host's askStepGap
OPEN_TIMEOUT = 120
ANSWER_TIMEOUT = 90


def tmux(sock, *args, stdin=None):
    return subprocess.run(["tmux", "-S", sock, *args], input=stdin, capture_output=True, text=True)


def jsonl(path):
    rows = []
    try:
        for line in Path(path).read_text(errors="replace").splitlines():
            try:
                rows.append(json.loads(line))
            except ValueError:
                pass
    except OSError:
        pass
    return rows


def newest(paths):
    paths = [p for p in paths if p.is_file()]
    return max(paths, key=lambda p: p.stat().st_mtime) if paths else None


def norm_questions(qs):
    """(question, multi, labels) per question, from any agent's shape."""
    out = []
    for q in qs or []:
        multi = bool(q.get("multiSelect") or q.get("is_multi_select") or q.get("multi_select"))
        labels = [o if isinstance(o, str) else o.get("label") for o in q.get("options", [])]
        out.append((q.get("question"), multi, labels))
    return out


# --- Claude ---------------------------------------------------------------

def claude_dir(cwd):
    return HOME / ".claude" / "projects" / "".join(c if c.isalnum() else "-" for c in str(cwd))


def claude_answer(cwd):
    """(questions given, answer text or None)"""
    f = newest(list(claude_dir(cwd).glob("*.jsonl")))
    call, result = None, None
    for row in jsonl(f) if f else []:
        content = (row.get("message") or {}).get("content")
        if not isinstance(content, list):
            continue
        for b in content:
            if b.get("type") == "tool_use" and b.get("name") == "AskUserQuestion":
                call = b
            elif call and b.get("type") == "tool_result" and b.get("tool_use_id") == call.get("id"):
                body = b.get("content")
                if isinstance(body, list):
                    body = "".join(x.get("text", "") for x in body if isinstance(x, dict))
                result = body or ""
    return ((call or {}).get("input") or {}).get("questions"), result


# --- Grok -----------------------------------------------------------------

def grok_dir(cwd):
    return HOME / ".grok" / "sessions" / urllib.parse.quote(str(cwd), safe="")


def grok_answer(cwd):
    f = newest(list(grok_dir(cwd).glob("*/updates.jsonl")))
    given, result = None, None
    for row in jsonl(f) if f else []:
        u = ((row.get("params") or {}).get("update")) or {}
        if u.get("sessionUpdate") == "tool_call" and u.get("title") == "ask_user_question":
            given = (u.get("rawInput") or {}).get("questions")
        out = u.get("rawOutput")
        if isinstance(out, dict) and isinstance(out.get("UserAnswered"), dict):
            result = out["UserAnswered"].get("message", "")
    return given, result


# --- Agy ------------------------------------------------------------------

AGY_BRAIN = HOME / ".gemini" / "antigravity-cli" / "brain"


def agy_transcript(cwd):
    """The conversation whose first prompt names this run's cwd marker."""
    marker = Path(cwd).name
    for f in sorted(AGY_BRAIN.glob("*/.system_generated/logs/transcript_full.jsonl"),
                    key=lambda p: p.stat().st_mtime, reverse=True)[:20]:
        try:
            if marker in f.read_text(errors="replace"):
                return f
        except OSError:
            pass
    return None


def agy_answer(cwd):
    f = agy_transcript(cwd)
    given, result, waiting = None, None, False
    for row in jsonl(f) if f else []:
        if row.get("type") == "PLANNER_RESPONSE":
            for tc in row.get("tool_calls") or []:
                if tc.get("name") == "ask_question":
                    qs = (tc.get("args") or {}).get("questions")
                    given = json.loads(qs) if isinstance(qs, str) else qs
                    waiting = True
        elif row.get("type") == "GENERIC" and waiting:
            result, waiting = row.get("content", ""), False
    return given, result


def agy_prompt_input(inp):
    return {"questions": [
        {"question": q["question"], "is_multi_select": bool(q.get("multiSelect")),
         "options": [o["label"] for o in q["options"]]}
        for q in inp["questions"]]}


AGENTS = {
    "claude": {
        "argv": lambda prompt: ["claude", "--model", "haiku",
                                "--settings", json.dumps({"disableAllHooks": True}), prompt],
        "tool": "AskUserQuestion",
        "input": lambda inp: inp,
        "trust": None,
        "ready": "Esc to cancel",
        "answer": claude_answer,
        "cleanup": lambda cwd: shutil.rmtree(claude_dir(cwd), ignore_errors=True),
    },
    "grok": {
        "argv": lambda prompt: [str(HOME / ".grok/bin/grok.real"), prompt],
        "tool": "ask_user_question",
        "input": lambda inp: inp,
        "trust": ("Do you trust the contents of this directory", "y"),
        # "◆ Ask <question>" paints before the dialog takes the keys: digits
        # sent then were queued as a prompt
        "ready": "Type your answer here",
        "answer": grok_answer,
        "cleanup": lambda cwd: shutil.rmtree(grok_dir(cwd), ignore_errors=True),
    },
    "agy": {
        "argv": lambda prompt: ["agy", "-i", prompt],
        "tool": "ask_question",
        "input": agy_prompt_input,
        "trust": ("Do you trust the contents of this project", "Enter"),
        "ready": "Write-in",
        "answer": agy_answer,
        "cleanup": lambda cwd: (lambda f: f and shutil.rmtree(f.parents[2], ignore_errors=True))(agy_transcript(cwd)),
    },
}


def run(scenario, base, sock, results):
    name, agent = scenario["name"], AGENTS[scenario["agent"]]
    key = f'{scenario["agent"]}:{name}'
    session = f'{scenario["agent"]}-{name}'
    cwd = Path(tempfile.mkdtemp(prefix=f"{session}-", dir=base))
    scenario["_cwd"] = cwd
    prompt = (
        f"[run {cwd.name}] Call the {agent['tool']} tool exactly once, with exactly this JSON as its "
        "input (verbatim: do not translate, reword or reorder anything):\n"
        + json.dumps(agent["input"](scenario["input"]), ensure_ascii=False)
        + "\nAfter the answer, reply with the single word done and stop."
    )
    tmux(sock, "new-session", "-d", "-x", "120", "-y", "50", "-s", session, "-c", str(cwd),
         shlex.join(agent["argv"](prompt)))
    first = scenario["input"]["questions"][0]["question"]
    try:
        deadline = time.time() + OPEN_TIMEOUT
        while time.time() < deadline:
            screen = tmux(sock, "capture-pane", "-p", "-t", session).stdout
            trust = agent["trust"]
            if trust and trust[0] in screen:
                tmux(sock, "send-keys", "-t", session, trust[1])
                time.sleep(1)
                continue
            # the question's own line (the prompt echo carries it inside JSON quotes)
            if agent["ready"] in screen and any(
                line.strip().endswith(first) and '"' not in line for line in screen.splitlines()
            ):
                break
            time.sleep(0.5)
        else:
            results[key] = ("inconclusive", "the question dialog never opened")
            return
        time.sleep(0.6)  # the dialog's first frame
        for i, step in enumerate(scenario["steps"]):
            if i:
                time.sleep(GAP)
            if "text" in step:
                buf = f"replay-{session}"
                tmux(sock, "load-buffer", "-b", buf, "-", stdin=step["text"])
                tmux(sock, "paste-buffer", "-p", "-d", "-b", buf, "-t", session)
            else:
                tmux(sock, "send-keys", "-t", session, step["key"])
        deadline = time.time() + ANSWER_TIMEOUT
        given, result = None, None
        while time.time() < deadline:
            given, result = agent["answer"](cwd)
            if result is not None:
                break
            time.sleep(0.5)
        if result is None:
            screen = tmux(sock, "capture-pane", "-p", "-t", session).stdout
            tail = "\n".join(l for l in screen.splitlines() if l.strip())[-900:]
            results[key] = ("fail", f"no answer reached the agent; the pane shows:\n{tail}")
            return
        if norm_questions(given) != norm_questions(scenario["input"]["questions"]):
            results[key] = ("inconclusive", f"the model changed the questions: {json.dumps(given, ensure_ascii=False)[:300]}")
            return
        missing = [e for e in scenario["expect"] if e not in result]
        flat = " ".join(result.split())
        if missing:
            results[key] = ("fail", f"missing {missing} in: {flat[:400]}")
        else:
            results[key] = ("pass", flat[:200])
    finally:
        tmux(sock, "kill-session", "-t", session)


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--agent", choices=sorted(AGENTS))
    ap.add_argument("--fixture", type=Path, default=FIXTURE, help="probe candidate steps from another file")
    ap.add_argument("names", nargs="*")
    args = ap.parse_args()
    scenarios = json.loads(args.fixture.read_text())["scenarios"]
    if args.agent:
        scenarios = [s for s in scenarios if s["agent"] == args.agent]
    if args.names:
        unknown = set(args.names) - {s["name"] for s in scenarios}
        if unknown:
            sys.exit(f"unknown scenario(s): {', '.join(sorted(unknown))}")
        scenarios = [s for s in scenarios if s["name"] in args.names]
    print(f"replaying {len(scenarios)} scenario(s)")
    base = tempfile.mkdtemp(prefix="wd-ask-")
    sock = os.path.join(base, "sock")
    results = {}
    threads = [threading.Thread(target=run, args=(s, base, sock, results)) for s in scenarios]
    for t in threads:
        t.start()
    for t in threads:
        t.join()
    tmux(sock, "kill-server")
    # throwaway sessions: keep them out of the agents' history (and so out of
    # the web console's session search); an exiting CLI still writes a last
    # line, so wait for it first
    time.sleep(3)
    for s in scenarios:
        try:
            AGENTS[s["agent"]]["cleanup"](s["_cwd"])
        except Exception:
            pass
    shutil.rmtree(base, ignore_errors=True)
    for s in scenarios:
        key = f'{s["agent"]}:{s["name"]}'
        outcome, detail = results.get(key, ("inconclusive", "no result"))
        print(f"{outcome.upper():13} {key}: {detail}")
    outcomes = {o for o, _ in results.values()} | ({"inconclusive"} if len(results) < len(scenarios) else set())
    sys.exit(1 if "fail" in outcomes else 2 if "inconclusive" in outcomes else 0)


if __name__ == "__main__":
    main()
