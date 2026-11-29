"""Codex CLI provider: $CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl

Do NOT use ~/.codex/history.jsonl — that is prompt recall only.
Tool signal: response_item.payload.type == function_call or custom_tool_call
  - exec_command / shell-like → classify_command(arguments.cmd)
  - MCP tools appear as function_call names (codex-trace: MCP tool inspection)
Optional compressed siblings rollout-*.jsonl.zst are noted but skipped unless
zstd is available (codex reads them natively; we keep a soft gap note).
"""

from __future__ import annotations

import json
import os
from collections import Counter
from datetime import date, datetime
from pathlib import Path

from ..common import (
    classify_command,
    classify_mcp_tool,
    day_bounds_utc,
    in_window,
    iter_jsonl,
    mtime_in_window,
    parse_iso_ts,
    skill_from_path,
)
from ..schema import ProviderMetrics, empty_metrics
from ..session import (
    count_urls,
    record_rewrites,
    record_session_flags,
    record_timing,
    record_user_message,
)
from ..usage import add_codex_last_usage


def _codex_home() -> Path:
    env = os.environ.get("CODEX_HOME", "").strip()
    if env:
        return Path(env)
    return Path.home() / ".codex"


def _modern_user_feed(payload: dict) -> tuple[str, int] | None:
    content = payload.get("content")
    metadata = payload.get("internal_chat_message_metadata_passthrough")
    if not isinstance(content, list) or not isinstance(metadata, dict):
        return None
    kinds = metadata.get("content_item_kinds")
    details = metadata.get("content_item_metadata")
    if not isinstance(kinds, list) or len(kinds) != len(content):
        return None
    texts: list[str] = []
    images = 0
    for index, (item, kind) in enumerate(zip(content, kinds)):
        if not isinstance(item, dict):
            continue
        detail = details[index] if isinstance(details, list) and index < len(details) else {}
        provenance = detail.get("provenance") if isinstance(detail, dict) else {}
        source = provenance.get("type") if isinstance(provenance, dict) else None
        if source not in (None, "user"):
            continue
        if kind == "user.text" and isinstance(item.get("text"), str):
            texts.append(item["text"])
        elif kind == "user.image":
            images += 1
    if not texts and not images:
        return None
    return "\n".join(texts), images


