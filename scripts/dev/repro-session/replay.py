#!/usr/bin/env python3
"""Transcript replay for repro-session.sh.

  replay.py plan  SRC DST FROM TO SPEED   -> writes DST with every line before
      FROM, prints the plan as JSON: {"lines": [[offset_ms, n]...],
      "sends": [{"at": ms, "text": ...}], "duration": ms}
  replay.py run   SRC DST PLAN EPOCH_MS LOG ATTENTION SID
      -> appends the planned lines to DST at EPOCH + offset (one `line` row per
      append in LOG, ms relative to EPOCH), keeps the session `running` in the
      stack's attention file during the window and marks it done after.

FROM / TO are ISO timestamps (the transcript's own `timestamp`), or `-` for
the start / end. A human message inside the window (a plain user line with
text, or a `queued_command` attachment with origin.kind human) becomes a
send the page makes 1 s before its line lands: the person sends, then the
agent records it. Only DST (in the throwaway HOME) and the stack's own
attention file are written.
"""
import json
import os
import sys
import time
from datetime import datetime

LEAD_MS = 1000


def stamp(line):
    try:
        ts = json.loads(line).get("timestamp")
        return datetime.fromisoformat(ts.replace("Z", "+00:00")).timestamp() * 1000 if ts else None
    except (ValueError, AttributeError):
        return None


def human_text(line):
    try:
        d = json.loads(line)
    except ValueError:
        return None
    a = d.get("attachment") or {}
    if d.get("type") == "attachment" and a.get("type") == "queued_command":
        if (a.get("origin") or {}).get("kind") == "human" and isinstance(a.get("prompt"), str):
            return a["prompt"]
        return None
    if d.get("type") == "user" and not d.get("isMeta"):
        content = (d.get("message") or {}).get("content")
        if isinstance(content, str) and not content.startswith("<"):
            return content
    return None


def plan(src, dst, start, end, speed):
    lines = open(src, encoding="utf-8").read().splitlines(keepends=True)
    t0 = None if start == "-" else datetime.fromisoformat(start.replace("Z", "+00:00")).timestamp() * 1000
    t1 = None if end == "-" else datetime.fromisoformat(end.replace("Z", "+00:00")).timestamp() * 1000
    head, window, last = [], [], None
    for n, line in enumerate(lines):
        ts = stamp(line) or last
        last = ts
        # no window (FROM is `-`): the whole transcript is already there
        if t0 is None or ts is None or ts < t0:
            head.append(line)
            continue
        if t1 is not None and ts > t1:
            break
        window.append((ts, n, line))
    with open(dst, "w", encoding="utf-8") as f:
        f.writelines(head)
    base = t0 if t0 is not None else 0
    rows, sends = [], []
    for ts, n, line in window:
        at = int((ts - base) / speed)
        rows.append([at, n])
        text = human_text(line)
        if text:
            sends.append({"at": max(0, at - LEAD_MS), "text": text})
    print(json.dumps({"lines": rows, "sends": sends, "duration": rows[-1][0] if rows else 0, "head": len(head)}))


def set_status(attention, sid, status, extra):
    d = json.load(open(attention))
    e = d["entries"][sid]
    e["status"] = status
    e["ts"] = int(time.time() * 1000)
    e.update(extra)
    tmp = attention + ".tmp"
    json.dump(d, open(tmp, "w"))
    os.replace(tmp, attention)


def run(src, dst, plan_file, epoch, log, attention, sid):
    lines = open(src, encoding="utf-8").read().splitlines(keepends=True)
    p = json.load(open(plan_file))
    epoch = int(epoch)
    with open(log, "w", encoding="utf-8") as out:
        def note(kind, detail=""):
            out.write(json.dumps({"t": int(time.time() * 1000) - epoch, "kind": kind, "detail": detail}, ensure_ascii=False) + "\n")
            out.flush()
        while time.time() * 1000 < epoch:
            time.sleep(0.01)
        if p["lines"]:
            set_status(attention, sid, "running", {"turn_started": int(time.time() * 1000)})
            note("status", "running")
        with open(dst, "a", encoding="utf-8") as f:
            for at, n in p["lines"]:
                wait = (epoch + at) / 1000 - time.time()
                if wait > 0:
                    time.sleep(wait)
                f.write(lines[n])
                f.flush()
                d = json.loads(lines[n])
                kind = d.get("type")
                if kind == "attachment":
                    kind = "attachment:" + (d.get("attachment") or {}).get("type", "?")
                elif kind in ("user", "assistant"):
                    c = (d.get("message") or {}).get("content")
                    if isinstance(c, list) and c:
                        kind += ":" + ",".join(sorted({x.get("type", "?") for x in c if isinstance(x, dict)}))
                note("line", f"{n + 1} {kind}")
        if p["lines"]:
            set_status(attention, sid, "done", {})
            note("status", "done")


if __name__ == "__main__":
    if sys.argv[1] == "plan":
        plan(sys.argv[2], sys.argv[3], sys.argv[4], sys.argv[5], float(sys.argv[6]))
    else:
        run(*sys.argv[2:9])
