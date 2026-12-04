---
name: validation
scope: user
triggers:
  - completion criteria
  - testing strategy
  - manual verification threshold
  - rollout confidence
  - failure handling
  - plan-time validation
  - adversarial review
  - 对抗审查
  - multi-role review
  - design review
  - 方案评审
  - 设计评审
  - design doc
  - RFC
  - ADR
  - performance optimization
  - output parity
  - 性能优化
  - 产物一致
  - e2e test budget
  - browser tests
  - 浏览器测试
  - 测试耗时
  - acceptance
  - 验收
  - health check
  - 探测
tags: [quality, testing, escalation, evidence, adversarial-review, design-review, performance, e2e-budget, acceptance]
---

# Validation

## When To Read

When the task involves correctness, completion criteria, testing strategy, rollout confidence, or whether to ask the user to verify something manually.

## When Not To Read

When the change has no observable behavior surface and no validation decision is in scope. The one-liner in AGENTS.md is enough for those cases.

## Default

Complete tasks with machine-verifiable confidence and minimal human interruption.
Human review is a fallback, not a default step.

## Complete When

A task is complete when all of the following are true:

- [validation-01] the requested change is implemented
- [validation-02] the relevant system still behaves as expected
- [validation-03] the strongest practical automatic verification available has been run
- [validation-04] any unverified risks are stated clearly

## Validation Order

Use the lightest useful path first:

- [validation-05] Read and reason about the current implementation boundaries
- [validation-06] Run static validation if available
- [validation-07] Run the narrowest behavior-focused validation that covers the change
- [validation-08] Expand to integration or end-to-end validation only when the change justifies it

[validation-09] Do not skip directly to heavy validation when a narrower check would establish correctness.

## Default Rule

- [validation-10] Do not ask the user to manually verify something if the agent can verify it directly, script it, or narrow the uncertainty further.
- [validation-11] Prefer adding the smallest durable check over asking for manual confirmation.

## When To Plan

- [validation-31] Prefer a short explicit plan before execution when the task scope is large or open-ended, several reasonable approaches exist, or a decision is hard to reverse. Surfacing disagreement early is cheaper than redoing work.
- [validation-32] Skip planning for narrowly-scoped edits, single-file bug fixes, or mechanical operations where the next action is obvious and low-risk. A plan for a one-line fix is overhead.

## At Plan Time

- [validation-29] Treat the validation loop as a first-class element of any plan. Name how the change will be verified before execution starts, not after.
- [validation-30] Do not propose human verification as the primary check. If a plan has to rely on it, state explicitly why self-validation is blocked and propose a concrete alternative (scripted check, narrower surface, added instrumentation, stubbed integration). A vague "needs user eyes" is not an acceptable justification.

## Escalate Only When

Human intervention is acceptable only when:

- [validation-12] access or credentials are required
- [validation-13] the environment is unavailable to the agent
- [validation-14] the result depends on subjective product judgment
- [validation-15] hardware, UI, or external systems cannot be exercised automatically
- [validation-16] the remaining uncertainty cannot be reduced further without the user

## Missing Tests

If no test exists, do not automatically stop. Choose one of these paths:

- [validation-17] add the smallest focused test if the repo supports tests
- [validation-18] run an equivalent script or command if a test would be disproportionate
- [validation-19] document the exact unverified surface if neither is practical

## End-to-end test budget

End-to-end / browser tests are the slowest and flakiest layer. They exist for the hard cases only, and their size and time are budgeted like any other cost.

- [validation-62] An E2E case guards a hard cross-cutting scenario only — a state machine, timing or geometry that spans modules, processes or the network and that no unit / integration test can hold. Everything else is a unit test. A new E2E case needs a stated reason: which hard case, why nothing cheaper holds it, what it costs in seconds.
- [validation-63] Keep two tiers: a small **core gate** run on every full check, with a wall-time budget (default 3–5 min), and **scenario** cases selected per change (coverage mapping such as per-file `covers` globs). Agents verify a change with its selected scenarios plus the core gate — not the whole suite by habit.
- [validation-64] Enforce the budget mechanically, not by doc: ratchet the counts (E2E files, cases, core size) in a pre-commit check, and fail the gate when the core run exceeds its time budget. Raising a limit is an explicit change in the same commit, with its reason in the body.
- [validation-65] Fix flakiness at its cause, not with retries or longer timeouts: interact only after an explicit readiness signal (for example a hydration marker), reproduce with the environment kept and observability added, and compare against a baseline commit to separate pre-existing failures from regressions ([validation-20]). Retry automatically only for a named external flap (a network change), once.
- [validation-66] When a long run shows no evidence of a problem in the change and the user is waiting, deliver and record the open items (with how to close them) instead of making the user wait. Never report green for what did not run; a shard or file that ran nothing is a failure.

