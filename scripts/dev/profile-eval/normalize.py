#!/usr/bin/env python3
"""Turn a claude stream-json or codex --json event stream into
final.txt (the agent's last reply) and tools.jsonl (one {"name","input"}
line per tool call), so case checks do not depend on a backend's format.

Shell commands are named "Bash" for both backends; codex file edits become
"Edit" with the changed paths as input.
"""
import json
import sys


def main(stream, final_path, tools_path):
    final, last_text, tools = None, "", []
    for line in open(stream):
        try:
            ev = json.loads(line)
        except ValueError:
            continue
        t = ev.get("type")
        if t == "result" and isinstance(ev.get("result"), str):  # claude
            final = ev["result"]
        elif t == "assistant":  # claude
            for b in (ev.get("message") or {}).get("content") or []:
                if b.get("type") == "text":
                    last_text = b.get("text") or ""
                elif b.get("type") == "tool_use":
                    inp = b.get("input") or {}
                    if b.get("name") == "Bash":
                        inp = inp.get("command", "")
                    tools.append({"name": b.get("name"), "input": inp})
        elif t == "item.completed":  # codex
            item = ev.get("item") or {}
            it = item.get("type")
            if it == "agent_message":
                last_text = item.get("text") or ""
            elif it == "command_execution":
                tools.append({"name": "Bash", "input": item.get("command") or ""})
            elif it == "file_change":
                paths = [c.get("path") for c in item.get("changes") or [] if isinstance(c, dict)]
                tools.append({"name": "Edit", "input": ", ".join(p for p in paths if p)})
            elif it in ("mcp_tool_call", "web_search"):
                tools.append({"name": it, "input": item.get("query") or item.get("tool") or ""})
    with open(final_path, "w") as f:
        f.write(final if final is not None else last_text)
    with open(tools_path, "w") as f:
        for row in tools:
            f.write(json.dumps(row, ensure_ascii=False) + "\n")


if __name__ == "__main__":
    main(*sys.argv[1:4])
