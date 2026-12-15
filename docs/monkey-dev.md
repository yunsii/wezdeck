# monkey-dev: agent tasks in the everyday browser

Use this doc when an agent must act in the **everyday browser** (see the
[browser glossary](./browser-debug.md#browser-glossary)): real login state,
WebAuthn security keys, or a site that blocks automated browsers. The slot
backends (`ego` / `cdp`) cannot do these. monkey-dev runs a task script through a
Tampermonkey loader there and reports every step to a local event log, so the
agent can see where the script is without asking the human for screenshots.

It is not a browser backend: it does not touch `apply-browser-backend`, does not
use the slot, and runs next to `ego` or `cdp`.

## Why it exists

A hand-written userscript once finished a batch of npm settings pages, but the
agent could not see it. Two stalls were found only from human screenshots: the
script did not re-run after an in-site (SPA) navigation, and a final "continue"
went to `package/undefined`. monkey-dev makes both visible as events (`route`,
`assert FAIL`).

## Pieces

```mermaid
flowchart LR
  AGENT["agent<br/>wezdeck monkey CLI"] -->|"task.json · script.js"| STATE[("~/.local/state/wezdeck/monkey/TASK/")]
  SVC["monkey-dev service<br/>127.0.0.1:47917"] -->|"reads"| STATE
  SVC -->|"appends events.jsonl"| STATE
  LOADER["loader userscript<br/>everyday browser"] -->|"GM_xmlhttpRequest<br/>token header"| SVC
  AGENT -->|"events --follow"| STATE
```

- `scripts/runtime/monkey/server.mjs` — zero-dependency Node HTTP service,
  bound to `127.0.0.1` only. Port `WEZDECK_MONKEY_PORT` (default 47917); state
  `WEZDECK_MONKEY_STATE_DIR` (default `~/.local/state/wezdeck/monkey`).
- `scripts/runtime/monkey/loader.user.js` — installed once. Runs on every site,
  but asks the service whether an **active task allowlists this host**; if not,
  it stops there: no DOM, no other request.
- `scripts/runtime/monkey/cli.mjs` — `wezdeck monkey …`.
- `scripts/runtime/monkey/attention.sh` — raises / clears the creating
  agent's attention badge (see [Attention badge](#attention-badge)).

## Delivery: fetch and run in the sandbox

The loader fetches the task script with `GM_xmlhttpRequest` and runs it with
`new Function` inside the Tampermonkey sandbox. It does **not** use
vite-plugin-monkey dev mode: that injects module `<script>` tags into the page,
which strict-CSP sites (npmjs.com, github.com) block silently — the exact
"agent can't see it" failure this tool exists to fix.

"Reload on edit", not HMR: the script version is a hash of `script.js`. The
loader long-polls `/__agent/wait`; when the version changes it aborts the
current run, fetches the new script and runs it again on the same page. Every
event carries `version`, and `task status` prints whether the browser runs the
file's current version.

A task script is one plain JS file (an async function body, no `import`).
Bundling (vite build with the vite-plugin-monkey config style) is a possible
later step if tasks need modules.

## Setup (once, human step)

1. Tampermonkey in the everyday Chrome. On Chrome MV3 builds it also needs
   **Allow User Scripts** (extension details page) or developer mode; without it
   no userscript runs.
2. `wezdeck monkey pair` prints a one-time install URL (10 minutes, single use).
   A human opens it in the everyday browser and confirms the Tampermonkey
   install. Agents hand this off with the `human-run` skill.
3. `wezdeck monkey doctor` — `loader seen` turns ok after any page load.

The command channel needs loader v2 (`doctor` prints the loader version). A
v1 install ignores commands, so `cmd` ends with "browser took the command but
sent no result"; pair again to upgrade.

Not verified on a real browser yet (P0): `GM_xmlhttpRequest` from Tampermonkey
to WSL `127.0.0.1` (Windows → WSL loopback itself is verified with
`networkingMode=mirrored`), and whether `new Function` is allowed in the
userscript world. If it is not, the loader logs `loader.eval_blocked` and the
fallback is `@require` of a local URL plus page reload.

## Agent loop

```bash
wezdeck monkey task new npm-trust --host npmjs.com        # dry-run by default
$EDITOR ~/.local/state/wezdeck/monkey/npm-trust/script.js
wezdeck monkey events npm-trust --follow                  # the verify loop
wezdeck monkey task status npm-trust                      # version in browser vs file
wezdeck monkey cmd npm-trust snapshot                     # what the page shows now
wezdeck monkey cmd npm-trust navigate https://www.npmjs.com/settings/~/packages
wezdeck monkey task stop npm-trust
```

`--live` turns off dry-run. `--script FILE` seeds `script.js`. `events --json`
prints raw rows; `--since SEQ` resumes. `--follow` exits when the task stops.
`task new` records the creating agent's `TMUX_PANE`, tmux socket (`$TMUX`) and
`WEZTERM_PANE` in `task.json`; `wait_human` uses them for the badge below.

## Command channel

`wezdeck monkey cmd TASK navigate URL | snapshot [--json] [--timeout SEC]`
sends one **fixed** command to the browser tab that runs the task, without
editing the script. There is no eval command and no way to add one from the
CLI.

| Command | Effect | Result |
| --- | --- | --- |
| `navigate URL` | `location.assign` on the tab | `{ url, from }`; then the new page loads the task again (`loader.attach`) |
| `snapshot` | read-only page summary | `{ url, title, headings, fields, links, text_lines, text }` |

- Flow: the CLI writes `TASK/cmds/<id>.json` and the event `cmd.queued`. The
  loader's long poll (`/__agent/wait`) takes it (rename first, so two tabs
  cannot both run it). The loader posts `cmd.result` or `cmd.rejected`, and
  the CLI prints that event (exit 0 / 1).
- `navigate` must be `http(s)` on a task host. The CLI, the service and the
  loader each check this; a refusal is a `cmd.rejected` event with `by`.
- `snapshot` never contains field values or cookies. Fields list tag, type,
  name, id and label only; hidden inputs are skipped. Text is the page's
  `innerText` (first 100 lines), which does not include form values. Both
  loader and service redact it.
- No tab picks it up within `--timeout` (default 20 s): the CLI withdraws the
  command and writes `cmd.timeout`.

## Attention badge

While a task script waits for the human (`waitHuman`, `confirm`, and so
`submit` in live mode), the creating agent's row in the Web console shows ⚠
with the reason (`浏览器任务等你操作：…` / `浏览器任务等你确认：…`).

- The service runs `attention.sh set` on `wait_human` / `confirm.ask`, and
  `attention.sh clear` on `human_done` / `confirm.answer` / `run.aborted` /
  `run.error` / `task.stopped` / `task.detached`. `task stop` from the CLI
  clears too.
- One tmux pane holds one attention entry, so the badge is the agent's own
  entry (matched by tmux socket + pane), set to `waiting` with
  `waiting_kind=monkey_human`. It does not go through `emit.sh`: that would
  start the prompt watcher, which finds no Claude/Grok prompt on screen and
  clears the badge within a second.
- `monkey_human` is sticky against the agent's own tool hooks (like
  `elicitation_dialog`; see `attention_state_transition_to_running`), so the
  agent can keep polling `events --follow`. The agent's `Stop → done` still
  replaces it: a finished turn already asks the human to look at the pane.
