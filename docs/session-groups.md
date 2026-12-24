# Session groups started from a conversation (`wezdeck session spawn`)

One conversation often grows several unrelated tasks. `wezdeck session spawn`
hands them to a group of fresh **interactive** sessions, each in its own
worktree, possibly in different repositories. Skill:
[`session-spawn`](../skills/session-spawn/SKILL.md).

## Where it sits

| | Session group | Ticket fan-out ([`collab.md`](collab.md)) |
| --- | --- | --- |
| Agents | interactive, in the session list | headless workers |
| The user | steers each session | approves the split, reads the result |
| Merge and verify | each session follows its repository | integration step |

## Flow

1. The agent writes a plan (JSON: group, background, tasks).
2. `spawn --plan FILE` validates it, prints the tasks and the conflicts it can
   see (same files, same environment, uncommitted work), and a code. Nothing
   is created.
   The preview is also kept as a **proposal**, shown as a card on the leading
   session's web page (below).
3. The user agrees, in chat or on the card. In chat,
   `spawn --plan FILE --confirm CODE` starts the sessions. The code is a hash
   of the resolved plan and the leading session, so an edited plan is refused.
   A proposal starts once, wherever it is confirmed: afterwards `--confirm`
   answers which group it already started.
4. `session group GROUP_ID` shows each member's state from the session list
   (`--json` for scripts). `spawn --retry GROUP_ID` starts failed members.

Launching goes through the same `session.new` code as the web console, in the
command's own process, or in the relay when the card started it. Checkouts are cut one after another (they share the
repository's creation lock), then the agents boot side by side. The leading
session's own variables (resume id, profile, pane) are dropped first.

## On the web

**Proposal card** (`web/src/features/session-spawn-card.tsx`), where the
agent's question card sits. Per task: tick it, or open it to change the goal,
the starting point (the leader's own repository only) and the agent; the rest
of the handoff stays the agent's. Unticking a task takes off the tasks waiting
for it, ticking one brings along what it waits for. Edits last for the page's
life. A newer preview of the same session replaces the card; it leaves after
7 days. 不拆了 removes the card; the chat can still confirm the same plan.

Keys: `p` (or `Shift+Tab` from the composer) goes to the card, `↑` `↓` move,
`Space` ticks, `e` opens or folds a task, `Ctrl+Enter` starts (from a field
too), `Esc` folds the open task, then lets go.

**Group row** (`session-spawn-rows.tsx`, `takeSpawnGroups` in
`session-chats.ts`). The host marks each card with `spawn_group` and
`spawn_order`, so a group is one row across repositories. Folded, it counts
states (1 等你确认 · 1 进行中); open, it lists members in plan order, each led by
its repository's avatar (no repository name on the row or the open header). A member is the list's ordinary row (`session-row.tsx`, indented, smaller avatar): the dot says its state, no word does. Members without a session yet come last: 创建中, 启动失败
(重试 / 移除) or 启动中断 (移除 only: the session may exist). Before any member
has a session the group stands above the list. A checkout added by
在此组新建会话 in the source session's repository carries only the name, so it
joins when a member of its repository is there. Down to one session with nothing pending, it is an
ordinary row again.

**处理完 (or 稍后) on a member** takes it out of the group's row into 已处理, like a
session of its own (`partOf`, `session-view-groups.ts`); its next event brings
it back. Several handled members are one group row there. A quiet
member nobody put away stays in the group. The group row counts
only the members still in it.

**在此组新建会话 in another repository** (`session_group_join.go`). The form
starts on the source session's repository and any other can be picked. The new
session then starts from that repository's latest mainline and is recorded as
a member (`web-…`) of the source's group; a source in no recorded group gets
one, with itself as first member. A failed start stays in the group as
启动失败; sending it again from its page replaces that row.

## Decisions

- **Base is the latest mainline** unless the plan says `current`. The web's
  在此组新建会话 cuts from the source session's commit (same repository); for an unrelated task
  that would carry along changes it has nothing to do with.
- **The group has its own id.** Membership by branch description
  ([`remote-sessions.md`](remote-sessions.md#session-rpcs)) works inside one
  repository only. The description is still written: it is the name the row
  shows, and it survives a member switching branches
  ([`workspaces.md`](workspaces.md) › Purpose). Renaming the group in the web does not rename the record.
- **The leader joins the row** only when its checkout has no purpose of its
  own and is not the main checkout.
- **A session sits in one row.** Split from a member of an older group, it
  leads the newer group's row and leaves the older one.
- **Memory is checked before starting**: 1500 MB per session
  (`WEZDECK_SPAWN_MEM_MB`) plus a 2048 MB floor. At most 6 tasks.

## State and signals

- `~/.local/state/wezdeck/session-groups.json` (0600, the last 100 groups;
  `WEZDECK_SESSION_GROUPS_FILE` overrides): leader, members, handoff text,
  stage `planned` / `starting` / `done` (running) / `failed` / `dropped`
  (removed on the web), and the open proposals (at most 20). A member left at
  `starting` lost its command mid-launch; retry skips it because the session
  may exist, and the web calls it interrupted after 10 minutes. Members are
  written one at a time under the file lock, so a web retry and a running
  command do not undo each other.
- `relay.log`: `session_spawn` (preview; launch with task, failure and time
  counts; `action=web_start` / `web_dismiss` / `web_retry` / `web_drop` with
  the outcome), plus one `session_new` / `session_group_new` row per member, and
  `session_group_join` for a session added from another repository. No
  handoff text is logged. The browser traces `session-spawn` with the op.

## Not built yet

- Starting or waking a member when its dependency finishes.
- Queueing sessions for a shared environment (test, pre, a PFB).
