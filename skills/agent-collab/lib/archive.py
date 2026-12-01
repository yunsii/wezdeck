#!/usr/bin/env python3
"""wezdeck ticket archive — purge aged terminal ticket dirs while keeping <1KB tombstones.

Usage:
  wezdeck ticket archive [--dry-run | --execute] [--min-age 60d]
                         [--status closed,rejected,failed] [--include-shipped]
                         [--id ID]

Defaults:
  --dry-run (list candidates only; pass --execute to archive)
  --min-age 60d (or 0 when --id is explicitly provided without --min-age)
  --status closed,rejected,failed (--include-shipped adds shipped)

Safety guards (skipped with explicit reason, never forced):
  - run_in_flight: a run launch record has no finished run record yet
  - worktree_alive: Mode 3 worktree still exists on disk (run `ticket gc` first)
  - lease_live: ticket holds an unexpired session lease
  - manager_live: ticket manager session is live
  - parent_open: child's parent ticket is still non-terminal
  - open_children: parent ticket still has non-terminal children in _data/
"""
from __future__ import annotations

import json
import re
import shutil
import sys
import time
from pathlib import Path
from typing import Any

HERE = Path(__file__).resolve().parent
sys.path.insert(0, str(HERE))
import observe  # noqa: E402
import ticket_fs  # noqa: E402

TERMINAL_STATUSES = {"closed", "rejected", "failed", "shipped"}
DEFAULT_STATUSES = ("closed", "rejected", "failed")
TID_RE = re.compile(r"req-[0-9]{8}-[0-9]{6}-[0-9a-f]{6}|req-[A-Za-z0-9_-]{1,64}")


def parse_age_seconds(raw: str) -> int:
    s = raw.strip().lower()
    if s in ("0", "0s", "0m", "0h", "0d"):
        return 0
    m = re.fullmatch(r"(\d+)\s*([smhd]?)", s)
    if not m:
        raise ValueError(f"invalid --min-age: {raw!r} (expected e.g. 60d, 12h, 0)")
    num = int(m.group(1))
    unit = m.group(2) or "s"
    mult = {"s": 1, "m": 60, "h": 3600, "d": 86400}[unit]
    return num * mult


def parse_iso_epoch(ts: Any) -> float | None:
    if not isinstance(ts, str) or not ts:
        return None
    try:
        return time.mktime(time.strptime(ts[:19], "%Y-%m-%dT%H:%M:%S")) - time.timezone
    except ValueError:
        return None


def _in_flight_runs(tid: str) -> list[str]:
    runs = ticket_fs.data_dir(tid) / "runs"
    if not runs.is_dir():
        return []
    out = []
    for lp in runs.glob("run-*.launch.json"):
        rid = lp.name[: -len(".launch.json")]
        if not (runs / f"{rid}.json").is_file():
            out.append(rid)
    return sorted(out)


def _find_existing_marker(root: Path, tid: str) -> Path | None:
    arch = root / "archive"
    if not arch.is_dir():
        return None
    hits = sorted(arch.glob(f"*/{tid}.closed"), reverse=True)
    return hits[0] if hits else None


def _month_bucket(meta: dict[str, Any], closed_at: str | None) -> str:
    for candidate in (closed_at, meta.get("updated_at"), meta.get("created_at")):
        if isinstance(candidate, str) and re.match(r"^\d{4}-\d{2}", candidate):
            return candidate[:7]
    return time.strftime("%Y-%m", time.gmtime())


