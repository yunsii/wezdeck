#!/usr/bin/env python3
"""ticket graph — project one ticket's store state into a flow graph (stdlib only).

The graph is a *projection*: it reads ticket.md / meta.json / events.jsonl /
proposals.json / run records and never writes. There is no second state
machine; every node state is derived from the same fields `api show` reads.

  graph text --id ID      # human / manager-session view (also `ticket graph --id ID`)
  graph json --id ID      # same data as `ticket api graph --id ID`

Node states: pending · queued · running · waiting_human · done · failed ·
skipped · untracked (the stage exists but the store does not record it yet).
Each node lists `actions`: verbs the human or a manager session can take on
it right now, with the exact `ticket` command — the manager never guesses.
"""
from __future__ import annotations

import json
import sys
import time
import unicodedata
from pathlib import Path
from typing import Any

sys.path.insert(0, str(Path(__file__).resolve().parent))
import api  # noqa: E402
import ticket_fs  # noqa: E402

STATES = ("pending", "queued", "running", "waiting_human", "done", "failed", "skipped", "untracked")
STAGE_LABEL = {
    "intake": "来源",
    "plan": "拆分",
    "research": "调研",
    "develop": "开发",
    "children": "子单执行",
    "integrate": "集成",
    "verify": "独立验收",
    "deliver": "上线",
    "close": "收尾",
}
TERMINAL = api.TERMINAL
WAITING_PHASES_RESEARCH = {"research_challenge", "research_need_input", "challenge", "research_done"}
RESEARCH_PHASES = {"intake", "researching", "research_done", "research_challenge", "research_need_input",
                   "research_failed", "challenge"}
IMPLEMENT_PHASES = {"approved_to_implement", "implementing", "implement_done", "implement_blocked",
                    "implement_incomplete"}


# ---------------------------------------------------------------- events

def read_events(tid: str) -> list[dict[str, Any]]:
    path = api.root() / "_data" / tid / "events.jsonl"
    out: list[dict[str, Any]] = []
    if not path.is_file():
        return out
    with path.open(encoding="utf-8") as f:
        for line in f:
            try:
                ev = json.loads(line)
            except json.JSONDecodeError:
                continue
            if not isinstance(ev, dict):
                continue
            ev.setdefault("kind", ev.get("type"))
            out.append(ev)
    return out


def first(events: list[dict[str, Any]], *kinds: str, **match: Any) -> dict[str, Any] | None:
    for ev in events:
        if ev.get("kind") in kinds and all(ev.get(k) == v for k, v in match.items()):
            return ev
    return None


def last(events: list[dict[str, Any]], *kinds: str, **match: Any) -> dict[str, Any] | None:
    for ev in reversed(events):
        if ev.get("kind") in kinds and all(ev.get(k) == v for k, v in match.items()):
            return ev
    return None


def ts(ev: dict[str, Any] | None) -> str | None:
    return ev.get("ts") if ev else None


def wall_ms(start: str | None, end: str | None) -> int | None:
    a, b = api.parse_iso(start), api.parse_iso(end)
    if a is None:
        return None
    if b is None:
        b = time.time()
    return max(0, int((b - a) * 1000))


# ---------------------------------------------------------------- nodes

def node(nid: str, stage: str, label: str, state: str, *, detail: str | None = None,
         started_at: str | None = None, ended_at: str | None = None, owner: str | None = None,
         ticket: str | None = None, gate: dict[str, Any] | None = None,
         evidence: dict[str, Any] | None = None, actions: list[dict[str, str]] | None = None,
         waiting_since: str | None = None) -> dict[str, Any]:
    assert state in STATES, state
    if state == "waiting_human":
        # what matters while waiting is how long the ball has been with you
        ended_at = None
    return {
        "id": nid,
        "stage": stage,
        "label": label,
        "state": state,
        "detail": detail,
        "owner": owner,
        "ticket": ticket,
        "started_at": started_at,
        "ended_at": ended_at,
        "wall_ms": wall_ms(started_at, ended_at) if state != "waiting_human" and started_at and started_at != ended_at and (ended_at or state in ("running", "queued")) else None,
        "waiting_since": waiting_since if state == "waiting_human" else None,
        "waiting_ms": wall_ms(waiting_since, None) if state == "waiting_human" and waiting_since else None,
        "gate": gate,
        "evidence": evidence or {},
        "actions": actions or [],
    }


