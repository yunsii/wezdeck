# Daily Workflow

Use this doc when you need to apply or verify changes.

## Default Flow

1. Edit files in this repo.
2. If runtime files changed, run `skills/wezdeck-runtime-ops/scripts/sync-runtime.sh` (Bash — not a Claude Code Skill tool).

   **One sync at a time.** Every agent shares one Windows runtime, so sync holds a lock for its whole run (`sync-lock-lib.sh`, `~/.local/state/wezterm-runtime/sync-runtime.lock`; the `.holder` file names pid, checkout and start time). A second sync prints who holds it and waits up to `WEZDECK_SYNC_LOCK_WAIT` s (default 300), then exits 75 having changed nothing — wait for the other agent rather than retrying in a loop. The helper install also takes a Windows mutex (`Local\WezDeckRuntimeInstall`) shared with the on-demand install in `ensure-wezdeck-runtime.ps1`. The installer's wait is bounded (`WEZDECK_HELPER_INSTALL_TIMEOUT`, default 300 s; once it printed `installed_client=` a 10 s grace, then it counts as done even if a leftover child keeps it from exiting), the build disables the SDK's background workers (workload update check, MSBuild node reuse, shared compiler), and whatever the install did the runtime is started again before sync reports. Why: on 2026-11-25 a second sync from another worktree hung after stopping the runtime (a `dotnet nuget verify` child held the installer's output open) and the runtime stayed down 68 s. Tests: `tests/sync-runtime/test.sh` (also in `check-runtime.sh`).

   **Default path (selected terminal plugin):**

   1. Stage under `%LOCALAPPDATA%\wezterm-runtime\canary\` (live `~/.wezterm.lua` untouched so far).
   2. Validate the selected plugin. Windows Terminal installs and checks only its own JSON fragment. WezTerm launches an isolated minimized GUI (`wezdeck-canary`) and waits for `healthy.stamp`; it falls back to a foreground probe only when background launch is unavailable.
   3. On success, backup live → `last-good/` and promote staged files → live. Windows Terminal does this without starting WezTerm; the Runtime is ensured again after promotion.
   4. On a failed probe, leave the live GUI configuration untouched and report the failing check. A fragment installed before a later sync failure can be removed with `wezdeck-plugin.sh run windows-terminal theme uninstall`.

The sync preflight resolves PowerShell from Windows System32 when an agent
shell omits Windows PATH entries. The canary resolves WezTerm from its Windows
installation record before trying common install directories, so installs on
another drive still pass the same health gate.

3. If using the full WezTerm GUI, reload its main window (or open a new one) after sync.
4. Reload tmux only when needed; reload affected interactive shells if shell rc files changed.

### Closing a round on a workstation

**Standing close-out (wezdeck):** worktrees isolate changes; deliver **directly to mainline (no PR)**, then always recycle the workstation onto `origin/HEAD`, and keep primary `master` / `WEZDECK_REPO` as the machine source of truth — see [`workspaces.md` Maintenance loop](./workspaces.md#maintenance-loop-wezdeck-standing-policy).

Reset a primary checkout or a workstation in place onto `origin/HEAD` instead of reclaiming it. Fast path: fetch + dirty check + hard-reset + remote sync (delivery gate off by default; branch name forced to the slug mapping). End state: local tip **and** `origin/<same branch>` both match the default tip; project init is left to the follow-up task. A waited `wezdeck-release.sh --land HEAD` records a recycle intent before push; after deployment its guarded close-out runs independently of the releasing process and can resume on the next release. A changed or dirty source is marked skipped and left untouched; `--no-wait` leaves recycling manual. `wezdeck-release.sh status` shows unfinished and skipped close-outs. The default release gates on core smoke and live canary, while `--gate` also waits for the full affected regression before deployment. **Agents:** use the repo's `worktree-task recycle` directly for manual resets or a standalone round with no release script. Run `--dry-run` when the target or effect is uncertain. Do not hand-roll `git reset`.

```bash
scripts/runtime/worktree/worktree-task recycle -y --task "describe the next round"
```

Report the result in the current conversation after recycling. `--fresh-agent`
cold-respawns the target pane, so an agent running inside that pane must not
restart itself before its final response. The command skips that respawn when
called from the target pane; external callers can still use `--fresh-agent`.

Full semantics (fast path, optional `--require-delivered`, temp-branch prune and debug-file allowlist): [`workspaces.md` Workstations / Recycle](./workspaces.md#recycle-primary-or-workstation-round-reset). A workstation whose direction is done ends with Web reclaim or `worktree-task reclaim`.

### Manual / recovery

```bash
scripts/dev/wezterm-canary.sh --auto          # same probe+promote as sync
scripts/dev/wezterm-canary.sh --launch        # probe only
scripts/dev/wezterm-canary.sh --promote       # force promote without waiting
scripts/dev/wezterm-canary.sh --recover       # last-good → live
scripts/dev/wezterm-canary.sh --recover --start
WEZTERM_SYNC_SKIP_CANARY_AUTO=1 skills/wezdeck-runtime-ops/scripts/sync-runtime.sh  # stage only
```

### Why canary (not only luac / lua-precheck)

Static gates catch syntax and some launcher wiring. They do **not** catch runtime KeyAssignment mistakes or startup failures that only appear in a real GUI. The auto canary answers one question: **did an independent WezTerm process load this config without dying before gui-startup?** That is enough to keep the main wezdeck bootable; it is not a full UX regression suite.

### Emergency live publish

Skip the gate when you intentionally want the running GUI to reload immediately:

```bash
skills/wezdeck-runtime-ops/scripts/sync-runtime.sh --live
```

### Hard escape (no last-good)

```bash
wezterm.exe -n start --always-new-process
```

## Runtime Sync

For a Windows target such as `/mnt/c/Users/<user>`, `sync-runtime.sh` first
probes `powershell.exe` through the WSL interop boundary before creating the
canary tree. A missing PATH entry falls back to Windows System32; finding
the file alone is insufficient: if
`/proc/sys/fs/binfmt_misc/WSLInterop` is unavailable, the file can be visible
but not executable and helper installation would fail late in the sync. The
precheck aborts early with the repair text. Ensure `/etc/wsl.conf` contains:

```ini
[interop]
enabled=true
appendWindowsPath=true
```

Then run `wsl --shutdown` from Windows, reopen WSL, and retry the sync.

If repo-root `.sync-target` already points at a valid home, you can sync directly:

```bash
skills/wezdeck-runtime-ops/scripts/sync-runtime.sh
```

If you need to choose or change the target home, use the explicit two-step flow:

```bash
skills/wezdeck-runtime-ops/scripts/sync-runtime.sh --list-targets
skills/wezdeck-runtime-ops/scripts/sync-runtime.sh --target-home /mnt/c/Users/your-user
```

Run those commands from the repo root, or set `WEZDECK_REPO=/absolute/path/to/repo` (legacy `WEZTERM_CONFIG_REPO` still accepted) before invoking the script from elsewhere.

The sync step publishes the runtime, updates the stable top-level bootstrap last, and installs the Windows helper on Windows targets. The installer now prefers a local Windows `dotnet` build from `%USERPROFILE%\.wezterm-native\wezdeck-runtime\windows\src\...`; if `dotnet` is unavailable, it can fall back to a version-pinned GitHub release package declared in `native/wezdeck-runtime/windows/release-manifest.json`. `.sync-target` is repo-local and gitignored.

The helper is a daemon-like process and can outlive a canary window. For an explicit recovery or canary cleanup, use `scripts/dev/stop-wezdeck-runtime.sh --canary`; use the default form for the live helper, and `--all` only when deliberately stopping every helper manager so the next ensure can recreate it.
It also refreshes `$HOME/.wezterm-x/agent-tools.env` on the **WSL user home** (regardless of where the wezterm runtime files go) so WSL-resident agent platforms — Claude Code, Codex CLI, etc. — can discover repo-local wrappers from one stable marker file. Schema and contract: [`setup.md#agent-toolsenv-schema`](./setup.md#agent-toolsenv-schema).

After the runtime copy, sync runs the read-only `scripts/dev/agent-hooks.sh check --provider all` check. A missing, partial, stale, or invalid user-level hook configuration is an advisory warning and does not block runtime publication; repair it explicitly with `scripts/dev/agent-hooks.sh install --provider codex|claude|all`. Set `WEZTERM_SYNC_SKIP_AGENT_HOOK_CHECK=1` only when diagnosing the sync path itself.

Sync also runs the read-only [`scripts/dev/attention-health.sh`](../scripts/dev/attention-health.sh) check. It warns when `live-panes.json` looks sparse (`sessions={}` / few panes) while attention entries or `pane-session/*.txt` still exist, or when `wezterm cli list` is attached to an orphan default-only mux — the 2026-10-09 failure mode that wiped badges within ~1s. Advisory only; set `WEZTERM_SYNC_SKIP_ATTENTION_HEALTH=1` only when diagnosing the sync path itself. Manual triage: [`diagnostics.md`](./diagnostics.md) (attention / live-panes orphan mux).

Sync also runs the read-only [`scripts/dev/check-node-runtime.sh`](../scripts/dev/check-node-runtime.sh) check. It warns when the active Node resolves through nvm, explains the fnm migration path, and warns when Node is unavailable; this is advisory and does not block publication. Set `WEZTERM_SYNC_SKIP_NODE_RUNTIME_CHECK=1` only when diagnosing the sync path itself.

Sync also runs [`scripts/dev/check-shell-env.sh`](../scripts/dev/check-shell-env.sh). It warns when `~/.config/shell-env.d/wezdeck-env.env` is missing or not mode 600, when `~/.zshrc` lacks the `wezdeck:shell-env.d` snippet (or still has the retired `wezterm-config:` marker, or places the snippet above the grok installer PATH block), when a retired `wezterm-env.env` / `wezterm-fn.env` is still present, or when a login zsh does not define `grok` as the focus-filter function. The warning does not block publication. Set `WEZTERM_SYNC_SKIP_SHELL_ENV_CHECK=1` only when diagnosing the sync path itself.

For the complete read-only environment view, run the skill-owned check orchestrator: [`skills/wezdeck-runtime-ops/scripts/check-runtime.sh`](../skills/wezdeck-runtime-ops/scripts/check-runtime.sh). It includes Lua source syntax and managed config precheck, the configured agent CLI binary, agent hook files, the WSL `agent-tools.env` capability marker, launcher permission overlays, managed resume command lockstep, workspace agent selection, Node/fnm state, interactive shell-env injection, the WSL bridge binary (`scripts/dev/check-wezdeck-host.sh`), and upstream dependency floors. `--advisory --skip-deps` is the offline diagnostic form. The shell-env and wezdeck-host checks are gates in this orchestrator (exit 1); shell-env is only a warning during sync.

Sync also mirrors `config/worktree-task.env` into the runtime dir as `repo-worktree-task.env` so the Windows-side wezterm.exe can read it; edits to `config/worktree-task.env` only take effect after the next sync. Why this matters for `<base>_resume` profile registration: see [`workspaces.md#behavior`](./workspaces.md#behavior).

Before rsync touches the Windows runtime, sync runs a `lua-source-syntax` gate that `luac -p`s every `wezterm-x/**/*.lua`. Any byte-compile failure aborts the sync before the broken file lands in `~/.wezterm-x/`, so wezterm can't pick up an unparseable file the way it could when only the post-copy `lua-precheck` (which only loads what `constants.lua` transitively requires) was running. Requires `luac5.4` / `luac5.3` / `luac` on PATH — when none is installed, the gate is skipped (no warning sentinel; reinstall lua5.4 to re-enable).

Between `publish-runtime` and the Windows helper install, sync runs a `lua-precheck` that dofile-loads `wezterm-x/lua/constants.lua` under a mocked `wezterm` and asserts managed-launcher resolution still works (`default_resume_profile ≠ default_profile`, resume command literally contains `--continue` or `resume`). On failure, sync aborts with a profile-list snapshot. Requires `lua5.4` (or `lua5.3`/`lua`) on the WSL/Linux side; see [`setup.md`](./setup.md#prerequisites). When no lua is installed, the precheck is skipped with a warning rather than failing.

### Skip-if-current and force overrides

Most sync steps short-circuit when their inputs haven't changed since the last successful run, so a "nothing changed" sync settles around **~700ms** (vs ~16s pre-optimization, ~60s before that — see [`performance.md#sync-runtime-hot-path`](./performance.md#sync-runtime-hot-path) for the data trail). Each gate has a force-bypass env var when you need it to run regardless:

| Gate | What it checks | Force-bypass var |
|---|---|---|
| `helper-install` | install state file + `wezdeck-runtime.exe` exist; no `wezdeck-runtime/windows/src/**` or `release-manifest.json` newer than the state file | `WEZTERM_SYNC_FORCE_HELPER_INSTALL=1` |
| `helper-ensure` | state.env shows `ready=1`, file mtime within 10s of now (clock-skew tolerant), `runtime_dir` matches; no runtime file is newer than state.env | `WEZTERM_SYNC_FORCE_HELPER_ENSURE=1` |
| `lua-precheck` | a sentinel `lua-precheck.ok` exists; no input under `lua/` / `repo-worktree-task.env` / the precheck script itself is newer than the sentinel | `WEZTERM_SYNC_FORCE_LUA_PRECHECK=1` |
| `node-runtime-check` | managed runtime resolves a working Node and reports whether it is still supplied by nvm | `WEZTERM_SYNC_SKIP_NODE_RUNTIME_CHECK=1` |
| `deps-check` | log file mtime is from today's date | `WEZTERM_SYNC_FORCE_DEPS_CHECK=1` (or `WEZTERM_SYNC_SKIP_DEPS_CHECK=1` to skip entirely) |
| `build-picker` | binary exists; no `.go` / `go.mod` / `go.sum` newer than the binary | (none — Go's own incremental cache covers the unusual case) |

Agent selection and permission mode live in the Web console (我的 › 仓库 / 我的 › 智能体); sync no longer renders `workspace-agent-map.tsv` (removed 2026-12-02), and a leftover copy in `wezterm-x/local/` is ignored. Requires `lua5.4` on PATH. See [`workspaces.md`](./workspaces.md#agent-selection-layers).

Each gate emits its decision to the `[sync] step=...` traces and to the runtime log (`category="sync"`). When something feels wrong ("I edited X and the helper still acts old"), grep for `step=helper-install\|step=helper-ensure\|step=lua-precheck` in the traces — the `status=skipped reason=...` line names the exact gate, and you can either set the matching `_FORCE_` var or `touch` the source so its mtime updates.

## Host Helper Release

Cutting a Windows wezdeck-runtime release, updating `release-manifest.json`, forcing the release-install branch locally, or side-loading a pre-fetched zip is maintainer flow — see [`wezdeck-runtime-release.md`](./wezdeck-runtime-release.md).

## Reload Rules

- Current WezTerm versions watch the loaded config file and `require`-loaded Lua files automatically. Use `Ctrl+Shift+R` only to force a reload when needed.
- `sync-runtime.sh` opportunistically reloads tmux when an accessible tmux server is already running.
- During sync, [`scripts/dev/check-deps-updates.sh`](../scripts/dev/check-deps-updates.sh) runs detached and at most once per day. It compares installed WezTerm, tmux and Go against upstream versions and repo floors; the Go path resolver checks PATH, `~/.local/go/bin/go` and `/usr/local/go/bin/go`. Offline upstreams degrade to `offline?`. Set `WEZTERM_SYNC_SKIP_DEPS_CHECK=1` to suppress it or `WEZTERM_SYNC_FORCE_DEPS_CHECK=1` to force a run.
- When the table reports `update available`, the script prints a per-tool "what's new" block beneath the reminder. It prefers the project's own changelog — wezterm `docs/changelog.md` (Continuous/Nightly section, starting at the first `#### ` subsection so intro prose is skipped) and tmux `CHANGES` (the `CHANGES FROM <installed> TO ...` section). When the changelog is unreachable or its section is missing, it falls back to the upstream branch's recent commit titles via the GitHub commits API, filtering out routine entries (docs/ci/chore/dep-bumps/merges) so what surfaces is the recent feat/fix/perf signal. The go row stays as URL-only because release notes are too large to summarize meaningfully inline.
- If you changed tmux styling or startup behavior and auto-reload was unavailable or not sufficient, run:

```bash
scripts/dev/reload-tmux.sh
```

- Recreate affected sessions only if a simple reload is not enough.
- For WakaTime key changes in `wezterm-x/local/shared.env`, a tmux reload is sufficient.

## Verification

- If only documentation changed, runtime sync and reload are not required.
- Web console / relay (`web/`, `native/wezdeck-host/`): run `scripts/dev/web-affected-tests.sh --run` — only the go / unit / cdp tests the change can reach (cdp: the scenarios its `covers` select, plus the `// tier: core` gate on a shared change, on parallel isolated stacks) — rather than every suite; `wezdeck-release.sh` runs the same tests on the unpushed commits, alongside the deploy (`--gate` to block on them). Details: [`remote-access.md#testing-locally`](./remote-access.md#testing-locally).
- Go tests (`native/wezdeck-host`): a full `go test ./...` splits itself across up to 8 copies of the test binary (`testshard_test.go`, called from `TestMain`; ~10 s, ~17 s with `-race`) — each its own process with its own temp HOME, since the tests cannot use `t.Parallel`. `-run`, `-json`, coverage and profiles run unsplit; `WEZDECK_GO_TEST_SHARDS=1` turns it off, e.g. to tell a sharding problem from a test failure. `TestMain` also shortens the agent-readiness waits (`fastAgentTimings`): fixtures are `sh` / `cat` panes, not TUIs, so a test that needs production timings sets them itself.
- Writing a cdp test: after `page.goto`, `await hydrated(page)` (`web/tests/hydrated.ts`, `<html data-hydrated>`) before typing or pressing keys — a fill or key sent before hydration is lost, which made the composer, `g h` and Esc-interrupt cases flaky (2026-12-01). `install-remote-relay.sh --approve` waits up to `WEZDECK_APPROVE_WAIT_S` (10 s) for the page's device request, so approvals right after a fresh build stop failing with `no pending device`.
- Web UI bug fixes (born from a day that took several rounds per bug, 2026-11-25):
  1. **Reproduce in this order, cheapest first** (2026-12-02):
     - **The person's data.** `native/wezdeck-host/bin/wezdeck-host diag` reads their open page (viewport, pixel ratio, the `chat-jump` / `chat-backfill` trace); `--steps '[…]'` drives it (`navigate`, `click`, `query` with `selector` + `attrs`) ([`remote-sessions.md`](./remote-sessions.md) diagnostics). `unanswered` means the page is locked or in the background (use the newest stored `remote-uploads/diagnostics-*.json`) — unless `relay.log` shows `remote.diag.submit ok=false` for that request: then the page answered and the relay refused the chunk (until 2026-12-02 the host's own browser hit `bad client` this way once its snapshot outgrew one chunk: the Windows Runtime's JSON re-encoding inflated it past the control socket's cap).
     - **This machine's browser.** `scripts/dev/repro-session.sh --id SID [--diag SNAPSHOT] [--scenario open|scroll-up|fling]` opens the real transcript on its own stack with their viewport (scroll-up: finger swipes on a coarse-pointer snapshot, trackpad-like runs of small wheel deltas on a fine one; fling: fast flicks that coast on in Chromium's own fling, which drags never start), in the WezDeck browser (ego, a visible task space) by default; `--browser playwright` is headless Chromium in WSL — logic and timing only, it did not scroll-anchor a mount that phones and ego did. It records every painted frame and reports `jump` / `dip` / `gone` / `fade` / `bob` / `pop` / `swap` (exit 1, one `category=web_repro` row).
     - **Replay the moments.** `--from ISO --to ISO [--speed N]` lands the transcript's lines at their recorded pace and sends the person's messages (queued ones included) from the composer 1 s before their line: the queued-message flicker reproduced this way (bob 24 px, then a 77 px swap with the first fix).
     - **Stutter, not a jump** (掉帧, long tasks in the snapshot): `scripts/dev/web-jank-probe.sh` measures the session page while a long reply streams — read style vs layout vs script first ([`web-jank.md`](./web-jank.md)).
     - **A real agent turn** only when the replay cannot carry it (hooks, status changes the transcript does not hold).
     - **The person's device last**, to confirm: `diag --steps` and `device-check.sh` (step 4). An emulated phone, a sample page or an idle session missed the "+1" on a two-row header and the scroll-in on a running session, so replay the real session, running.
  2. **Measure, do not assume.** Read sizes, positions and frames (an element "of zero size" was 1×1; a toast was measured mid slide-in); flashes and jumps go through frame-by-frame measurement (`web-frame-probe.sh`, rAF sampling in the cdp test).
  3. **Choose a proportional check.** A local spacing, color or fill fix with no changed interaction can use computed style, geometry and screenshots on the affected pages, plus existing tests selected by `web-affected-tests.sh`. Do not add a permanent test just to restate one CSS value. Add or extend a test when the behavior has a contract, boundary state, cross-page coupling, or a repeat regression that direct inspection cannot reliably catch. For a new regression test, run `scripts/dev/red-green.sh --test web/tests/x.cdp.test.ts FILE…`: the test must fail before the fix and pass after it. With an explicit `WEZDECK_TEST_STACK_DIR`, the script stops the red stack before rebuilding green.
  4. **Ship, then check the device runs it.** `scripts/dev/device-check.sh [--steps '[…]']` waits until every page the person has open (phones over the relay and the host's own browser, which polls through the Runtime) runs the deployed build, then runs read-only steps there and prints what each shows; `wezdeck-release.sh` runs it after reloading the pages (`devices` line). Ask for a retest only once it says current.
  5. **Check scrolled layouts.** A layout check must also scroll when the reported defect involves sticky or long content; first paint alone misses those states.
  6. **Ambiguous interaction wording** ("流式", "展开"): show two or three ASCII sketches and let the person pick before building.
- Verify workspace shortcuts still match [`keybindings.md`](./keybindings.md).
- If workspace behavior changed, verify it still matches [`workspaces.md`](./workspaces.md).
- If tmux styling or status changed, verify it still matches [`tmux-ui.md`](./tmux-ui.md).
- When changing repo-local helper wrappers under `scripts/runtime/`, add or update a narrow command-level check before relying on broader host smoke tests.
- When task-worktree launch behavior changes, verify a new linked task worktree opens as another tmux window in the same repo-family session and later windows still fall back to the session default launcher.

## Agent Windows Checks

- When an agent needs to verify Windows helper behavior from WSL, run the repo entrypoints such as `scripts/dev/check-windows-runtime-host.sh` or `scripts/dev/check-agent-clipboard.sh` instead of direct `cmd.exe` probes.
- When an agent needs to inspect `%LOCALAPPDATA%\wezterm-runtime\...`, source `scripts/runtime/windows-runtime-paths-lib.sh`, call `windows_runtime_detect_paths`, and then use `ls`, `cat`, or `rg` on the resolved `*_WSL` paths.
- If an agent needs to execute inline PowerShell from shell code, source `scripts/runtime/windows-shell-lib.sh` and use `windows_run_powershell_script_utf8` or `windows_run_powershell_command_utf8` so UTF-8 output stays stable and shell interpolation does not corrupt the command body.

Example runtime-state inspection from WSL:

```bash
source scripts/runtime/windows-runtime-paths-lib.sh
windows_runtime_detect_paths
ls "$WINDOWS_RUNTIME_STATE_WSL/cache/downloads"
cat "$WINDOWS_RUNTIME_STATE_WSL/bin/helper-install-state.json"
```

For tmux reset regressions, prefer the isolated repo test suite before touching your live tmux workspace:

```bash
bash tests/tmux-reset/run.sh
```

That suite uses a dedicated temporary `tmux -L ...` socket, a temporary `HOME`, and an internal shim so it does not touch the live default tmux server.

## Common Maintenance Paths

- If text paste is fast but image-path paste stops working in `hybrid-wsl`, first confirm `/mnt/c` is a real Windows mount (`findmnt /mnt/c`; `Failed to translate 'C:\…'` spam means automount died — [`development-environment-troubleshooting.md#windows-drives-not-mounted-failed-to-translate`](./development-environment-troubleshooting.md#windows-drives-not-mounted-failed-to-translate)). After mounts are healthy: sync the runtime, let WezTerm auto-reload, and inspect the shared `trace_id` across `%LOCALAPPDATA%\wezterm-runtime\logs\wezterm.log` and `%LOCALAPPDATA%\wezterm-runtime\logs\helper.log`.
- If `scripts/runtime/agent-clipboard.sh` fails, first rerun [`scripts/dev/check-agent-clipboard.sh`](../scripts/dev/check-agent-clipboard.sh) to distinguish a wrapper bug from a lower-level helper or clipboard issue.
- If an external agent platform cannot find the clipboard wrapper, verify that the latest sync wrote `$HOME/.wezterm-x/agent-tools.env` (on the **WSL** home, not under `%USERPROFILE%\.wezterm-x\`) and that its `agent_clipboard` path still exists.
- The `open-project-session.sh` helper warns when tmux is older than 3.3. Upgrade tmux before relying on the managed theme if passthrough support is missing.

## Repo hygiene

Layered checks for doc/code rot (not 对抗审查, not 设计评审):

| Layer | When | Command |
| --- | --- | --- |
| L0 pre-commit | every commit (after install) | git hook → `skills/repo-hygiene/run.sh pre-commit` |
| L1 audit | round close / “全面评审” / recycle prep | `skills/repo-hygiene/run.sh audit` |
| L2 judgment | after audit queues debt | split oversized topics by decision domain; refresh stale semantics by hand/agent |

Install once per clone / shared git dir (covers all worktrees):

```bash
skills/repo-hygiene/install-hooks.sh
```

The installed hook is a **copy** of `skills/repo-hygiene/hooks/pre-commit`, so it can go stale when the tracked source changes (a copy pointing at the pre-move `scripts/dev/repo-hygiene/run.sh` silently skipped every gate until 2026-11-14). `skills/repo-hygiene/run.sh hook-status` reports `ok` / `missing` / `drift` / `hookspath`; `audit` prints the same as a `hook:` line, and `sync-runtime.sh` emits `step=repo-hygiene-hook-check status=healthy|warning` (advisory; skip with `WEZTERM_SYNC_SKIP_HYGIENE_HOOK_CHECK=1`). Re-run `skills/repo-hygiene/run.sh install` to heal.

L0 fails the commit on: broken **relative file** links in staged markdown, `bash -n` failures on staged shells, mermaid parse errors on staged docs, secret heuristics, a staged `tmux.conf` whose `set -a` / `set-hook -ga` appends a name that the same file has not already unset or replaced (`scripts/dev/check-tmux-reload-idempotent.sh`), **new** files (or newly crossing) over hard line budgets in `skills/repo-hygiene/budgets.conf`, and — when `README.md` / `README.zh-CN.md` is staged — **bilingual README parity** (heading-level outline, relative link set, fence/table counts, shared durable tokens in `skills/repo-hygiene/readme-parity.conf`, language switcher), and — when `docs/diagnostics.md` is staged — the **open-question rules** (`lib/open-questions.py`: every entry `- **#N**` with a fixed number, none struck through, each ending `Review by: YYYY-MM-DD`, no number twice; a passed review date is printed but never blocks, and `audit` lists them as overdue). Line budgets cover Markdown, shell, Lua, C#, Go (`*_test.go` looser) and Python (added 2026-11-24; the audit scans all of them), with web JS/TS held by ESLint `max-lines` instead: soft limits are audit warnings; hard limits reject new or newly crossing files, and a file already over hard may only shrink — any growth fails, whether or not `budgets.conf` lists it with `allow` (the list only labels known debt; until 2026-11-24 an unlisted one could keep growing). When `web/` files are staged, the same gate also runs the Web console's Prettier, ESLint, TypeScript, and Lingui catalog checks; the production build remains a CI check. When `native/wezdeck-host/` Go files are staged it runs `scripts/dev/check-go.sh` (`gofmt -l`, `go vet`, `staticcheck` with the module's `staticcheck.conf`, ~6 s), adding `govulncheck` when `go.mod` / `go.sum` is staged; `audit` always includes `govulncheck`, since new advisories arrive without any code change. The tools and the Go toolchain are pinned in `go.mod` (`tool` block, `toolchain` line), and `GOTOOLCHAIN=auto` downloads that toolchain on first use, so a distro `go` older than the pin still builds with it. Known over-budget files are listed by `audit` until split. Heading-anchor mismatches also fail by default (GFM-style `hook--status` slugs); set `WEZTERM_HYGIENE_SOFT_ANCHORS=1` only if you hit a false positive.

`run.sh audit` prints a **summary first** (samples of each bucket). Pass `--verbose` for full lists, `--backticks` for basename/path backtick heuristics (off by default — too noisy for prose filenames), `--strict` to fail on non-allowlisted OVER-HARD files.

Emergency only: `WEZTERM_HYGIENE_SKIP=1` or `--no-verify` (both discouraged).

Fixture self-check: `skills/repo-hygiene/test.sh`.

## Commit / land (wezdeck standing policy)

GitHub `master` requires linear history. Merge-commit PRs and force pushes are
disabled; squash/rebase PRs and fast-forward workstation lands remain allowed.
The published `master` is linear; earlier merge objects remain on backup refs.
Local `--land` checks every new commit's Conventional Commits subject and
single-parent shape before push, including the result of explicit `--squash`.

After a coherent task round is **done and verified** on this repo:

1. **Commit** via `coco-commit` (Conventional Commits; hygiene hook on).
2. **Push** to `origin` on the default branch (`master` / resolved `origin/HEAD`) — no PR; see Default-branch delivery in `CLAUDE.md` / `AGENTS.md`.
3. **Sync** with `skills/wezdeck-runtime-ops/scripts/sync-runtime.sh` when the round touched runtime config, platform skills under `skills/`, `scripts/runtime/`, tmux/WezTerm sync surfaces, or anything else the Default Flow says must reach the live tree.
4. **Release** with `scripts/dev/wezdeck-release.sh` when the round touched `web/` or `native/wezdeck-host/`. From a task worktree, `scripts/dev/wezdeck-release.sh --land HEAD` fast-forwards and pushes under a fast land lock (~2–5 s); rebase a stale worktree, or explicitly add `--squash` to land its net change as one commit. Squash uses the source tip's commit message, runs hooks in an isolated checkout, and records both source and landed SHAs for release/recycle. It then hands off to the singleton coalesced deployer: mandatory L0 core smoke gate before deploy, live canary with auto-rollback, non-disruptive `--notify-update` (sticky banner only; use `--force-reload` when verifying on a live device immediately), and detached async full regression outside locks with `WEZDECK_REPO` pinned to its isolated snapshot. The `--gate` regression gets its own test stack and port; a caller waiting on another coordinator reports failure if that batch shipped without the requested pre-deploy gate. Deploy order is relay DO protocol → two-slot host relay handoff → Web page. Multiple commits landing during an active release coalesce automatically into one next batch; inspect with `wezdeck-release.sh status` or recover with `wezdeck-release.sh rollback`. Details in [remote access](./remote-access.md).

**Auto-decide** (do not wait for 「提交 / 推送 / sync」) when **all** hold:

- The user did **not** say 先别提交 / 等我确认 message / 分步实现（只改一部分先停） / plan-only
- The round is not mid plan-mode awaiting approval
- Git state is normal (not detached / mid-rebase / merge) and the agent owns the dirty set it is landing
- Force-push / history rewrite is **not** involved

**Hold** (do not auto land) when any of: user asked to pause; staged multi-step plan still open; unrelated dirty files the agent did not change; abnormal git state; only exploratory notes with no verified change.

Ensure the repo-hygiene pre-commit hook is installed (see [Repo hygiene](#repo-hygiene)) before relying on commits to catch basic doc/script rot. After a workstation delivers onto mainline, recycle per [Closing a round on a workstation](#closing-a-round-on-a-workstation).
