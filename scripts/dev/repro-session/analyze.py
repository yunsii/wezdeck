#!/usr/bin/env python3
"""Read a repro-session run (OUT/run.log: `F` frames, `E` page events;
OUT/replay.log: host-side events) and report what a person would see jump:

  jump        the scroll lands near the end in one frame from far above
              (gap > 300 -> < 40) without a swipe in that frame window
  dip         the thread gets shorter, then grows back within 2 s by about
              the same height (a row that goes and comes back: a flash)
  gone        a pending bubble disappears with no user message carrying
              its text in the same frame (neither on screen)
  fade        a pending bubble or user message drops in opacity and comes
              back (it blinks)
  bob         the bottom row (a pending bubble, or a user message right
              above the turn line) moves > 8 px on screen and comes back
              within 1 s while the scroll stays at the end (it jolts while
              nothing was scrolled; rows growing below a message are not it)
  pop         a pending bubble becomes its message with the opacity jumping
              (> 0.2 in one frame) instead of easing
  swap        a pending bubble becomes its message somewhere else (> 8 px
              away): the message lands low, clipped, and slides into place

Prints findings and the frames around each event, writes OUT/summary.json.
Exit 0 = nothing found, 1 = findings.
Frame: [ms, scrollTop, gap, scrollHeight, drawn, pending[], users[], turn]
  pending: [text16, top, height, opacity]; users: [msg, text16, top, height, opacity]
  turn: [top, height, text24] of the turn line under the thread
"""
import json
import os
import sys

out = sys.argv[1]
frames, events = [], []
for line in open(os.path.join(out, "run.log"), encoding="utf-8", errors="replace"):
    if line.startswith("F "):
        frames.append(json.loads(line[2:]))
    elif line.startswith("E "):
        events.append(json.loads(line[2:]) | {"side": "page"})
replay = os.path.join(out, "replay.log")
if os.path.exists(replay):
    for line in open(replay, encoding="utf-8"):
        if line.strip():
            events.append(json.loads(line) | {"side": "host"})
events.sort(key=lambda e: e["t"])

findings = []
for a, b in zip(frames, frames[1:]):
    if a[2] > 300 and b[2] < 40:
        findings.append({"kind": "jump", "t": b[0], "from_gap": a[2], "to_gap": b[2]})
for i, (a, b) in enumerate(zip(frames, frames[1:])):
    drop = a[3] - b[3]
    if drop < 8:
        continue
    for c in frames[i + 2:]:
        if c[0] - b[0] > 2000:
            break
        if c[3] - b[3] >= drop * 0.8:
            findings.append({"kind": "dip", "t": b[0], "px": drop, "back_after_ms": c[0] - b[0]})
            break
for a, b in zip(frames, frames[1:]):
    now = {p[0] for p in b[5]}
    users = " ".join(u[1] for u in b[6])
    for p in a[5]:
        if p[0] not in now and p[0][:8] not in users:
            findings.append({"kind": "gone", "t": b[0], "text": p[0]})
def series(idx_list, key_fn):
    seen = {}
    for f in frames:
        for row in f[idx_list]:
            seen.setdefault(key_fn(row), []).append((f[0], float(row[-1])))
    return seen
for name, idx, key in (("pending", 5, lambda r: r[0]), ("user", 6, lambda r: r[0])):
    for k, pts in series(idx, key).items():
        low = min(pts, key=lambda p: p[1])
        if low[1] < 0.95 and pts[-1][1] >= 0.95 and pts[0][1] >= 0.95:
            findings.append({"kind": "fade", "t": low[0], "row": name, "key": k, "min_opacity": low[1]})

# bob: per row, a move away and back while the reader sits at the end
rows = {}
for f in frames:
    for p in f[5]:
        rows.setdefault(("pending", p[0]), []).append((f[0], p[1], f[2]))
    turn_top = f[7][0] if len(f) > 7 and f[7] else None
    for u in f[6]:
        if turn_top is not None and u[2] + u[3] < turn_top - 40 and not f[5]:
            continue  # something below it: not the bottom row
        rows.setdefault(("user", u[0]), []).append((f[0], u[2], f[2]))
for (name, key), pts in rows.items():
    i = 0
    while i < len(pts) - 1:
        t0, y0, _ = pts[i]
        for j in range(i + 1, len(pts)):
            t, y, gap = pts[j]
            if t - t0 > 1000:
                break
            if abs(y - y0) > 8 and gap < 40:
                back = next((q for q in pts[j + 1:] if q[0] - t0 <= 1000 and abs(q[1] - y0) <= 3), None)
                if back:
                    peak = max(pts[i:pts.index(back) + 1], key=lambda q: abs(q[1] - y0))
                    findings.append({"kind": "bob", "t": t, "row": name, "key": key, "px": peak[1] - y0, "back_after_ms": back[0] - t0})
                    i = pts.index(back)
                break
        i += 1
# pop: the last frame with the bubble against the first with its message
for a, b in zip(frames, frames[1:]):
    now = {p[0] for p in b[5]}
    for p in a[5]:
        if p[0] in now:
            continue
        hit = next((u for u in b[6] if p[0][:8] in u[1]), None)
        if hit and abs(float(hit[4]) - float(p[3])) > 0.2:
            findings.append({"kind": "pop", "t": b[0], "from": float(p[3]), "to": float(hit[4])})
        if hit and abs(hit[2] - p[1]) > 8:
            findings.append({"kind": "swap", "t": b[0], "bubble_top": p[1], "message_top": hit[2]})

print(f"frames {len(frames)}  events {len(events)}  findings {len(findings)}")
for f in findings:
    print("  FIND", json.dumps(f, ensure_ascii=False))
marks = sorted({e["t"] for e in events if e.get("kind") not in ("start",)} | {f["t"] for f in findings})
shown = set()
for t in marks[:40]:
    near = [f for f in frames if t - 150 <= f[0] <= t + 400 and f[0] not in shown]
    evs = [e for e in events if abs(e["t"] - t) <= 1]
    print(f"\n@{t} " + " ".join(f"[{e['side']}:{e.get('kind')} {e.get('detail', e.get('text', ''))}]" for e in evs))
    for f in near[:14]:
        shown.add(f[0])
        print("  ", json.dumps(f, ensure_ascii=False))
json.dump({"frames": len(frames), "findings": findings}, open(os.path.join(out, "summary.json"), "w"), ensure_ascii=False, indent=1)
sys.exit(1 if findings else 0)
