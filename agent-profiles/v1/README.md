# Agent Profile v1

> Superseded on 2026-12-09 by v2; kept for reference and rollback.
> Attaching, switching, host setup and evaluation:
> [`../README.md`](../README.md). Why it was replaced: [`../CHANGELOG.md`](../CHANGELOG.md).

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

Each topic file carries YAML frontmatter (`name`, `scope`, `triggers`, `tags`) so agents or tools can index and load on demand.
Each rule carries a stable identifier of the form `[<topic>-NN]` so feedback, memory entries, and reviewers can reference rules precisely.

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

## Maintenance

- Keep the main entrypoint short.
- Move detailed rules into topic files.
- Prefer automation over documentation for rules that must execute consistently.
- Do not renumber existing rule IDs when inserting new rules; append or use suffixes (`-03a`) to keep identifiers stable.