## Post-deploy acceptance

Applies when a deployed change is checked with real requests (reads/writes against test or prod).

- [validation-67] Acceptance follows a fixed procedure owned by the repo, not steps designed on the spot. If the surface has none, write it as part of the change: prefer a runnable script in the repo's acceptance-script location, plus a doc section that says when to run it, what it checks, where its probe objects live, and how PASS / FAIL / SKIP are judged. A stale script (removed flags, dead targets) is fixed in the same delivery, not routed around.
- [validation-68] Keep two jobs apart: one-off acceptance after deploy verifies the full chain with real reads/writes; recurring health checks verify permissions and routing without leaving data (e.g. a conditional request that fails after authorization). Probe through the same path users take. A config-only "available" flag is not evidence.
- [validation-69] Probe objects are fixed, isolated and overwritten each run (content unique per run), and named in the doc. Never scatter per-run objects where they cannot be deleted.
- [validation-70] SKIP only means the runner lacks a permission and is not a pass: rerun with someone who has it. Report acceptance as verified only when the procedure ran with no FAIL, citing the command.

## Failure Handling

When validation fails:

- [validation-20] identify whether the failure is in the change, the environment, or pre-existing breakage
- [validation-21] narrow the failure surface
- [validation-22] retry only when there is a concrete reason
- [validation-23] report pre-existing failures separately from new regressions

[validation-24] Treat pre-existing breakage and new regressions as different outcomes.

## Bug Diagnosis

- [validation-33] Reproduce first. Without a reliable repro, proposed fixes are guesses; a weak or flaky repro is a signal to keep narrowing, not to patch blindly.
- [validation-34] Minimize the failing surface before proposing a fix — strip unrelated branches, data, configuration, and environment variation until the smallest failing case remains.
- [validation-35] Find the root cause; do not stop at the first symptom that goes away. A workaround can ship, but it must be labeled as a workaround, not presented as a fix.
- [validation-36] Do not guess-and-retry. Each attempted fix must carry an explicit hypothesis about what actually changed and why the fix addresses it.

## Confidence Language

Use precise language:

- [validation-25] `verified` when actually checked
- [validation-26] `inferred` when concluded from code or evidence
- [validation-27] `not verified` when no direct validation was possible

[validation-28] Do not blur these categories.

## Examples

Good — applies [validation-07] and [validation-10]: narrow automated check, no human in the loop, precise confidence language.

```
$ pytest tests/test_cache.py::test_eviction_under_pressure -q
.                                                                  [100%]
1 passed in 0.42s
```

> Verified the regression with one focused test (`test_eviction_under_pressure`). Ran `tsc --noEmit` as static check. No remaining unverified surface.

Bad — violates [validation-10]: delegates reducible uncertainty back to the user.

```
I pushed the fix. Could you run the app and confirm the cache eviction
works under load? Let me know if anything looks off.
```

The agent could have written a targeted test or script; asking the user is a fallback, not a first move.

## Performance and UX cost

- [validation-40] Do not over-optimize by default during implementation.
- [validation-41] When the change touches interactive UX, first paint, or a known hot path, establish a reproducible baseline before the change when practical.
- [validation-42] If acceptance shows clear UX regression or metric degradation: diagnose the cause before declaring done.
- [validation-43] If the cost is a necessary overhead of the new feature, state it explicitly (what got slower, by roughly how much, and whether it is acceptable) — do not ship silent regressions.

## Performance optimization: final-artifact parity

Speed-only or cache-only changes that claim "same logic, faster path" are
**behavior-preserving** until proven otherwise. Green builds and non-empty
outputs are not enough — silent under-production (fewer catalog entries,
thinner bundles, dropped side artifacts) is a common failure mode.

- [validation-44] Before calling a performance / cache / path-layout
  optimization done, define the **final artifacts** that must stay
  equivalent to the pre-change path (counts, key records, digests, public
  files, API payloads, or other durable products the next stage consumes).
- [validation-45] Run a **fair old-vs-new comparison** under matched
  conditions: same inputs, same relevant env flags, clean residual state
  that would bias one side, and the same scope (full vs partial). Report
  the numbers; do not declare parity from a skewed run.
- [validation-46] Prefer an automated parity gate (golden count, digest
  diff, differential run of old and new entrypoints) over human eyeballing.
  If the repo only has weak "non-empty" asserts, strengthen or add a
  focused check when the optimization can silently drop content.
- [validation-47] Treat unexplained artifact shrinkage or content drift as
  a **regression**, even when exit codes are zero and CI is green. Fix or
  revert before merge; do not ship on "likely unrelated".
- [validation-48] If the optimization intentionally changes products
  (fewer locales in a preview mode, coarser cache, different encoding),
  label it as a **semantic / product change**, not a pure perf win, and
  validate the new contract explicitly.