def act(verb: str, label: str, cli: str, *, human_only: bool = False) -> dict[str, Any]:
    return {"verb": verb, "label": label, "cli": cli, "human_only": human_only}


def runs_by_phase(tid: str) -> dict[str, list[str]]:
    out: dict[str, list[str]] = {}
    for rec in api.run_records(tid):
        out.setdefault(str(rec.get("phase") or "other"), []).append(str(rec.get("run")))
    for rid in api.in_flight_runs(tid):
        lj = api.root() / "_data" / tid / "runs" / f"{rid}.launch.json"
        try:
            phase = json.loads(lj.read_text(encoding="utf-8")).get("phase") or "other"
        except (OSError, json.JSONDecodeError):
            phase = "other"
        out.setdefault(str(phase), []).append(rid)
    return out


def intake_node(tid: str, meta: dict[str, Any], mj: dict[str, Any], events: list[dict[str, Any]]) -> dict[str, Any]:
    origin = mj.get("origin") if isinstance(mj.get("origin"), dict) else None
    src = meta.get("from") or "?"
    if origin and origin.get("system"):
        src = f"{origin.get('system')}" + (f" {origin.get('label') or origin.get('id')}" if (origin.get("label") or origin.get("id")) else "")
    created = first(events, "created")
    evidence: dict[str, Any] = {}
    if origin and origin.get("url"):
        evidence["origin_url"] = origin["url"]
    return node("intake", "intake", f"{src} → {meta.get('to') or '?'}", "done",
                started_at=ts(created) or meta.get("created_at"), ended_at=ts(created) or meta.get("created_at"),
                owner=str(meta.get("from") or ""), evidence=evidence)


def close_node(tid: str, meta: dict[str, Any], events: list[dict[str, Any]]) -> dict[str, Any]:
    status = meta.get("status")
    closed = last(events, "closed")
    reclaimed = last(events, "worktree_reclaimed")
    if status == "closed":
        doc = meta.get("solution_doc")
        detail = f"文档 {doc}" if doc else "已关单"
        if reclaimed:
            detail += " · worktree 已回收"
        return node("close", "close", "关单回收", "done", detail=detail,
                    started_at=ts(closed), ended_at=ts(closed), evidence={"solution_doc": doc} if doc else {})
    if status == "rejected":
        return node("close", "close", "关单回收", "skipped", detail="已驳回")
    actions = []
    if status == "shipped":
        actions.append(act("close", "关单（写方案文档）", f"ticket close --id {tid} --doc <doc>  # 或 --no-doc \"<原因>\"", human_only=False))
    return node("close", "close", "关单回收", "pending", actions=actions)


def deliver_node(tid: str, meta: dict[str, Any]) -> dict[str, Any]:
    # Delivery (push → MR → merge → release) is not recorded in the store yet.
    state = "untracked"
    detail = "推送 / MR / 合入 / 发布尚未记录到工单"
    if meta.get("status") == "closed":
        detail = "已关单；推送 / MR / 发布未记录"
    elif meta.get("status") == "rejected":
        return node("deliver", "deliver", "上线", "skipped", detail="已驳回")
    return node("deliver", "deliver", "上线", state, detail=detail)