def collect(
    *,
    start: date,
    end: date,
    root: Path | None = None,
) -> ProviderMetrics:
    m = empty_metrics("codex")
    base = root or (_codex_home() / "sessions")
    if not base.is_dir():
        m.notes.append(f"missing sessions dir: {base}")
        return m

    start_dt, end_dt = day_bounds_utc(start, end)
    sessions: set[str] = set()
    usage_sessions: set[str] = set()
    cdp_sessions: set[str] = set()
    iterate_sessions: set[str] = set()
    last_cdp_ts: dict[str, datetime] = {}
    pending_iterate: set[str] = set()
    zst_seen = 0

    for path in base.rglob("rollout-*.jsonl"):
        if path.name.endswith(".jsonl.zst"):
            continue
        if not mtime_in_window(path, start_dt, end_dt):
            continue
        m.files_scanned += 1
        sid = path.stem
        file_ts: list[datetime] = []
        file_edits: Counter[str] = Counter()
        legacy_messages: list[tuple[datetime | None, str, int]] = []
        modern_messages: list[tuple[datetime | None, str, int]] = []
        had_url = False
        saw = False
        usage_deltas = 0
        first_total_before: dict | None = None
        last_total_in: dict | None = None
        current_model: str | None = None
        source: str | None = None

        for row in iter_jsonl(path):
            ts = parse_iso_ts(str(row.get("timestamp") or ""))
            pl = row.get("payload") if isinstance(row.get("payload"), dict) else {}
            info = pl.get("info") if isinstance(pl.get("info"), dict) else {}
            if row.get("type") == "turn_context" and pl.get("model"):
                current_model = str(pl.get("model"))
            # Codex token_count: payload.info.{total,last}_token_usage
            total_u = pl.get("total_token_usage") or info.get("total_token_usage")
            last_u = pl.get("last_token_usage") or info.get("last_token_usage")
            if row.get("type") == "session_meta":
                sid = str(pl.get("session_id") or pl.get("id") or sid)
                raw_source = pl.get("source")
                if isinstance(raw_source, str):
                    source = raw_source
                elif raw_source is not None:
                    source = "automation"
                continue
            if ts is not None and not in_window(ts, start_dt, end_dt):
                if isinstance(total_u, dict):
                    first_total_before = total_u
                continue
            if row.get("type") == "turn_context":
                continue
            if row.get("type") == "event_msg":
                if isinstance(last_u, dict):
                    add_codex_last_usage(m.usage, last_u, model=current_model)
                    usage_deltas += 1
                elif isinstance(total_u, dict):
                    last_total_in = total_u
                if pl.get("type") == "user_message":
                    msg = str(pl.get("message") or "")
                    legacy_messages.append((ts, msg, 0))
                continue
            if row.get("type") != "response_item":
                continue
            pl = row.get("payload") if isinstance(row.get("payload"), dict) else {}
            if pl.get("type") == "message" and pl.get("role") == "user":
                feed = _modern_user_feed(pl)
                if feed is not None:
                    modern_messages.append((ts, *feed))
                continue
            if pl.get("type") == "custom_tool_call":
                if ts:
                    file_ts.append(ts)
                    saw = True
                m.tools[str(pl.get("name") or "?")] += 1
                m.session["tool_route"]["other"] += 1
                continue
            if pl.get("type") != "function_call":
                continue
            if ts:
                file_ts.append(ts)
                saw = True
            name = str(pl.get("name") or "?")
            m.tools[name] += 1
            args = pl.get("arguments")
            if isinstance(args, str):
                try:
                    args = json.loads(args)
                except json.JSONDecodeError:
                    args = {"_raw": args}
            if not isinstance(args, dict):
                args = {}

            mcp = classify_mcp_tool(name)
            if mcp:
                server, full = mcp
                m.mcp[server] += 1
                m.mcp[full] += 1
                m.session["tool_route"]["mcp_native"] += 1

            # Common Codex shell tool
            cmd = str(args.get("cmd") or args.get("command") or "")
            cmd_labels: list[str] = []
            if name in {"exec_command", "shell_command", "Bash", "shell"} or cmd:
                cmd_labels = classify_command(cmd)
                if "uxc" in cmd_labels:
                    m.session["tool_route"]["uxc"] += 1
                else:
                    m.session["tool_route"]["bash"] += 1
                for label in cmd_labels:
                    m.cli[label] += 1
                    if label == "chrome-devtools":
                        cdp_sessions.add(sid)
                        pending_iterate.add(sid)
                        if ts:
                            last_cdp_ts[sid] = ts
                        m.verify["cdp_calls"] += 1
                sk = skill_from_path(cmd)
                if sk:
                    # Reading SKILL.md (agents/skills, .system, scripts/dev, …) is a skill load.
                    cmd_norm = cmd.replace("\\", "/")
                    if "SKILL.md" in cmd_norm:
                        m.skills[sk] += 1
                    else:
                        m.skills[f"path:{sk}"] += 1
                    if "chrome-devtools" in sk or sk == "chrome-devtools-mcp-skill":
                        cdp_sessions.add(sid)
                        pending_iterate.add(sid)
                        if ts:
                            last_cdp_ts[sid] = ts
                        m.verify["cdp_calls"] += 1
            elif name == "apply_patch":
                m.session["tool_route"]["edit_write"] += 1
            else:
                m.session["tool_route"]["other"] += 1

            # Named skill-ish tools
            if "skill" in name.lower():
                m.skills[str(args.get("skill") or args.get("name") or name)] += 1

            if sid in pending_iterate and name in {
                "exec_command",
                "apply_patch",
                "write_stdin",
            }:
                prev = last_cdp_ts.get(sid)
                if ts and prev and (ts - prev).total_seconds() <= 3600:
                    if "chrome-devtools" not in cmd_labels:
                        iterate_sessions.add(sid)
                        m.verify["iterate_after_cdp"] += 1
                        pending_iterate.discard(sid)

        for msg_ts, msg, images in modern_messages or legacy_messages:
            if msg.startswith("The following is the Codex agent history"):
                continue
            if msg_ts:
                file_ts.append(msg_ts)
                saw = True
            if source in (None, "cli", "vscode"):
                record_user_message(m.session, msg, images=images)
                if count_urls(msg):
                    had_url = True
            else:
                m.session["excluded_feed_msgs"] += 1
                m.session["excluded_feed_chars"] += len(msg)
                m.session["injected_msgs"]["harness_role"] += 1
                m.session["injected_chars"]["harness_role"] += len(msg)
        sessions.add(sid)
        if saw:
            record_timing(m.session, file_ts)
            record_session_flags(m.session, had_image=False, had_url=had_url)
            if file_edits:
                record_rewrites(m.session, file_edits)
        if usage_deltas:
            usage_sessions.add(sid)
        elif last_total_in is not None:
            # No last_token_usage deltas — attribute cumulative total delta in window.
            base = first_total_before or {}
            delta = {
                k: int(last_total_in.get(k) or 0) - int(base.get(k) or 0)
                for k in (
                    "input_tokens",
                    "cached_input_tokens",
                    "cache_write_input_tokens",
                    "output_tokens",
                    "reasoning_output_tokens",
                    "total_tokens",
                )
            }
            if any(int(v or 0) > 0 for v in delta.values()):
                add_codex_last_usage(m.usage, delta, model=current_model)
                usage_sessions.add(sid)

    for _ in base.rglob("rollout-*.jsonl.zst"):
        zst_seen += 1
    if zst_seen:
        m.notes.append(
            f"skipped {zst_seen} rollout-*.jsonl.zst (codex compressed sibling); "
            "decompress or extend provider if needed"
        )

    m.sessions_scanned = len(sessions)
    m.usage["sessions_with_usage"] = len(usage_sessions)
    m.verify["cdp_sessions"] = len(cdp_sessions)
    m.verify["iterate_sessions"] = len(iterate_sessions)
    m.notes.append(
        "source= $CODEX_HOME/sessions/YYYY/MM/DD/rollout-*.jsonl "
        "(not history.jsonl); modern user.text excludes harness/AGENTS injection; "
        "exec/subagent prompts are injected, not human feed; "
        "custom_tool_call counts the outer tool only; "
        "usage=sum last_token_usage in-window (no native USD)"
    )
    return m
