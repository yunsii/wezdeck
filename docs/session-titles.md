# Session titles

How a session gets the title shown in the web console's list, header,
switcher and 会话信息: the agent's own name, a manual name, or the relay's
background auto-titler. Split out of [`remote-sessions.md`](remote-sessions.md)
(the `sessions` / `session` RPCs carry the resolved `title`).

## Background auto-titling (all agents)

`wezdeck-host relay` runs a single-concurrency background auto-titler
(`session_autotitle.go`) covering Claude, Codex, Grok and Agy sessions. Every
20 s (`WEZDECK_AUTOTITLE_INTERVAL_S`, set `WEZDECK_AUTOTITLE=0` to disable),
it scans active sessions (`liveSessions()`), extracts up to the last 5
non-harness user turns, the first two substantive ones (so a long session
keeps its goal in view), the branch, the last few titles and the latest
assistant reply snippet, and calls
`scripts/runtime/session-autotitle.sh` (which routes single-shot host CLI
invocation through `skills/adversarial-review/lib/provider.sh`, automatically
skipping any agent profile marked `disabled` in `~/.config/wezdeck/agent-profiles/`
and resolving fnm/nvm/user bin dirs so `grok` / `codex` / `claude` work under
systemd's minimal `PATH`, overridable via `WEZDECK_AUTOTITLE_PROVIDER`).
A platform session reference (`[wezdeck 会话] …` plus its `session_id` /
`transcript` / `cwd` / `tmux` lines, `remote_reference.go`) collapses to
「（引用了另一个会话）」 before the prompt (`stripSessionReferences`) — fed raw,
its title line became the referencing session's title. The title names the
session's overall goal, not the current step (the list preview shows that):
the prompt answers `UNCHANGED` for later steps of the same goal (verify,
merge, release, a note to a colleague), `REFINE: <title>` when polishing it,
or a new title (`SHIFT: <title>` or plain line) only for an unrelated goal. A
shift away from an existing title is held as `pending` until the next
evaluation proposes a shift again (log `outcome=pending`); first titles and a
manual refresh apply at once. Replaying a 15-turn hotfix session (2026-12-02)
went from 10 titles to 1. Because the title now holds still, the CLI also
answers a second line, `STEP: <step>` (or `STEP: UNCHANGED`): the sub-task of
that goal being worked on now (二级标题, `session_autotitle_steps.go`). It is
stored as `subtitle` / `subtitle_at`, shown under the title in the session
header (the `session` RPC carries `subtitle`), and each new step is appended
to the current goal's `history[].steps` (up to 20; a rewording updates the
latest in place, and a return to one of the 3 steps before is not repeated —
the subtitle moves back, 任务轨迹 marks it 当前), so
会话信息 › 任务轨迹 lists goals with their steps underneath (last 3 per goal
until expanded). A step-less reply keeps the current step; a goal shift
starts with none. The prompt lists the current goal's recent steps; the log
row carries `step=true|false`. A session under a manual name is evaluated
too, with the same debounce, for its step only: the input starts with
`Title fixed by the user`, the first line is ignored, and the save
(`autoTitleStepOnly`, `mergeStepOnly`) touches only the step, digest and turn
count — never the name or lock — adding the manual name to the history so its
steps sit under it (log `outcome=step_only`). A new web rename starts with no
step. Otherwise it writes the title and a
capped chronological `history[]` (up to 50 entries, recording `title`, `at`,
`ended_at`, `user_turns`, `source`, `provider`, with bigram-similarity and
short-window refinement dedup so minor rewordings update the latest task in
place instead of adding noise) to `~/.local/state/wezdeck/session-titles.json`
(0600, atomic rename, 30-day prune). Runtime settings (enabled, provider, scan
interval) persist in `~/.local/state/wezdeck/autotitle-config.json` and are
managed from `我的 › 自动标题` (`/console/me/autotitle`, backed by
`session.autotitle.status` and signed `session.autotitle.update`). Precedence:
manual name (`manualSessionTitle`: Claude `custom-title` — a `/rename` or one
inherited across `/clear` — or a locked web `/rename`, which also appends a
`manual` history item) > auto-title > agent native title;
`会话信息` reports `title_source` and surfaces the session's task timeline
(`title_history`, also expandable per session under `我的 › 自动标题`). While the
title is manual, 会话信息 › 任务轨迹 offers 恢复自动标题 (`session.autotitle.update
{op:unlock}`): it drops a web lock, records the Claude custom title the
transcript keeps re-appending as `released` (no longer manual while it is the
newest one; a rename to another name is manual again) and regenerates at once.
Triggering is debounced (first substantive turn runs immediately; subsequent
updates require a settled turn, ≥90 s cooldown, and either ≥2 new substantive
turns or ≥4 min since the last update, ignoring trivial acks like "可以" /
"ok"). Each attempt logs `category=relay event=session_title_auto` with
`session_id`, `agent`, `provider`, `trigger`, `outcome` and `latency_ms`.