def single_nodes(tid: str, meta: dict[str, Any], mj: dict[str, Any], events: list[dict[str, Any]]) -> list[dict[str, Any]]:
    status = str(meta.get("status") or "")
    phase = str(meta.get("phase") or "")
    owner = str(meta.get("owner") or "")
    runs = runs_by_phase(tid)
    running = set(api.in_flight_runs(tid))
    nodes = [intake_node(tid, meta, mj, events)]

    claimed = last(events, "claimed")
    session_mode = (claimed or {}).get("mode") == "session" or phase == "session"
    if session_mode and not runs:
        # Mode 2: one interactive session develops; no headless phases.
        st = {"closed": "done", "shipped": "done", "rejected": "skipped", "failed": "failed",
              "waiting_initiator": "waiting_human"}.get(status, "running" if status == "in_progress" else "pending")
        acts = []
        if st == "waiting_human":
            acts.append(act("reply", "答复", f"ticket reply --id {tid} --decision \"…\"", human_only=True))
        nodes.append(node("develop", "develop", "会话开发", st,
                          detail=f"认领 {meta.get('claimed_by') or (claimed or {}).get('by') or '?'}",
                          owner=str(meta.get("claimed_by") or (claimed or {}).get("by") or "human"),
                          started_at=ts(claimed), ended_at=ts(last(events, "closed")) if st == "done" else None,
                          actions=acts, waiting_since=ts(last(events, "challenge", "status")) or meta.get("updated_at")))
    else:
        # research
        r_start = first(events, "research_start") or first(events, "run_start", phase="research") or first(events, "claimed")
        r_done = last(events, "research_done")
        r_chal = last(events, "challenge")
        r_runs = runs.get("research", [])
        r_running = any(r in running for r in r_runs) or phase == "researching"
        if r_running:
            r_state = "running"
        elif r_done and r_done.get("verdict") == "accept":
            r_state = "done"
        elif status == "waiting_initiator" and phase in WAITING_PHASES_RESEARCH | {"intake"}:
            r_state = "waiting_human"
        elif status == "failed" and phase in RESEARCH_PHASES:
            r_state = "failed"
        elif r_done or phase in IMPLEMENT_PHASES or status in ("shipped", "closed"):
            r_state = "done"
        elif status == "rejected":
            r_state = "skipped"
        else:
            r_state = "pending"
        r_acts = []
        if r_state == "waiting_human":
            r_acts.append(act("reply", "答复并继续", f"ticket reply --id {tid} --decision \"…\" --continue", human_only=True))
        if r_state == "pending" and status == "submitted":
            r_acts.append(act("run", "派工人", f"ticket run --id {tid} --phase auto"))
            r_acts.append(act("claim", "在会话里认领", f"ticket claim --id {tid}"))
        detail = None
        if r_done:
            detail = f"结论 {r_done.get('verdict')}"
        if r_state == "waiting_human" and r_chal:
            detail = f"质疑：{str(r_chal.get('needs') or r_chal.get('recommended') or '')[:120]}"
        nodes.append(node("research", "research", "调研", r_state, detail=detail,
                          owner="worker" if r_runs else owner or None,
                          started_at=ts(r_start), ended_at=ts(r_done),
                          evidence={"runs": r_runs}, actions=r_acts,
                          waiting_since=ts(last(events, "research_done", "challenge")) or meta.get("updated_at")))
        if mj.get("kind") != "research":
            i_start = last(events, "implement_start")
            i_done = last(events, "implement_done")
            i_runs = runs.get("implement", [])
            i_running = any(r in running for r in i_runs) or phase == "implementing"
            if i_running:
                i_state = "running"
            elif i_done and i_done.get("ready_to_ship"):
                i_state = "done"
            elif status == "waiting_initiator" and phase in ("implement_blocked", "implement_incomplete"):
                i_state = "waiting_human"
            elif status == "failed" and (i_start or phase in IMPLEMENT_PHASES):
                i_state = "failed"
            elif status in ("shipped", "closed") and (i_done or i_start):
                i_state = "done"
            elif status == "rejected" or (status == "closed" and not i_start):
                i_state = "skipped"
            else:
                i_state = "pending"
            i_acts = []
            if i_state == "failed":
                i_acts.append(act("retry", "重试", f"ticket run --id {tid} --phase implement"))
            if i_state == "waiting_human":
                i_acts.append(act("reply", "答复并继续", f"ticket reply --id {tid} --decision \"…\" --continue", human_only=True))
            ev: dict[str, Any] = {"runs": i_runs}
            if mj.get("worktree"):
                ev["worktree"] = mj.get("worktree")
            if mj.get("branch"):
                ev["branch"] = mj.get("branch")
            nodes.append(node("implement", "develop", "实现", i_state,
                              owner="worker" if i_runs else None,
                              started_at=ts(i_start), ended_at=ts(i_done), evidence=ev, actions=i_acts,
                              waiting_since=ts(last(events, "implement_done", "challenge", "status")) or meta.get("updated_at")))
        else:
            # research ticket: the verdict is the deliverable
            return nodes + [close_node(tid, meta, events)]

    nodes.append(deliver_node(tid, meta))
    nodes.append(close_node(tid, meta, events))
    return nodes


