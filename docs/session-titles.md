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
non-harness user turns, the first two substantive ones while the title is
young (≤20 user turns since it was named; after that the input says
「set at user turn N; M since」 instead, because the opening anchored a
drifting session to its first task for 109 turns, 2026-12-10), the latest 8
steps under the current title, the branch, the last few titles and the
latest assistant reply snippet, and calls
`scripts/runtime/session-autotitle.sh` (which routes single-shot host CLI
invocation through `skills/adversarial-review/lib/provider.sh`, automatically
skipping any agent profile marked `disabled` in `~/.config/wezdeck/agent-profiles/`
and resolving fnm/nvm/user bin dirs so `grok` / `codex` / `claude` work under
systemd's minimal `PATH`, overridable via `WEZDECK_AUTOTITLE_PROVIDER`).
A platform session reference (`[wezdeck 会话] …` plus its `session_id` /
`transcript` / `cwd` / `tmux` lines, `remote_reference.go`) collapses to
「（引用了另一个会话）」 before the prompt (`stripSessionReferences`) — fed raw,
its title line became the referencing session's title. The title names the
session's current overall goal, not the current step (the list preview shows
that): the prompt answers `UNCHANGED` for later steps of the same change
(verify, merge, release, a note to a colleague about the same feature, bug,
PR or branch), `REFINE: <title>` when polishing it or broadening it over a
run of related work, or a new title (`SHIFT: <title>` or plain line) when the
recent messages and steps are about something the title does not name —
landing a different PR is a new goal even though the verbs match. A shift
away from an existing title is held as `pending` (`pending_at`) and applied
when another evaluation within 30 minutes proposes a shift again; an
`UNCHANGED` in between keeps it (log `outcome=unchanged pending=kept|expired|none`;
before 2026-12-10 it dropped it, so one session sat at its turn-3 title for
112 turns with 1 pending in ~70 evaluations). First titles and a manual
refresh apply at once; a manual refresh also tells the CLI the user asked for
it, so it decides afresh instead of leaning on `UNCHANGED`. Replaying a
15-turn hotfix session (2026-12-02) went from 10 titles to 1; replaying two
single-goal sessions on the 2026-12-10 prompt kept their titles (5 of 6
`UNCHANGED`, 1 `REFINE`) while the drifted one proposed a shift 3 of 3. Because the title now holds still, the CLI also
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

## Re-title from recent work

会话信息 › 任务轨迹 › 按最新进展重新命名 (`session-retitle.tsx`) is the user's
way to correct a stale title without fixing it. Opening it calls
`session.autotitle.update {op:suggest}`: the host builds the same input as a
manual refresh and runs `session-autotitle.sh --mode suggest`
(`session-autotitle-suggest-prompt.md`), which answers 3 candidates — the
current goal, a broader one over the recent run of work, an alternative
(`session_autotitle_suggest.go`, ~10–15 s, synchronous). A guidance line
(`hint`, e.g. 「标题带上项目名」) regenerates them with
`User guidance (follow it): …` leading the input; it is used for that one
request and never stored. Picking a candidate calls `{op:apply}`: a manual
name is handed back first (as 恢复自动标题 does), the title is saved unlocked
with the current turn count and digest, and 任务轨迹 records it as 选定
(`source: guided`). Background auto-titling then carries on from it.
Keyboard: the guidance field is focused on open, `Enter` regenerates, `Tab`
reaches a candidate, `Esc` closes the panel. Logs: `trigger=suggest
outcome=suggested count=N hint=true|false` (or `error` / `timeout`) and
`trigger=guided outcome=applied`.