- [validation-49] Do not keep an optimization whose claimed benefit was
  never measured, or was already falsified, solely as "hygiene" when it
  expands the surface for silent artifact drift. No measured win + risk of
  wrong products → drop it.

Prior art adapted: differential / behavior-preserving checks for
performance refactors (old and new implementations compared on the same
inputs); local incident pattern — extract/build stayed green while catalog
cardinality silently fell until fair baseline comparison exposed it.

## Adversarial review (platform capability)

Multi-role defect review is a **shared platform capability**, not a human homework script.
Run this capability only when the user explicitly requests adversarial code
review or approves it for the current task. A runtime diff, merge, or acceptance
recommendation alone does not trigger it:

- [validation-50] The **agent** loads the skill and runs the runner; do **not** make the human the primary operator of `run.sh`.
- [validation-51] 「对抗审查」requires at least **find + refute** (repro recommended). A solo monologue is **设计批判** only — never label it 对抗审查.
- [validation-52] Prefer backends **outside the writer family** (writer-aware selection). Same-model multi-role is allowed only when availability forces it; label **SINGLE-MODEL** / degraded.
- [validation-53] **Single source** of the skill+runner unit:
  `skills/adversarial-review/` (SKILL.md + run.sh + lib + prompts).
  Discovery entrypoints are **symlinks** only (never a second SKILL body):
  1. User-level: `~/.agents/skills/adversarial-review` (+ `~/.claude/skills/…`)
  2. In-repo: `skills/adversarial-review`, `openclaw/workspace/skills/adversarial-review`
  Refresh links: `scripts/dev/link-platform-skills.sh` (idempotent; like agent-profiles).
- [validation-54] Resolve **TOOL_HOME** (where `run.sh` lives) separately from **TARGET**
  (git repo under review). Typical invoke from any cwd:
  `$TOOL_HOME/run.sh <BASE_REF> --repo <TARGET> --writer <main|claude|codex|human> --mode strict`
  Do **not** assume `./skills/adversarial-review` exists inside TARGET.
- [validation-55] Report with disclosure: writer, form/degraded/reason, reviewer, refuter, **impact_filter** (if used), repro status, skipped_gates, conclusions bound to gates. Align with openclaw L0-21 spirit.
- [validation-56] Review uses **host headless** CLIs (`claude` / `codex-gpt` / `codex-grok`), not OpenClaw ACP `CODEX_HOME` by default.
- [validation-57] If TOOL_HOME cannot be resolved (tool not linked/installed), say so and fall back to design critique or skip — do not invent a green multi-role review.
- [validation-58] Optional **main-agent PROJECT_SLICE filter** (not a fourth adversarial role): when grep `same-name` noise is high, run `--pack-only --keep-pack DIR`, coarse-filter candidates with project knowledge (**when unsure → keep**), then re-run with `--project-slice-file`. Do not drop hits to shrink blast radius or hide risk; do not write findings in this step. One-shot without filter remains valid. Procedure: skill `SKILL.md` + `docs/adversarial-review.md`.

## Design proposal review (no dedicated skill — tier A)

Someone else's **design doc / RFC / ADR / 方案** is **not** adversarial-review input
(runner auto-skips pure docs; the three gates target runtime diffs). There is **no**
separate design-review skill by default — route and critique in-process.

- [validation-59] **Intent routing** for proposal documents (and similar non-code plans):

  | Intent | Path | Label in the report |
  | --- | --- | --- |
  | Evaluate this proposal (accept / revise / reject) | **Design review** — main agent structured challenge (checklist below); no runner required | 设计评审 / 设计批判 — **not** 对抗审查 |
  | Still need alternatives relative to the proposal | **brainstorm** with problem + hard constraints extracted from the doc (challenge-first; full diverge only if the problem is still open) | 头脑风暴（披露 multi-persona） |
  | User explicitly asks to adversarially review an implementation / diff | **adversarial-review** | 对抗审查 |

- [validation-60] **Design-review checklist** (Design Doc / RFC / ADR practice). Cover each item; skip only with an explicit reason:

  1. Problem, goals, and **non-goals**
  2. Assumptions and unvalidated constraints
  3. Rejected alternatives (real options, not strawmen)
  4. Failure modes and boundaries (consistency, auth, data, rollback)
  5. Cost, operability, and evolution (what breaks in ~1 year)
  6. How success is verified (metrics, milestones, exit criteria)

- [validation-61] **Naming honesty:** solo or structured critique of a doc = 设计评审/设计批判. Multi-persona ideation = 头脑风暴 only if that skill actually ran. Never call a doc critique 对抗审查. No new skill until the need is recurrent and needs a machine contract (see rule promotion).
