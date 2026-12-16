---
name: session-spawn
description: >
  Split the current conversation into a group of parallel interactive sessions,
  each with its own worktree and a written handoff, across repositories
  (platform skill). Use when the user says 拆开并行 / 分几个会话做 / 开一组会话 /
  并行处理这些任务 / 拆成会话组, or asks how a group they split is doing
  (那组会话怎么样了). Also propose it, in one line and without running anything,
  when a conversation has piled up unrelated tasks. Never start sessions before
  the user confirmed the printed plan. Background headless workers with merge
  and verify are agent-collab (`ticket fanout`), not this skill.
---

# session-spawn (platform skill)

CLI: `wezdeck session spawn` / `wezdeck session group`. Policy and data:
`docs/session-groups.md` in the wezdeck checkout.

## When to use which

| The work | Use |
| --- | --- |
| Tasks the user wants to steer, unclear edges, several repos | **this skill** |
| Well-bounded changes nobody needs to watch, merged and verified together | `agent-collab` fan-out |
| One read-only question | a subagent in this conversation |

Do not split steps that must happen one after another: that is one session.
Propose a split at most once per new topic; if the user passes, drop it.

## Steps

1. **Collect the tasks** from this conversation. Keep the one the user is in
   the middle of here; split off the others. Commit work a follow-up needs.
2. **Write the plan** to a file in your scratch directory:

   ```json
   {
     "group": "构建与性能",
     "background": "shared facts every session needs",
     "tasks": [
       {
         "key": "next-upgrade",
         "title": "升级 Next",
         "repo": "ai-video-collection",
         "goal": "one result, not a list of steps",
         "context": "what was tried, what was measured, links",
         "decisions": ["what the user already decided, so it is not asked again"],
         "files": ["web/next.config.js"],
         "done": ["how the session knows it is finished"],
         "base": "origin",
         "depends_on": [],
         "env": ["test"]
       }
     ]
   }
   ```

   - `repo`: directory name, web label, or path of a repository in use.
   - `base`: `origin` (default, latest mainline). `current` starts from this
     session's last commit; only for follow-up work in the same repository.
   - `files` and `env` (test, pre, a PFB name) drive the conflict warnings.
   - `agent`: omit to follow the repository's default.
   - The new session has not read this conversation. Put in what it would
     otherwise ask the user: decisions, numbers, dead ends. State a fact only
     if you checked it. No secrets.
3. **Preview**: `wezdeck session spawn --plan FILE`. Nothing starts. Relay the
   list and every warning to the user and ask whether to start. The same
   proposal is a card on this session's web page, where the user can untick,
   edit and start it.
4. **After the user agrees**:
   `wezdeck session spawn --plan FILE --confirm CODE` with a 10-minute
   timeout. An edited plan needs a new preview and a new yes. The answer
   "already started group …" means the user started it on the web: that is
   success, report it with `wezdeck session group GROUP_ID`.
5. **Report** what started and what failed. `--retry GROUP_ID` starts only the
   failed ones. A member stuck at 启动中断 may exist already: look before
   starting it again by hand.

Later: `wezdeck session group` lists groups, `wezdeck session group GROUP_ID`
shows where each session stands.

## Limits

- Merge, deploy and release stay the user's decision in every session.
- Dependencies and shared environments are written into the handoff only.
  Nothing wakes a waiting session or queues a deployment.
- At most 6 sessions at once; refused when memory is short.