def parent_nodes(tid: str, meta: dict[str, Any], mj: dict[str, Any], events: list[dict[str, Any]]) -> tuple[list[dict[str, Any]], list[tuple[str, str]]]:
    status = str(meta.get("status") or "")
    phase = str(meta.get("phase") or "")
    nodes = [intake_node(tid, meta, mj, events)]
    extra_edges: list[tuple[str, str]] = []

    # plan
    pending = api.pending_proposals(tid)
    p_created = first(events, "proposal_created")
    p_approved = last(events, "proposal_approved")
    p_rejected = last(events, "proposal_rejected")
    children = [c for c in api.ticket_ids() if ticket_fs.read_meta_json(c).get("parent") == tid]
    plan_acts: list[dict[str, Any]] = []
    if pending:
        p_state = "waiting_human"
        for p in pending:
            pid = p.get("id") or p.get("proposal")
            plan_acts.append(act("approve", f"确认 {pid}", f"ticket fanout approve --parent {tid} --proposal {pid} --run", human_only=True))
            plan_acts.append(act("reject", f"驳回 {pid}", f"ticket fanout reject --parent {tid} --proposal {pid} --reason \"…\"", human_only=True))
        detail = f"{len(pending)} 份提案待确认"
    elif phase == "plan_rejected" or status == "rejected":
        p_state, detail = "failed", f"驳回：{str((p_rejected or {}).get('reason') or '')[:120]}"
    elif children or p_approved:
        p_state, detail = "done", (f"已确认 {p_approved.get('proposal')}" if p_approved else "直接建子单")
    elif phase == "planning" and runs_by_phase(tid):
        p_state, detail = "running", "规划中"
    else:
        p_state, detail = "pending", None
    nodes.append(node("plan", "plan", "拆分提案", p_state, detail=detail,
                      started_at=ts(p_created) or ts(first(events, "contract")),
                      ended_at=ts(p_approved) if p_state == "done" else None,
                      evidence={"contract_sha256": mj.get("contract_sha256")} if mj.get("contract_sha256") else {},
                      actions=plan_acts, waiting_since=ts(last(events, "proposal_created"))))

    # children
    gates = api._child_gates(tid) if children else {}
    retries = {ev.get("child") for ev in events if ev.get("kind") == "retry"}
    child_ids: list[str] = []
    for c in children:
        cs = api.summary(c)
        cmj = ticket_fs.read_meta_json(c)
        cstat = str(cs.get("status") or "")
        gate = gates.get(c) if (cstat not in TERMINAL and not cs.get("running")) else None
        if cs.get("running") or (cstat == "in_progress" and cs.get("owner") == "worker"):
            st = "running"
        elif cstat in ("shipped", "closed"):
            st = "done"
        elif cstat == "waiting_initiator":
            st = "waiting_human"
        elif cstat == "failed":
            st = "failed"
        elif cstat == "rejected":
            st = "skipped"
        elif gate:
            st = "queued"
        elif cstat == "in_progress" and cs.get("owner") == "human":
            st = "running"
        else:
            st = "pending"
        acts: list[dict[str, Any]] = []
        if st == "failed":
            acts.append(act("retry", "重试", f"ticket run --id {c} --phase auto"))
        if st == "waiting_human":
            acts.append(act("reply", "答复并继续", f"ticket reply --id {c} --decision \"…\" --continue", human_only=True))
        if st in ("running", "waiting_human", "failed"):
            acts.append(act("attach", "接管会话", f"ticket attach --id {c}"))
        milestone = api._latest_milestone(c)
        c_runs = api.run_records(c)
        c_start = min((str(r["started_at"]) for r in c_runs if r.get("started_at")), default=None)
        c_end = max((str(r["ended_at"]) for r in c_runs if r.get("ended_at")), default=None)
        nid = f"child:{c}"
        child_ids.append(nid)
        nodes.append(node(nid, "children", str(cs.get("title") or c), st,
                          detail=(milestone or {}).get("text") or (f"重试过" if c in retries else None),
                          owner=str(cs.get("to") or ""), ticket=c, gate=gate,
                          started_at=c_start or (cs.get("created_at") if st in ("running", "queued") else None),
                          ended_at=c_end if st in ("done", "failed", "skipped") else None,
                          evidence={"runs": [r for v in runs_by_phase(c).values() for r in v],
                                    "scope": cmj.get("scope") or [], "branch": cmj.get("branch"),
                                    "worktree": cmj.get("worktree")},
                          actions=acts, waiting_since=cs.get("updated_at")))
        for dep in cmj.get("depends_on") or []:
            if dep in children:
                extra_edges.append((f"child:{dep}", nid))

    # integrate
    integ = mj.get("integration") if isinstance(mj.get("integration"), dict) else {}
    merges = [ev for ev in events if ev.get("kind") == "merge"]
    conflict = phase == "integration_conflict" or (bool(merges) and merges[-1].get("result") not in (None, "ok", "skipped"))
    if phase == "done_unmerged":
        i_state = "skipped"
    elif phase == "integrating":
        i_state = "running"
    elif phase == "integration_conflict":
        i_state = "waiting_human"
    elif integ or merges:
        i_state = "done" if not conflict else "waiting_human"
    elif phase in ("done", "done_unmerged") or (status in ("shipped", "closed") and children):
        i_state = "skipped" if phase == "done_unmerged" else "done"
    elif status == "rejected":
        i_state = "skipped"
    else:
        i_state = "pending"
    i_acts = []
    if i_state == "waiting_human":
        i_acts.append(act("rerun", "解决冲突后重跑", f"ticket fanout run --parent {tid} --detach"))
    nodes.append(node("integrate", "integrate", "合并", i_state,
                      detail=", ".join(f"{r}: 合入 {len(v.get('merged') or [])}" for r, v in integ.items()) or None,
                      started_at=ts(first(events, "snapshot", "merge")), ended_at=ts(last(events, "merge")) if i_state == "done" else None,
                      evidence={"integration": integ} if integ else {}, actions=i_acts,
                      waiting_since=ts(last(events, "merge"))))

    # verify
    ver = last(events, "verify")
    if phase == "verify_failed":
        v_state = "waiting_human"
    elif ver and ver.get("verdict") == "pass":
        v_state = "done"
    elif ver and ver.get("verdict") == "fail":
        v_state = "failed"
    elif ver and ver.get("verdict") == "skipped" or phase == "done_unmerged":
        v_state = "skipped"
    elif phase == "integrating" and merges:
        v_state = "running"
    elif status == "rejected":
        v_state = "skipped"
    elif status in ("shipped", "closed") and not ver:
        v_state = "skipped"
    else:
        v_state = "pending"
    v_acts = []
    if v_state == "waiting_human":
        v_acts.append(act("rerun", "修复后重跑验收", f"ticket fanout run --parent {tid} --detach"))
    findings = (ver or {}).get("findings") or []
    nodes.append(node("verify", "verify", "独立验收", v_state,
                      detail=(f"verdict {ver.get('verdict')}" + (f" · {len(findings)} 条发现" if findings else "")) if ver else None,
                      ended_at=ts(ver), evidence={"findings": findings[:10]} if findings else {}, actions=v_acts,
                      waiting_since=ts(ver)))

    nodes.append(deliver_node(tid, meta))
    nodes.append(close_node(tid, meta, events))

    # scheduler restart hint when children are stuck with no live scheduler
    sched = api._scheduler_state(tid)
    if not sched.get("alive") and any(n["state"] in ("pending", "queued") for n in nodes if n["stage"] == "children") \
            and status not in TERMINAL and phase not in ("plan_review", "split_review", "planning"):
        nodes[1]["actions"].append(act("schedule", "启动调度", f"ticket fanout run --parent {tid} --detach"))
    return nodes, extra_edges


