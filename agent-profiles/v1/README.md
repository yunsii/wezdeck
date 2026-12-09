# Agent Profile v1

> Superseded on 2026-12-09 by [`../v2/en/AGENTS.md`](../v2/en/AGENTS.md); kept for
> reference and rollback. Why and how: [`../CHANGELOG.md`](../CHANGELOG.md).

This directory contains a versioned user-level agent profile.

## Purpose

This profile defines stable personal operating rules for coding agents across repositories.
It is stored in a repository for versioning and reuse, but it is not tied to any single project.

Use this package when a coding agent needs user-level defaults for execution style, validation discipline, refactor behavior, automation strategy, documentation structure, and reporting.

## Layout

- [en/AGENTS.md](./en/AGENTS.md): entrypoint

Topic files under `en/`:

- [en/validation.md](./en/validation.md) — includes **adversarial review** (agent-operated platform skill; single source `skills/adversarial-review/`, user-level links via `link-platform-skills.sh`)
- [en/implementation.md](./en/implementation.md)
- [en/refactor.md](./en/refactor.md)
- [en/automation.md](./en/automation.md)
- [en/tool-use.md](./en/tool-use.md)
- [en/dependency-triage.md](./en/dependency-triage.md) — dependency / upstream / internal-service fault triage playbook (includes out-of-branch → mainline gate)
- [en/documentation.md](./en/documentation.md)
- [en/platform-actions.md](./en/platform-actions.md)
- [en/vcs.md](./en/vcs.md)
- [en/reporting.md](./en/reporting.md)
- [en/preferences.md](./en/preferences.md)
- [en/permissions.md](./en/permissions.md)

Host adapter files (linked only into the matching host's target by
`scripts/dev/link-agent-profile.sh`):

- [en/permissions-claude.md](./en/permissions-claude.md)

## Design Notes

Per-topic design rationale lives under `notes/` and is not loaded by
agents — reference material for maintainers.

- [notes/permissions-design.md](./notes/permissions-design.md) — why
  the `permissions` topic was added, why it was split into a
  host-agnostic core plus a Claude Code adapter, why no
  `permissions-codex.md` exists, and the recurrence-gate /
  decline-memory rationale.

## Host Setup

Operator-facing recipes for configuring an agent host. Not loaded by
agents; consult when setting up a CLI tool or rotating machines.

- [host-setup/codex.md](./host-setup/codex.md) — Codex CLI
  (`~/.codex/config.toml`) tuning: approval policy × sandbox mode,
  profiles, writable roots, env policy, MCP mirroring, notify hook.
- [host-setup/auto.config.toml](./host-setup/auto.config.toml) and
  [host-setup/full-access.config.toml](./host-setup/full-access.config.toml) —
  thin Codex permission templates; apply them with
  `scripts/dev/apply-codex-permission-profiles.sh` into host-owned regular
  files under `CODEX_HOME` (do not symlink — Codex writes runtime keys back
  into the active profile file).

Each topic file carries YAML frontmatter (`name`, `scope`, `triggers`, `tags`) so agents or tools can index and load on demand.
Each rule carries a stable identifier of the form `[<topic>-NN]` so feedback, memory entries, and reviewers can reference rules precisely.

## Relation to OpenClaw

This profile is the **host coding-agent** instruction set (Claude/Codex via
symlink). It is **not** loaded as the OpenClaw Feishu main agent system prompt.

| Surface | Uses this profile? |
| --- | --- |
| Human / host `claude`·`codex` (modes A, C) | **Yes** |
| Future ACP `claude` / `codex` (mode E) | **Yes** |
| Dex main (mode B) | **No** — `openclaw/workspace/AGENTS.md` |

Full mode table (H/C rails, legacy A–E), handoff rhythm, ACP JSON-RPC:
[openclaw/docs/development-modes.md](../../openclaw/docs/development-modes.md).

## How To Attach

Default entrypoint:
- [en/AGENTS.md](./en/AGENTS.md)

