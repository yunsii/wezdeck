"""Which Claude Code task outputs still belong to a running task.

Claude Code writes `[exited with code N]` / `[killed]` at the end of a
background task's output, but it also opens an output file for a long
foreground Bash call and never marks that one: the call simply returns.
Read by the marker alone, such a file stays "running" forever (2026-12-11:
a 23 s foreground grep showed as 后台 1 个仍在运行 for twelve hours). A
running task's shell holds its output open, so on Linux an unmarked file
nobody holds is finished too. Without /proc the marker is all we have.

  bg_task_outputs.py live <tasks_dir>...
      outstanding JSON array of the unfinished outputs in the dirs
  bg_task_outputs.py filter <tasks_dir>...   (ENTRY_JSON: tasks array)
      the entries whose output is not known finished

Several dirs: one Claude process's session ids (/clear rotates the id, but
task output stays under the id the process started with). The dirs can miss
it: Claude Code records former ids only when the session's name changed, so a
user-named session has none after /clear and kept a task TaskStop had killed
(2026-12-17). `filter` then looks the output up by task id in every session.
"""

import glob
import json
import os
import re
import sys
from pathlib import Path

FINISHED = re.compile(r"\[exited with code|\n\[killed\]\s*$|^\[killed\]\s*$", re.M)


def held_paths():
    """Task outputs some process holds open; None when /proc can't say."""
    proc = Path(os.environ.get("WEZTERM_ATTENTION_PROC_ROOT") or "/proc")
    if not proc.is_dir():
        return None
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
            if target.endswith(".output"):
                held.add(target)
    return held


class Outputs:
    def __init__(self, tasks_dirs):
        self.dirs = [Path(d) for d in tasks_dirs if d]
        self._held = False  # not scanned yet

    def held(self):
        if self._held is False:
            self._held = held_paths()
        return self._held

    def path(self, tid):
        """The task's output: in the dirs, else in any session's; or None."""
        for d in self.dirs:
            p = d / f"{tid}.output"
            if p.exists() or p.is_symlink():
                return p
        root = os.environ.get("WEZTERM_ATTENTION_CLAUDE_TASKS_ROOT") or "/tmp"
        pattern = os.path.join(
            glob.escape(root), "claude-*", "*", "*", "tasks", glob.escape(tid) + ".output"
        )
        return next((Path(p) for p in glob.iglob(pattern)), None)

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
    for p in sorted(q for d in out.dirs if d.is_dir() for q in d.glob("*.output")):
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
        p = out.path(tid)
        if p is None:  # not written yet
            alive.append(t)
            continue
        if p.is_symlink():
            continue
        if p.is_file() and out.finished(p) is True:
            continue
        alive.append(t)
    return alive


def main(argv):
    mode = argv[1]
    out = Outputs(argv[2:])
    if mode == "live":
        rows = live(out)
    else:
        rows = keep(out, json.loads(os.environ.get("ENTRY_JSON") or "[]"))
    print(json.dumps(rows, ensure_ascii=False))


if __name__ == "__main__":
    main(sys.argv)
