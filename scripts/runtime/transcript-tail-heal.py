#!/usr/bin/env python3
"""Cut the zero-filled tail a hard WSL stop leaves on agent transcripts.

When WSL stops before the page cache reaches disk, an appended JSONL file
keeps its new size but the unwritten bytes read back as NUL (2026-12-23: 26
transcripts after one restart). A resumed agent then appends after the NULs,
gluing its first record onto a line nobody can parse. This trims the NUL run
and any torn line before it, so the file ends on a complete record again.

Torn (non-NUL) bytes go to a `<file>.torn-<stamp>` sidecar instead of being
dropped. Prints one `healed=… path=… nul=… torn=…` line per file and a final
`summary scanned=… healed=…` line for the caller to log.
"""
import argparse
import os
import sys
import time

TAIL_WINDOW = 4 << 20  # zeroed pages are a few KiB; a torn line is < 4 MiB


def heal(path, stamp, dry_run):
    with open(path, "rb") as fh:
        fh.seek(0, os.SEEK_END)
        size = fh.tell()
        if size == 0:
            return None
        fh.seek(size - 1)
        if fh.read(1) != b"\0":
            return None
        start = max(0, size - TAIL_WINDOW)
        fh.seek(start)
        tail = fh.read()
    body = tail.rstrip(b"\0")
    nul = len(tail) - len(body)
    if len(body) == 0 and start > 0:
        return ("skipped", nul, 0)  # NUL run longer than the window: leave it for a human
    cut = body.rfind(b"\n") + 1  # 0 when no complete line is left in the window
    if cut == 0 and start > 0:
        return ("skipped", nul, 0)
    torn = body[cut:]
    if dry_run:
        return ("would_heal", nul, len(torn))
    if torn:
        with open(f"{path}.torn-{stamp}", "wb") as out:
            out.write(torn)
    os.truncate(path, start + cut)
    return ("healed", nul, len(torn))


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--since-hours", type=float, default=24.0)
    ap.add_argument("--dry-run", action="store_true")
    ap.add_argument("roots", nargs="+")
    args = ap.parse_args()
    floor = time.time() - args.since_hours * 3600
    stamp = time.strftime("%Y%m%d%H%M%S")
    scanned = healed = 0
    for root in args.roots:
        if not os.path.isdir(root):
            continue
        for dirpath, _, files in os.walk(root):
            for name in files:
                if not name.endswith(".jsonl"):
                    continue
                path = os.path.join(dirpath, name)
                try:
                    if os.path.getmtime(path) < floor:
                        continue
                    scanned += 1
                    result = heal(path, stamp, args.dry_run)
                except OSError as err:
                    print(f"error path={path} err={err}", file=sys.stderr)
                    continue
                if result is None:
                    continue
                outcome, nul, torn = result
                healed += outcome != "skipped"
                print(f"{outcome} path={path} nul={nul} torn={torn}")
    print(f"summary scanned={scanned} healed={healed}")


if __name__ == "__main__":
    main()
