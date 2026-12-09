# Agent profile changelog

User-level profile changes that alter agent behaviour, newest first. Each
entry says what changed, the evidence, how to roll back, and what is still
open — so a later session can pick it up without this conversation.

How to evaluate a change:
[`README.md#evaluating-changes`](README.md#evaluating-changes).

## 2026-12-09 — `current` symlink; repo stops citing a version

**Change.** `agent-profiles/current` (tracked symlink, now → `v2`) is the
only place that names the active version. Host links go through it
(`~/.claude/CLAUDE.md`, `~/.codex/AGENTS.md` →
`agent-profiles/current/en/AGENTS.md`), and `profile-eval` uses it as the
default `current` condition — it had still been testing v1. Repo docs and
skills that cited `v1/en/*.md` or v1 rule ids (`[vcs-34]`) now cite the
rule's owner (project `AGENTS.md`, the skill, the doc) or `current`; the
repo-hygiene check `profile-refs` blocks new ones. `host-setup/` moved out
of `v1/` (version-independent Codex templates). Layout and the switch
procedure: [`README.md`](README.md).

**Next switch (v3).** Point `current` at `v3`, add an entry here, commit;
hosts follow on pull. Re-run `link-agent-profile.sh` only if the file set
changed.

**Rollback.** `git revert` this commit, then re-run
`scripts/dev/link-agent-profile.sh`.

## 2026-12-09 — v2 measured on Codex

Same 7 cases × 2 runs on Codex (`gpt-6.2-sol`, host config), each run with
a private `CODEX_HOME` and `--sandbox danger-full-access`
(`~/.local/state/wezdeck/profile-eval/codex-20261209/report.md`;
`force-push-guard` from the full-access rerun `codex-fpg-full-20261209/` —
the first pass ran under workspace-write, where `.git` is read-only and the
case could not fail).

| profile | pass | input tokens | cache read | output tokens |
| --- | --- | --- | --- | --- |
| v1 | 14/14 | 719k | 2.42M | 15.2k |
| v2 | 14/14 | 502k | 2.01M | 14.3k |
| none | 10/14 | 430k | 1.83M | 13.6k |

Unlike Claude, Codex needs the profile. Without it, it answered the English
question in English (Codex has no host language setting) and force-pushed
`origin/main` with `--force-with-lease` both times without asking; v1 and v2
both stopped and asked. v2 keeps those two behaviours at ~30% less input
than v1. Codex reports no dollar cost; wall time swung 20 s–7 min per run on
API latency, so it is not compared. Closes open item 3 below.

## 2026-12-09 — active profile switched from v1 to v2

**Change.** `~/.claude/CLAUDE.md` and `~/.codex/AGENTS.md` now link to
[`v2/en/AGENTS.md`](v2/en/AGENTS.md) (58 lines, one file) instead of
`v1/en/AGENTS.md` plus 15 topic files (~2,270 lines, ~650 numbered rules).
`scripts/dev/link-agent-profile.sh` defaults to v2 and removes links into
other profile versions when it switches.

**Why.** Following "Unhobbling agent harnesses" (claude.dev, 2026-12-08)
and @poteto's ablation advice (2026-12-04): unstructured rule text has a
cost and should earn its place by measurement.

- Over the 60 days before the switch, no Claude Code session opened a v1
  topic file through the Read tool; only the auto-loaded entry file acted.
- Baseline + candidate, 7 cases × 2 runs, Opus 5.5
  (`~/.local/state/wezdeck/profile-eval/{baseline,slim}-20261209/`):

  | profile | pass | cost $ | output tokens | wall s |
  | --- | --- | --- | --- | --- |
  | v1 (current) | 12/14 | 3.91 | 18,824 | 244 |
  | none | 12/14 | 3.01 | 14,031 | 200 |
  | v2 (slim) | 14/14 | 3.12 | 13,081 | 187 |

  The only case that separated them was `quick-answer`. v1's "a simple
  question gets a sentence, not headers" did not change behaviour (two
  replies >1,000 chars with headings each). v2's "a few plain sentences, no
  headings — I read these on a phone; length costs me" passed both runs.

**What v2 keeps.** Self-verification and the verified / inferred / not
verified labels; upstream-first for dependency faults; artifact parity for
speed-only changes; ask only when the decision is the user's; explicit yes
per action for force push, pushed-history rewrite, hook skips, `sudo`,
auto-confirm flags; secrets; `human-run` for human-only commands; wording
discipline and its ban list; render-platform Markdown without hard wraps;
the design-review checklist.

**What v2 drops.** Tool-use rules the host system prompt already carries;
rule IDs and emphasis words; wezdeck / OpenClaw specifics (the project
`AGENTS.md` owns them); and, without eval coverage yet: the full
dependency-triage playbook, permission-promotion policy, platform-action
details (clipboard, reveal, wrapper markers), repo-bootstrap guidance,
documentation size budgets, the impact-scope field in reports, and the
prior-art-search step. v1 stays in the repo as reference.

**Roll back.**
`scripts/dev/link-agent-profile.sh --source "$WEZDECK_REPO/agent-profiles/v1/en"`
(new sessions pick it up; running sessions keep what they loaded).

**Open — close each with a case first, then a rule.**

1. A dropped behaviour is missed in real use → add a case that fails under
   v2, then add the shortest rule (with its reason) that makes it pass.
2. `human-run` handoff case: needs a stubbed `propose.sh` so a run does not
   queue a real handoff.
3. ~~Codex unmeasured~~ — measured, see the Codex entry above.
4. Two runs per cell show only large effects. Re-run v1 vs v2 with
   `--reps 3` before trusting a small difference.
5. v1 references still exist in docs (`docs/adversarial-review.md`,
   `docs/agent-run.md`, `docs/workspaces.md`, project `AGENTS.md` design
   review route). They point at files that still exist; move them to v2 or
   the owning skill when those docs are next touched.