# ---------------------------------------------------------------- graph

def settle_terminal(meta: dict[str, Any], nodes: list[dict[str, Any]]) -> None:
    """A closed / rejected ticket has nothing in flight: whatever a node was
    still doing when the ticket ended is shown as skipped, not live."""
    if meta.get("status") not in ("closed", "rejected"):
        return
    for n in nodes:
        if n["id"] == "close" or n["state"] not in ("running", "queued", "waiting_human", "pending"):
            continue
        n["detail"] = f"工单结束时仍为「{STATE_ZH[n['state']]}」" + (f" · {n['detail']}" if n.get("detail") else "")
        n["state"] = "skipped"
        n["wall_ms"] = None
        n["waiting_since"] = None
        n["waiting_ms"] = None
        n["actions"] = []
        n["gate"] = None


def build(tid: str) -> dict[str, Any]:
    meta, _body, mj = api.load_meta(tid)
    events = read_events(tid)
    kind = mj.get("kind") or ("child" if mj.get("parent") else "ticket")
    extra_edges: list[tuple[str, str]] = []
    if kind == "parent":
        nodes, extra_edges = parent_nodes(tid, meta, mj, events)
    else:
        nodes = single_nodes(tid, meta, mj, events)

    settle_terminal(meta, nodes)

    # stage order + edges: consecutive stages connect; children fan out / in
    stage_order: list[str] = []
    for n in nodes:
        if n["stage"] not in stage_order:
            stage_order.append(n["stage"])
    edges: list[dict[str, str]] = []
    by_stage = {s: [n["id"] for n in nodes if n["stage"] == s] for s in stage_order}
    dep_targets = {b for _a, b in extra_edges}
    for a, b in zip(stage_order, stage_order[1:]):
        srcs, dsts = by_stage[a], by_stage[b]
        if a == "children":
            # only children that nobody depends on feed the next stage
            dep_sources = {x for x, _y in extra_edges}
            srcs = [s for s in srcs if s not in dep_sources] or srcs
        if b == "children":
            dsts = [d for d in dsts if d not in dep_targets] or dsts
        if a == b:
            continue
        for s in srcs:
            for d in dsts:
                edges.append({"from": s, "to": d})
    # depends_on edges between children
    for a, b in extra_edges:
        edges.append({"from": a, "to": b, "kind": "depends_on"})
    # within one stage, chain nodes in order when the stage is sequential
    for s in ("develop",):
        ids = by_stage.get(s) or []
        for a, b in zip(ids, ids[1:]):
            edges.append({"from": a, "to": b})

    waiting = [n["id"] for n in nodes if n["state"] == "waiting_human"]
    current = next((n["id"] for n in nodes if n["state"] in ("running", "waiting_human", "queued", "failed")), None)
    if current is None and meta.get("status") not in ("closed", "rejected"):
        current = next((n["id"] for n in nodes if n["state"] in ("pending", "untracked")), None)
    return {
        "ticket": {
            "id": tid,
            "title": meta.get("title"),
            "kind": kind,
            "status": meta.get("status"),
            "phase": meta.get("phase"),
            "owner": meta.get("owner"),
            "parent": mj.get("parent"),
        },
        "stages": [{"key": s, "label": STAGE_LABEL.get(s, s), "nodes": by_stage[s]} for s in stage_order],
        "nodes": nodes,
        "edges": edges,
        "current": current,
        "waiting_human": waiting,
        "seq_head": api.seq_head(),
        "observed_at": time.strftime("%Y-%m-%dT%H:%M:%SZ", time.gmtime()),
    }


