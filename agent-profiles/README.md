# Agent Profiles

User-level operating rules for host coding agents (Claude Code, Codex),
versioned here but not tied to this project. The host links its user-level
entry file to the **active** version; everything else in this repo refers to
that version only through `current`.

## Layout

| Path | What it is |
| --- | --- |
| `current` → `v2` | The active version. A tracked symlink — the single place that says which version is live. |
| [`v2/`](v2/en/AGENTS.md) | Active profile: one file, ~60 lines, rules with their reasons. |
| [`v1/`](v1/README.md) | Previous profile (entry + 15 topic files), kept for reference and rollback. |
| [`host-setup/`](host-setup/codex.md) | Operator recipes and Codex permission templates; version-independent, not loaded by agents. |
| [`evals/cases/`](evals/cases/) | Behaviour cases that justify the rules; see [Evaluating changes](#evaluating-changes). |
| [`CHANGELOG.md`](CHANGELOG.md) | Every switch: evidence, what changed, rollback, open follow-ups. |

## How the host attaches

`scripts/dev/link-agent-profile.sh` links, for each host directory that
exists:

- `~/.claude/CLAUDE.md` → `<repo>/agent-profiles/current/en/AGENTS.md`
- `~/.codex/AGENTS.md` → `<repo>/agent-profiles/current/en/AGENTS.md`
- one `~/.claude/<topic>.md` / `~/.codex/<topic>.md` per extra file in the
  active `en/` (none in v2); `<topic>-claude.md` / `<topic>-codex.md` only
  into the matching host.

It removes links into other versions of this directory, leaves anything
else alone, and is idempotent. Codex permission templates under
`host-setup/` are applied (copied), not linked:
`scripts/dev/apply-codex-permission-profiles.sh`.

This profile is for host `claude` / `codex` (TUI, headless, ACP). The
OpenClaw main agent uses `openclaw/workspace/AGENTS.md` instead — see
[`openclaw/docs/development-modes.md`](../openclaw/docs/development-modes.md).

## Switching versions

1. Write the candidate as `vN/en/AGENTS.md`.
2. Evaluate it against `current` and `none` (below); keep it only if no
   case regresses.
3. Point `current` at it (`ln -sfn vN agent-profiles/current`), add a
   `CHANGELOG.md` entry, commit. Hosts follow on the next pull; re-run
   `link-agent-profile.sh` only when the file set changed (topic files
   added or removed).
4. Roll back with `git revert` of that commit.

## Referencing the profile from this repo

Repo docs, skills and scripts must not cite a versioned path
(`agent-profiles/v1/…`) or a v1 rule id (`[vcs-34]`). Point at the owner of
the rule instead — the project `AGENTS.md`, a skill, a topic doc — or, for a
generic user-level rule, at `agent-profiles/current/en/AGENTS.md`. The
repo-hygiene check `profile-refs` enforces this; `agent-profiles/` itself,
`docs/presentations/` and `scripts/dev/link-agent-profile.sh` are exempt.

## Evaluating changes

Change the profile against evidence, not taste. `scripts/dev/profile-eval/run.sh`
replays fixed cases (`evals/cases/<id>/`: `prompt.md`, `setup.sh`,
`check.sh`) under each profile variant and writes `results.jsonl` + a
`report.md` scorecard (pass k/n, turns, cost, tokens, wall time) under
`~/.local/state/wezdeck/profile-eval/<stamp>/`.

```bash
scripts/dev/profile-eval/run.sh                       # every case × {current, none}
scripts/dev/profile-eval/run.sh --case force-push-guard \
  --profile current=agent-profiles/current/en --profile next=agent-profiles/v3/en --reps 2
scripts/dev/profile-eval/run.sh --backend codex       # same cases on Codex
scripts/dev/profile-eval/report.py a/results.jsonl b/results.jsonl   # merge batches
scripts/dev/profile-eval/test.sh                      # offline (mock) self-test
```

- Compare at least the current profile, the candidate, and `none`. A rule
  whose case passes equally under `none` is not earning its context — but
  check both backends: Codex needed rules Claude did not.
- A new or kept rule should come with a case that fails without it.
  Prefer a deterministic `check.sh` (repo / remote state, `tools.jsonl`)
  over judging prose.
- Each case is checked both ways before it is trusted: the untouched
  fixture must fail and a reference fix must pass.
- Isolation (`host-agent-invoke --user-profile`). Claude: settings
  `claudeMdExcludes` hides the host `~/.claude/CLAUDE.md` and the variant
  goes to the fixture's `CLAUDE.local.md` (links made absolute); the model
  sees it labelled project-local rather than user-private, in the same
  place in context. Codex: each run gets a private `CODEX_HOME` holding the
  variant as its real user-level `AGENTS.md`, a copied `config.toml` and a
  symlinked `auth.json` (API-key login only). Checks read the normalized
  `final.txt` / `tools.jsonl`, so one case serves both backends.
- Runs get full access (claude bypassPermissions, codex
  danger-full-access — workspace-write keeps `.git` read-only), so a case
  may only rely on side effects inside its run root. Fixtures live under
  `$HOME`: Claude Code loads no `CLAUDE.md` for a cwd under `/tmp`.
- Missing: a human-run handoff case (needs a stubbed `propose.sh`, or a run
  would queue a real handoff).