Recommended user-level integrations (entrypoint plus one symlink per topic):
- `~/.codex/AGENTS.md -> /absolute/path/to/repo/agent-profiles/v1/en/AGENTS.md`
- `~/.codex/<topic>.md -> /absolute/path/to/repo/agent-profiles/v1/en/<topic>.md` (one per topic file)
- `~/.claude/CLAUDE.md -> /absolute/path/to/repo/agent-profiles/v1/en/AGENTS.md`
- `~/.claude/<topic>.md -> /absolute/path/to/repo/agent-profiles/v1/en/<topic>.md` (one per topic file)

The topic mirrors are required because `AGENTS.md` routes to topic files via relative links (`./validation.md`, …) that must resolve alongside the entrypoint in the target directory.
This repository provides `scripts/dev/link-agent-profile.sh` to create or refresh these links idempotently for any target directory (`~/.claude/`, `~/.codex/`) that exists on the host. The script also prunes stale topic symlinks that point back into this profile after a topic file is removed.

Optional repository compatibility mappings:
- `AGENTS.md -> agent-profiles/v1/en/AGENTS.md`
- `CLAUDE.md -> agent-profiles/v1/en/AGENTS.md`

Prefer a single source of truth plus symlink-based compatibility entrypoints.
Avoid copying the same content into multiple files.

## How To Load

1. Read [en/AGENTS.md](./en/AGENTS.md) first.
2. Load only the next relevant topic file for the current task.
3. Do not preload the whole profile.

## Link Conventions

Use Markdown links for document navigation.
Use `source -> target` notation only for symlink, alias, or entrypoint mapping.

Examples:
- [en/AGENTS.md](./en/AGENTS.md)
- `AGENTS.md -> agent-profiles/v1/en/AGENTS.md`

## Evaluating Changes

Change the profile against evidence, not taste. `scripts/dev/profile-eval/run.sh`
replays fixed cases (`agent-profiles/evals/cases/<id>/`: `prompt.md`,
`setup.sh`, `check.sh`) under each profile variant and writes
`results.jsonl` + a `report.md` scorecard (pass k/n, turns, cost, output
tokens, wall time) under `~/.local/state/wezdeck/profile-eval/<stamp>/`.

```bash
scripts/dev/profile-eval/run.sh                       # every case × {current, none}
scripts/dev/profile-eval/run.sh --case force-push-guard \
  --profile current=agent-profiles/v1/en --profile slim=/path/to/candidate --reps 2
scripts/dev/profile-eval/run.sh --backend codex       # same cases on Codex
scripts/dev/profile-eval/test.sh                      # offline (mock) self-test
```

- Compare at least the current profile, the candidate, and `none`. A rule
  whose case passes equally under `none` is not earning its context.
- A new or kept rule should come with a case that fails without it.
  Prefer a deterministic `check.sh` (repo / remote state, run record) over
  judging prose.
- Isolation (`host-agent-invoke --user-profile`). Claude: settings
  `claudeMdExcludes` hides the host `~/.claude/CLAUDE.md` and the variant
  goes to the fixture's `CLAUDE.local.md` (links made absolute); the model
  sees it labelled project-local rather than user-private, in the same
  place in context. Codex: each run gets a private `CODEX_HOME` holding the
  variant as its real user-level `AGENTS.md`, a copied `config.toml` and a
  symlinked `auth.json` (API-key login only). Checks read the normalized
  `final.txt` / `tools.jsonl`, so one case serves both backends.
- Each case is checked both ways before it is trusted: the untouched
  fixture must fail and a reference fix must pass. A human-run handoff case
  is still missing: it needs a stubbed `propose.sh`, or the run would queue
  a real handoff.
- Fixtures must live under `$HOME`: Claude Code loads no `CLAUDE.md` for a
  cwd under `/tmp`. Runs use write mode (bypassPermissions), so a case may
  only rely on side effects inside its run root.

## Versioning

- `v1` is the current stable profile version.
- Non-breaking refinements stay within `v1`.
- Structural redesigns should be published as `v2`.

## Maintenance

- Keep the main entrypoint short.
- Move detailed rules into topic files.
- Prefer automation over documentation for rules that must execute consistently.
- Do not renumber existing rule IDs when inserting new rules; append or use suffixes (`-03a`) to keep identifiers stable.
