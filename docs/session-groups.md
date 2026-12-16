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
3. The user agrees; `spawn --plan FILE --confirm CODE` starts the sessions.
   The code is a hash of the resolved plan and the leading session, so an
   edited plan is refused, and one confirmation starts its tasks only once.
4. `session group GROUP_ID` shows each member's state from the session list
   (`--json` for scripts). `spawn --retry GROUP_ID` starts failed members.

Launching goes through the same `session.new` code as the web console, in the
command's own process: the web list shows a member once it has registered, not
while it is being created. Checkouts are cut one after another (they share the
repository's creation lock), then the agents boot side by side. The leading
session's own variables (resume id, profile, pane) are dropped first.

## Decisions

- **Base is the latest mainline** unless the plan says `current`. The web's
  在此组新建会话 cuts from the source session's commit; for an unrelated task
  that would carry along changes it has nothing to do with.
- **The group has its own id.** Membership by branch description
  ([`remote-sessions.md`](remote-sessions.md#session-rpcs)) works inside one
  repository only. The description is still written, so members in one
  repository share a list row and members elsewhere show the same name.
  Renaming the group in the web does not rename the record.
- **The leader joins the row** only when its checkout has no purpose of its
  own and is not the main checkout.
- **Memory is checked before starting**: 1500 MB per session
  (`WEZDECK_SPAWN_MEM_MB`) plus a 2048 MB floor. At most 6 tasks.

## State and signals

- `~/.local/state/wezdeck/session-groups.json` (0600, the last 100 groups;
  `WEZDECK_SESSION_GROUPS_FILE` overrides): leader, members, handoff text,
  stage `planned` / `starting` / `done` (running) / `failed`. A member left at
  `starting` lost its command mid-launch; retry skips it because the session
  may exist.
- `relay.log`: `session_spawn` (preview; launch with task, failure and time
  counts), plus one `session_new` / `session_group_new` row per member. No
  handoff text is logged.

## Not built yet

- A proposal card and group progress in the web console; one row for a group
  across repositories.
- Starting or waking a member when its dependency finishes.
- Queueing sessions for a shared environment (test, pre, a PFB).
