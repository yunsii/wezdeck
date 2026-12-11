"""Which Claude Code task outputs still belong to a running task.

Claude Code writes `[exited with code N]` / `[killed]` at the end of a
background task's output, but it also opens an output file for a long
foreground Bash call and never marks that one: the call simply returns.
Read by the marker alone, such a file stays "running" forever (2026-12-11:
a 23 s foreground grep showed as 后台 1 个仍在运行 for twelve hours). A
running task's shell holds its output open, so on Linux an unmarked file
nobody holds is finished too. Without /proc the marker is all we have.

  bg_task_outputs.py live <tasks_dir>
      outstanding JSON array of the unfinished outputs in the dir
  bg_task_outputs.py filter <tasks_dir>   (ENTRY_JSON: tasks array)
      the entries whose output is not known finished
"""

import json
import os
import re
import sys
from pathlib import Path

FINISHED = re.compile(r"\[exited with code|\n\[killed\]\s*$|^\[killed\]\s*$", re.M)


def held_paths(root):
    """Paths under root some process holds open; None when /proc can't say."""
    proc = Path(os.environ.get("WEZTERM_ATTENTION_PROC_ROOT") or "/proc")
    if not proc.is_dir():
        return None
    # /proc fd links are canonical paths
    prefix = os.path.realpath(root).rstrip("/") + "/"
    held = set()
    try:
        pids = [p for p in os.listdir(proc) if p.isdigit()]
    except OSError:
        return None
    for pid in pids:
        fd_dir = proc / pid / "fd"
        try:
            fds = os.listdir(fd_dir)
        except OSError:
            continue
        for fd in fds:
            try:
                target = os.readlink(fd_dir / fd)
            except OSError:
                continue
            if target.startswith(prefix):
                held.add(target)
    return held


class Outputs:
    def __init__(self, tasks_dir):
        self.dir = Path(tasks_dir) if tasks_dir else None
        self._held = False  # not scanned yet

    def held(self):
        if self._held is False:
            self._held = held_paths(self.dir)
        return self._held

    def finished(self, path):
        """True / False, or None when the file can't be read."""
        try:
            data = path.read_text(errors="replace")
        except OSError:
            return None
        if FINISHED.search(data) or data.rstrip().endswith("[killed]"):
            return True
        held = self.held()
        return held is not None and os.path.realpath(path) not in held


def live(out):
    rows = []
    for p in sorted(out.dir.glob("*.output")):
        if p.is_symlink() or out.finished(p) is not False:
            continue
        name = p.name[: -len(".output")]
        rows.append({"id": name, "type": "shell", "summary": f"task:{name}"})
    return rows


def keep(out, entry):
    if isinstance(entry, dict):
        entry = entry.get("tasks") or []
    if not isinstance(entry, list):
        return []
    alive = []
    for t in entry:
        tid = (t or {}).get("id") or ""
        if not tid:
            continue
        if out.dir is None:
            alive.append(t)
            continue
        p = out.dir / f"{tid}.output"
        if p.is_symlink():
            continue
        if p.is_file() and out.finished(p) is True:
            continue
        alive.append(t)
    return alive


def main(argv):
    mode, tasks_dir = argv[1], (argv[2] if len(argv) > 2 else "")
    out = Outputs(tasks_dir)
    if mode == "live":
        rows = live(out) if out.dir and out.dir.is_dir() else []
    else:
        rows = keep(out, json.loads(os.environ.get("ENTRY_JSON") or "[]"))
    print(json.dumps(rows, ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv)