- Only a `running` entry is raised; a `done` / idle agent is left alone.
- Every attempt is an `attention` event in the task log with the outcome:
  `set`, `cleared`, `already_waiting`, `not_running`, `not_monkey`, `miss`
  (no entry for the pane), `no_pane` (task made outside tmux). The
  `attention` runtime log category has the same row
  (`monkey attention set|clear`).

## Task SDK (`monkey`)

| Call | Effect |
| --- | --- |
| `step(name, data?)` | event `step`; panel shows it |
| `log(message, data?)` / `state(obj)` | events `log` / `state` |
| `assert(cond, message, data?)` | event `assert` with `ok`; returns `cond` |
| `await waitHuman(reason)` | event `wait_human`; panel button 我已完成 → `human_done` |
| `await confirm(question)` | `confirm.ask` / `confirm.answer`; panel 确认 / 取消 |
| `await submit(target, label, key?)` | dry-run: `dry_run.skip`, no click. Live: confirm, then click once (`submit`; repeats → `guard.blocked`) |
| `once(key, fn)` | runs `fn` once per task (survives reloads) |
| `await waitFor(selector \| fn, {timeout})` | polls; `wait.timeout` on failure |
| `await sleep(ms)`, `signal`, `dryRun`, `version`, `run` | helpers |

Built into the loader: re-run when URL or title changes (`route`), a fixed
panel (shadow DOM) with task, version, mode, current step and a 停止 button
that stops the task server-side. Lifecycle events: `loader.attach`,
`script.loaded`, `run.start` / `run.end` / `run.error` / `run.aborted`,
`task.stopped`, `task.detached`.

## Security boundary

- Loopback bind; `Host` must be `127.0.0.1` / `localhost` (DNS rebinding).
- Requests with a web-page `Origin` are rejected; only extension origins or no
  origin pass. Every API call needs the token header (custom header ⇒ a page
  cannot even send it without a CORS preflight we never answer).
- The token is embedded in the loader at pairing; it lives in
  `.server/token` (0600). The loader keeps it inside its IIFE.
- Redaction twice (loader and service): keys like password / token / cookie /
  secret / otp become `[redacted]`; JWTs and `npm_` / `ghp_` / `sk-` style
  tokens are masked; password inputs are logged without their value; the
  loader never reads `document.cookie`.
- The loader runs code the local service hands it. The boundary is loopback +
  token + the local file system: any local process that can write
  `script.js` can run code in the everyday browser on allowlisted hosts. The
  command channel only carries `navigate` / `snapshot`; no generic eval
  command exists. That only keeps web pages out, not local processes.

## Not in scope

Passing 2FA or captchas for the user, unattended background runs, control from
another machine, replacing `ego` / `cdp`.

## Later phases

- P2 (done): command channel, attention badge, `browser-agent` skill route.
- P3: retention cleanup of old task dirs, diagnostics rows.

## Tests

`node --test scripts/dev/monkey/test.mjs` — real service and CLI, the real
loader in a `vm` with a fake DOM: pairing and origin checks, zero DOM without a
task, dry-run replay with redaction, SPA re-run catching `package/undefined`,
reload on edit, stop from CLI and panel, confirm + once guard in live mode,
snapshot redaction and `navigate` allowlist checks in CLI / service / loader,
command timeout, and the badge against a sandboxed attention file (set,
survives the agent's tool hook, cleared by 我已完成, replaced by Stop, cleared
by `task stop`).