def _write_tombstone(
    root: Path,
    tid: str,
    meta: dict[str, Any],
    mj: dict[str, Any],
    archived_at: str,
) -> Path:
    existing_path = _find_existing_marker(root, tid)
    prev: dict[str, Any] = {}
    if existing_path:
        try:
            loaded = json.loads(existing_path.read_text(encoding="utf-8"))
            if isinstance(loaded, dict):
                prev = loaded
        except (OSError, json.JSONDecodeError):
            prev = {}
    closed_at = prev.get("closed_at") or (meta.get("updated_at") if meta.get("status") == "closed" else None)
    marker = existing_path or (root / "archive" / _month_bucket(meta, closed_at) / f"{tid}.closed")
    marker.parent.mkdir(parents=True, exist_ok=True)
    origin = mj.get("origin") if isinstance(mj.get("origin"), dict) else prev.get("origin")
    payload: dict[str, Any] = {
        "id": tid,
        "title": meta.get("title") or prev.get("title"),
        "from": meta.get("from") or prev.get("from"),
        "to": meta.get("to") or prev.get("to"),
        "repos": mj.get("repos") if isinstance(mj.get("repos"), list) else None,
        "kind": mj.get("kind") or ("child" if mj.get("parent") else "ticket"),
        "parent": mj.get("parent") or meta.get("parent"),
        "status": meta.get("status") or prev.get("status"),
        "source_pr": meta.get("source_pr") or prev.get("source_pr"),
        "origin": origin if isinstance(origin, dict) else None,
        "solution_doc": meta.get("solution_doc") or prev.get("solution_doc"),
        "closed_at": closed_at,
        "archived_at": archived_at,
    }
    marker.write_text(json.dumps(payload, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
    return marker


def _load_all_tickets(root: Path) -> dict[str, tuple[dict[str, Any], dict[str, Any], Path]]:
    data = root / "_data"
    out: dict[str, tuple[dict[str, Any], dict[str, Any], Path]] = {}
    if not data.is_dir():
        return out
    for d in sorted(data.iterdir()):
        if not d.is_dir() or not d.name.startswith("req-"):
            continue
        tfile = d / "ticket.md"
        if not tfile.is_file():
            continue
        try:
            meta, _body = ticket_fs.parse_frontmatter(tfile.read_text(encoding="utf-8"))
        except (OSError, ValueError):
            continue
        mj = ticket_fs.read_meta_json(d.name)
        out[d.name] = (meta, mj, tfile)
    return out


def _skip_reason(
    tid: str,
    meta: dict[str, Any],
    mj: dict[str, Any],
    all_tickets: dict[str, tuple[dict[str, Any], dict[str, Any], Path]],
    now: float,
) -> str | None:
    if _in_flight_runs(tid):
        return "run_in_flight"
    wt = mj.get("worktree")
    if isinstance(wt, str) and wt and Path(wt).exists():
        return "worktree_alive"
    lease_until = mj.get("lease_until_epoch")
    if isinstance(lease_until, (int, float)) and lease_until > now:
        return "lease_live"
    mgr = mj.get("manager_session")
    if isinstance(mgr, dict) and mgr.get("state") == "live":
        return "manager_live"
    parent_id = mj.get("parent") or meta.get("parent")
    if isinstance(parent_id, str) and parent_id in all_tickets:
        pmeta = all_tickets[parent_id][0]
        if str(pmeta.get("status") or "") not in TERMINAL_STATUSES:
            return "parent_open"
    for cid, (cmeta, cmj, _cf) in all_tickets.items():
        if cid != tid and (cmj.get("parent") or cmeta.get("parent")) == tid:
            if str(cmeta.get("status") or "") not in TERMINAL_STATUSES:
                return "open_children"
    return None


def _dir_bytes(path: Path) -> int:
    total = 0
    for p in path.rglob("*"):
        if p.is_file() and not p.is_symlink():
            try:
                total += p.stat().st_size
            except OSError:
                pass
    return total


def run_archive(
    *,
    dry_run: bool,
    min_age_raw: str,
    min_age_sec: int,
    statuses: set[str],
    only_id: str | None,
) -> dict[str, Any]:
    root = ticket_fs.tickets_root()
    now = time.time()
    archived_at = ticket_fs.now_iso()

    def scan(all_tickets: dict[str, tuple[dict[str, Any], dict[str, Any], Path]]) -> list[dict[str, Any]]:
        if only_id:
            if only_id not in all_tickets:
                return [{"id": only_id, "action": "skipped", "reason": "not_found"}]
            tids = [only_id]
        else:
            tids = list(all_tickets.keys())

        items: list[dict[str, Any]] = []
        for tid in tids:
            meta, mj, tfile = all_tickets[tid]
            status = str(meta.get("status") or "")
            if status not in statuses:
                if only_id:
                    items.append({"id": tid, "status": status, "action": "skipped", "reason": "status_not_selected"})
                continue
            ref_ts = parse_iso_epoch(meta.get("updated_at")) or parse_iso_epoch(meta.get("created_at"))
            if ref_ts is None:
                try:
                    ref_ts = tfile.stat().st_mtime
                except OSError:
                    ref_ts = now
            age_sec = max(0, int(now - ref_ts))
            if age_sec < min_age_sec:
                if only_id:
                    items.append({"id": tid, "status": status, "age_sec": age_sec, "action": "skipped", "reason": "too_recent"})
                continue
            reason = _skip_reason(tid, meta, mj, all_tickets, now)
            d = root / "_data" / tid
            size_bytes = _dir_bytes(d)
            entry: dict[str, Any] = {
                "id": tid,
                "status": status,
                "title": meta.get("title"),
                "from": meta.get("from"),
                "to": meta.get("to"),
                "age_sec": age_sec,
                "bytes": size_bytes,
            }
            if reason:
                entry.update({"action": "skipped", "reason": reason})
            else:
                entry["action"] = "plan" if dry_run else "archived"
            items.append(entry)
        return items

    if dry_run:
        all_tickets = _load_all_tickets(root)
        items = scan(all_tickets)
        planned = sum(1 for x in items if x["action"] == "plan")
        skipped = sum(1 for x in items if x["action"] == "skipped")
        bytes_planned = sum(int(x.get("bytes") or 0) for x in items if x["action"] == "plan")
        return {
            "ok": True,
            "dry_run": True,
            "min_age": min_age_raw,
            "statuses": sorted(statuses),
            "planned": planned,
            "skipped": skipped,
            "bytes_reclaimable": bytes_planned,
            "candidates": items,
        }

    archived_rows: list[dict[str, Any]] = []
    with observe.file_lock("tickets.lock"):
        all_tickets = _load_all_tickets(root)
        items = scan(all_tickets)
        bytes_reclaimed = 0
        for item in items:
            if item["action"] != "archived":
                continue
            tid = item["id"]
            meta, mj, _tfile = all_tickets[tid]
            marker = _write_tombstone(root, tid, meta, mj, archived_at)
            shutil.rmtree(root / "_data" / tid, ignore_errors=False)
            ws = root / "workspaces" / tid
            if ws.is_dir():
                shutil.rmtree(ws, ignore_errors=True)
            item["marker"] = str(marker)
            bytes_reclaimed += int(item.get("bytes") or 0)
            archived_rows.append({
                "id": tid,
                "type": "archived",
                "status": item["status"],
                "from": item.get("from"),
                "to": item.get("to"),
                "result": "archived",
            })
        if archived_rows:
            ticket_fs.reindex()

    if archived_rows:
        observe._runtime_log(archived_rows)

    return {
        "ok": True,
        "dry_run": False,
        "min_age": min_age_raw,
        "statuses": sorted(statuses),
        "archived": len(archived_rows),
        "skipped": sum(1 for x in items if x["action"] == "skipped"),
        "bytes_reclaimed": bytes_reclaimed,
        "results": items,
    }


def main(argv: list[str]) -> int:
    dry_run = True
    min_age_raw: str | None = None
    statuses = set(DEFAULT_STATUSES)
    include_shipped = False
    only_id: str | None = None

    i = 0
    while i < len(argv):
        arg = argv[i]
        if arg in ("-h", "--help", "help"):
            print(__doc__.strip())
            return 0
        if arg == "--dry-run":
            dry_run = True
            i += 1
        elif arg == "--execute":
            dry_run = False
            i += 1
        elif arg == "--include-shipped":
            include_shipped = True
            i += 1
        elif arg in ("--min-age", "--status", "--id"):
            if i + 1 >= len(argv):
                print(json.dumps({"ok": False, "error": f"{arg} requires a value"}), file=sys.stderr)
                return 1
            val = argv[i + 1]
            if arg == "--min-age":
                min_age_raw = val
            elif arg == "--status":
                statuses = {s.strip() for s in val.split(",") if s.strip()}
            elif arg == "--id":
                if not TID_RE.fullmatch(val):
                    print(json.dumps({"ok": False, "error": f"invalid ticket id: {val}"}), file=sys.stderr)
                    return 1
                only_id = val
            i += 2
        else:
            print(json.dumps({"ok": False, "error": f"unknown archive arg: {arg}"}), file=sys.stderr)
            return 1

    if include_shipped:
        statuses.add("shipped")
    non_terminal = sorted(statuses - TERMINAL_STATUSES)
    if non_terminal:
        print(
            json.dumps({"ok": False, "error": f"refusing to archive non-terminal status(es): {', '.join(non_terminal)}"}),
            file=sys.stderr,
        )
        return 1

    effective_age_raw = min_age_raw if min_age_raw is not None else ("0" if only_id else "60d")
    try:
        min_age_sec = parse_age_seconds(effective_age_raw)
    except ValueError as exc:
        print(json.dumps({"ok": False, "error": str(exc)}), file=sys.stderr)
        return 1

    out = run_archive(
        dry_run=dry_run,
        min_age_raw=effective_age_raw,
        min_age_sec=min_age_sec,
        statuses=statuses,
        only_id=only_id,
    )
    print(json.dumps(out, ensure_ascii=False, indent=2))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
