# Ticket flow graph (`ticket graph`)

Status (2026-12-01): **P0 live** — projection + `ticket api graph` + text view.
Dogfood ticket: `req-20261201-131628-1178c5` (this feature is developed and
then exercised through its own flow). Ticket model, scheduler and read
contract: [`collab.md`](collab.md).

## Why

A ticket's path from intake to production was spread over the ticket list,
the delivery card, `fanout status` and logs. Nothing answered "where is this
ticket, who holds the ball, and what can be done right now?" in one place,
and the part after verification (push → MR → merge → release → close) was
not recorded at all: the delivery card only sent free text to the manager
session.

## Decisions

| # | Decision | Why |
| --- | --- | --- |
| G1 | The graph is a **projection** of `ticket.md` / `meta.json` / `events.jsonl` / `proposals.json` / run records (`lib/graph.py`); it never writes | A second state machine would drift from the store |
| G2 | Fixed stage template per kind; children expand dynamically; no workflow editor | The scheduler already owns the flow; a drawn graph would be a second source |
| G3 | Every node lists `actions` with the exact `ticket` command; `human_only` marks approve / reject / reply | A manager session reads the same graph and never guesses a command; approvals stay with the human |
| G4 | Delivery is a node from day one, state `untracked` until delivery events exist | Shows the blind spot instead of hiding it |
| G5 | A closed / rejected ticket settles leftover live states to `skipped` ("工单结束时仍为…") | Old tickets closed mid-phase must not render as running |

## Model

Stages by kind:

| Kind | Stages |
| --- | --- |
| ticket (Mode 3 worker) | 来源 → 调研 → 开发(实现) → 上线 → 收尾 |
| ticket (Mode 2 session claim, no runs) | 来源 → 开发(会话开发) → 上线 → 收尾 |
| research | 来源 → 调研 → 收尾 |
| parent | 来源 → 拆分 → 子单执行 (one node per child, `depends_on` edges) → 集成 → 独立验收 → 上线 → 收尾 |

Node states: `pending` · `queued` (with the scheduler `gate`) · `running` ·
`waiting_human` · `done` · `failed` · `skipped` · `untracked`.
Running / queued nodes carry `wall_ms`; waiting nodes carry `waiting_since` /
`waiting_ms` (how long the ball has been with you) instead. Children take
their timing from run records, not from ticket `updated_at`.

`current` is the first running / waiting / queued / failed node (else the
first pending one; `null` once the ticket is closed). `waiting_human` lists
every node that needs you.

Actions by node (`verb` → command):

| Node state | Verbs |
| --- | --- |
| research pending on a `submitted` ticket | `run`, `claim` |
| research / implement / session / child waiting | `reply` (human only); children also `attach` |
| plan with pending proposals | `approve` (`--run`), `reject` — human only |
| failed implement / child | `retry`; failed child also `attach` |
| integrate conflict, verify failed | `rerun` (`fanout run --parent … --detach`) |
| children pending with no live scheduler | `schedule` on the plan node |
| shipped ticket | `close` on 收尾 |

## Surfaces

- `ticket graph --id ID` — text for people and manager sessions: one line
  per node with state, gate, time and dependencies; `→` marks `current`;
  `▷` lines give the commands; a final `等你：…` line.
- `ticket api graph --id ID` — JSON (`schema/graph.schema.json`, capability
  `graph` in `api health`).

## Verification

- `skills/agent-collab/test.sh`: Mode 3 stages and edge chain, submitted →
  `run`/`claim`, session claim → waiting (wait time + reply) → closed
  settles, unknown id, schema.
- `skills/agent-collab/test-fanout.sh`: pending draft (human-only approve
  with `--run`), done_unmerged parent, `depends_on` edges, challenged child
  with blocked dependent, merge conflict, verify fail findings, fe1 origin
  on intake.
- All tickets in the live store project without error and validate against
  the schema (99 on 2026-12-01).

## Next

| Phase | Scope | Exit |
| --- | --- | --- |
| P1 | Web graph view (reuse `@xyflow/react` from `features/architecture/flow-canvas.tsx`), node detail reusing run / diff / proposal parts; phone falls back to a vertical node list; keyboard node navigation | CDP keyboard path; device `diag` |
| P2 | Node actions from Web and manager session (same verbs), stale-graph guard via `seq_head`; `category=collab event=node_action` | red-green per verb; one real ticket retried and replied |
| P3 | Delivery events (`delivery_push`, `mr_opened`, `mr_merged`, `release_*`, `recycled`), MR / release status on view + low-frequency scheduler check | one fe1 flag ticket end to end |
| P4 | All-ticket overview (one mini pipeline per open ticket) | every open ticket's blocker visible on one screen |

Dogfood findings so far:

- The Web manager session starts with the machine default profile
  (`MANAGED_AGENT_PROFILE` in `wezterm-x/local/shared.env`, `codex` here)
  with no way to choose one on start, although `ticket.manager.start`
  accepts `profile`.
