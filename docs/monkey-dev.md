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
wezdeck monkey task stop npm-trust
```

`--live` turns off dry-run. `--script FILE` seeds `script.js`. `events --json`
prints raw rows; `--since SEQ` resumes. `--follow` exits when the task stops.
`task new` records the creating agent's `TMUX_PANE` / `WEZTERM_PANE` in
`task.json` so `wait_human` can later raise that pane's attention badge (P2).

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
  `script.js` can run code in the everyday browser on allowlisted hosts. No
  generic remote eval command exists; that only keeps web pages out, not local
  processes.

## Not in scope

Passing 2FA or captchas for the user, unattended background runs, control from
another machine, replacing `ego` / `cdp`.

## Later phases

- P2: fixed command channel (navigate, snapshot), `wait_human` → attention
  badge on the recorded pane, `browser-agent` skill route.
- P3: retention cleanup of old task dirs, diagnostics rows.

## Tests

`node --test scripts/dev/monkey/test.mjs` — real service and CLI, the real
loader in a `vm` with a fake DOM: pairing and origin checks, zero DOM without a
task, dry-run replay with redaction, SPA re-run catching `package/undefined`,
reload on edit, stop from CLI and panel, confirm + once guard in live mode.