# ---------------------------------------------------------------- text

MARK = {"pending": "○", "queued": "⧗", "running": "▶", "waiting_human": "⏸", "done": "✓",
        "failed": "✗", "skipped": "–", "untracked": "?"}
STATE_ZH = {"pending": "未开始", "queued": "排队", "running": "运行中", "waiting_human": "等你",
            "done": "完成", "failed": "失败", "skipped": "跳过", "untracked": "未记录"}


def fmt_ms(ms: int | None) -> str:
    if ms is None:
        return ""
    s = ms // 1000
    if s < 60:
        return f"{s}s"
    if s < 3600:
        return f"{s // 60}m"
    if s < 86400:
        return f"{s // 3600}h{(s % 3600) // 60:02d}m"
    return f"{s // 86400}d{(s % 86400) // 3600}h"


def dwidth(text: str) -> int:
    return sum(2 if unicodedata.east_asian_width(ch) in ("W", "F") else 1 for ch in text)


def pad(text: str, width: int) -> str:
    return text + " " * max(0, width - dwidth(text))


def render_text(g: dict[str, Any]) -> str:
    t = g["ticket"]
    lines = [f"{t['id']}  {t.get('title') or ''}",
             f"类型 {t['kind']} · 状态 {t.get('status')} / {t.get('phase')} · 观测 {g['observed_at']} · seq {g['seq_head']}"]
    nodes = {n["id"]: n for n in g["nodes"]}
    deps: dict[str, list[str]] = {}
    for e in g["edges"]:
        if e.get("kind") == "depends_on":
            deps.setdefault(e["to"], []).append(e["from"])
    for st in g["stages"]:
        for i, nid in enumerate(st["nodes"]):
            n = nodes[nid]
            head = f"[{st['label']}]" if i == 0 else ""
            bits = [f"{MARK[n['state']]} {n['label']}", STATE_ZH[n["state"]]]
            if n.get("gate"):
                bits.append(f"gate {n['gate'].get('gate')}" + (f" ({n['gate'].get('detail')})" if n["gate"].get("detail") else ""))
            if n.get("wall_ms") is not None:
                bits.append(fmt_ms(n["wall_ms"]))
            if n.get("waiting_ms") is not None:
                bits.append(f"已等 {fmt_ms(n['waiting_ms'])}")
            if deps.get(nid):
                bits.append("依赖 " + ", ".join(nodes[d]["label"] for d in deps[nid] if d in nodes))
            marker = "→" if nid == g.get("current") else " "
            lines.append(f"{marker} {pad(head, 12)} " + " · ".join(bits))
            if n.get("detail"):
                d = " ".join(str(n["detail"]).split())
                lines.append(f"  {'':<12}   {d if len(d) <= 160 else d[:159] + '…'}")
            for a in n.get("actions") or []:
                lines.append(f"  {'':<12}   ▷ {a['label']}{'（仅人）' if a.get('human_only') else ''}: {a['cli']}")
    if g["waiting_human"]:
        lines.append("等你：" + "、".join(nodes[n]["label"] for n in g["waiting_human"]))
    return "\n".join(lines)


def main(argv: list[str]) -> int:
    mode = argv[0] if argv else "text"
    if mode in ("-h", "--help", "help"):
        print(__doc__)
        return 0
    rest = argv[1:] if mode in ("text", "json") else argv
    if mode not in ("text", "json"):
        mode = "text"
    tid = api.check_tid(api.opt(rest, "--id"))
    if not tid or not (api.root() / "_data" / tid / "ticket.md").is_file():
        print(f"ticket graph: unknown ticket {api.opt(rest, '--id')}", file=sys.stderr)
        return 2
    g = build(tid)
    if mode == "json":
        json.dump(g, sys.stdout, ensure_ascii=False)
        sys.stdout.write("\n")
    else:
        print(render_text(g))
    return 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
