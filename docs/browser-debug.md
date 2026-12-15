# Browser Debug Workflow

Use this doc when you need anything about the managed browser surface: naming
([glossary](#browser-glossary)), backends (`ego` \| `cdp`), terminal link
opens (`link.open_target`), the four CDP daily paths (auto-start, agent / MCP
attach, `chrome://inspect`, `Alt+b` / `Alt+Shift+b`), history purge targets,
the right-status browser-slot badge, or the status-file contract.

The keyboard summary lives in [`keybindings.md#project-navigation`](./keybindings.md#project-navigation); this doc owns the workflow detail.

## Browser glossary

Canonical names for day-to-day talk, configs, and CLI flags. Prefer these over
product nicknames when the role matters.

### Roles

| Term | 中文 | Meaning |
| --- | --- | --- |
| **browser slot** | 统一浏览器槽 | The one browser WezDeck manages for agents + `Alt+b` / `Alt+Shift+b` / right-status badge. Filled by the current **backend**. |
| **backend** | 槽后端 | What fills the slot: `ego` \| `cdp` (`WEZDECK_BROWSER_BACKEND` / `apply-browser-backend`). |
| **everyday browser** | 日常浏览器 | Human day-to-day Chrome / Edge / Brave (normal `%LOCALAPPDATA%\…\User Data`). Outside the slot. |
| **system handler** | 系统默认打开 | OS URL association for `http(s)` (`wezterm.open_with` / `Start-Process`). May or may not be the same install as an everyday browser. |
| **scene** | 场景 | Personal vs work (`personal` / `work`): decides which **identity** a task's browser uses. See [Scenes and profiles](#scenes-and-profiles). |
| **identity / browser profile** | 浏览器身份 | A logged-in browser profile inside the slot (ego profile id, later a cdp user-data dir) bound to a scene, with the accounts it is expected to be logged into. |

### Profile ids (concrete User Data)

Used by `browser-history-purge --target` and similar maintenance CLIs. **Independent** of backend: scrubbing history names a profile, it does not switch the slot.

| id | Role | Notes |
| --- | --- | --- |
| `chrome` / `edge` / `brave` | everyday | Default profile under that product's User Data (`browsers.tsv`). |
| `chromium` | everyday bundle | Runs chrome + edge + brave for every installed History. |
| `chrome-debug` | slot profile when backend=`cdp` | WezDeck dedicated debug Chrome (`chrome_debug_browser.user_data_dir`). |
| `ego` | slot profile when backend=`ego` | Ego lite profile (UI-driven purge path). |

### Open routing

| `link.open_target` | Opens into |
| --- | --- |
| `slot` (default) | Current **browser slot** (visible): `cdp` → debug Chrome, `ego` → Ego window. |
| `system` | **system handler**. |

Legacy config value `debug` is accepted as an alias of `slot` (same meaning).

### How to say it

| Prefer | Avoid when role matters |
| --- | --- |
| 「打开到槽里」/ `open_target=slot` | bare「调试浏览器」(sounds CDP-only; slot may be Ego) |
| 「日常 Chrome / Edge」+ purge `--target chrome` | bare「默认浏览器」(ambiguous: system handler vs everyday profile) |
| 「当前 backend」/ `apply-browser-backend --set …` | bare「chrome」as “must use CDP” (see `browser-agent` skill) |
| 「切到 ego / cdp」（另一边应停） | 两边同时常驻当常态（slot exclusivity forbids it） |

Agent skill wording (capability-first): [`skills/browser-agent/SKILL.md`](../skills/browser-agent/SKILL.md).

Work that needs the **everyday browser** itself (real login state, WebAuthn
security keys, sites that block automation) is outside the slot: use
[`monkey-dev.md`](./monkey-dev.md) (`wezdeck monkey`; `cmd … navigate|snapshot`
reads or moves that tab). It never switches or stops the slot backend.

## Scenes and profiles

Agents must not open a page in whatever profile happens to be the default:
on 2026-11-22 a Cloudflare API token was created in the office account
(ego default profile, `you@work.example`) while the Worker lives in the
personal one (`you@personal.example`), because nothing said which identity a
task needs. Three parts:

1. **Register** — `wezterm-x/local/browser-profiles.json` (machine-local;
   template `wezterm-x/local.example/browser-profiles.json`): `scenes`
   (`label`, `default` profile, `paths` prefixes) and `profiles` (`scene`,
   `label`, `backends: { ego: "<Profile N>", cdp: … }`, `accounts: { host:
   expected login }`, optional `anonymous: true`), plus `fallback` (`ask` or
   a scene). A scene can hold more profiles later; its `default` is used
   unless the human names another. `accounts` is for checking, not choosing.
2. **Resolve** — `scripts/runtime/browser-profile.sh resolve` decides, in
   order: `--profile` (human named it) → `--anon` → `--scene` → `--cwd`
   (longest matching `paths` prefix, `~` expanded) → `fallback`; `ask`
   exits 2 with the choices. ego uses `backend_profile` as
   `taskSpace(name, { profileId })` (new spaces only). A profile without an
   id for the current backend fails (exit 1) instead of falling back.
3. **Check** — once a registered site is open, the agent reads the
   logged-in account from the page and runs `browser-profile.sh check
   --profile <id> --url <url> --actual <account>`: `match` / `unregistered`
   exit 0, `mismatch` exits 3 and the agent stops with 「期望 A，实际是 B」
   (it never switches identity on its own). `expect` returns the registered
   account for a URL. Services with a CLI are cross-checked too
   (`wrangler whoami` account id vs the dashboard URL).

Every resolve and check is a `browser_agent` log row (`browser profile
resolved` with `outcome` / `profile` / `reason`, `browser identity checked`
with `verdict` / `expected` / `actual`). The `browser-agent` skill makes
both steps mandatory and has the agent say which identity it used and why.
cdp: one user-data dir per profile is the planned shape (`backends.cdp`);
not wired yet — a cdp-only machine resolves to an error until it is.
Tests: `scripts/dev/browser-profile/test.sh` (temp HOME + config).

## Browser backends (`ego` | `cdp`)

Host agents and OpenClaw share one explicit switch (no `auto`):

| Value | Agent path | OpenClaw after apply | Host chrome-devtools skill |
| --- | --- | --- | --- |
| `ego` | WSL `ego-browser` → Windows ego (lite) Space / Page API | vendor `ego-browser` skill linked; **no** resident `chrome-devtools` MCP | body parked at `~/.agents/skills-parked/chrome-devtools-mcp-skill`; Claude/Codex discovery links removed; live `uxc` `chrome-devtools-mcp-cli` sessions killed |
| `cdp` | `chrome-devtools-mcp` / uxc → WezDeck debug Chrome `:9222` | resident `mcp.servers.chrome-devtools` | body restored to `~/.agents/skills/…`; Claude/Codex links recreated |

```bash
# Switch + write OpenClaw MCP/skill links (single write entry)
apply-browser-backend --set ego
apply-browser-backend --set cdp

# Session override (still run apply so OpenClaw matches)
export WEZDECK_BROWSER_BACKEND=ego
```

Config file: `~/.config/shell-env.d/wezdeck-browser-agent.env` (template
`wezterm-x/local.example/shell-env.d/wezdeck-browser-agent.env`). Routing skill:
[`skills/browser-agent/SKILL.md`](../skills/browser-agent/SKILL.md). WSL bridge:
`scripts/runtime/cli/ego-browser`. Apply script:
`scripts/runtime/apply-browser-backend.sh`.

Ego is a visible Chromium with Spaces (human can take over). CDP remains the
headless, no-focus-steal path for UI verify / Network / Console. Do not point
`--browserUrl` at Ego — it does not expose a public CDP port.

**Why park the skill body (not only unlink):** Grok scans
`~/.agents/skills/` directly, so leaving `chrome-devtools-mcp-skill` there
keeps offering CDP tools after `--set ego`. Parking under
`~/.agents/skills-parked/` (outside the scan root) drops discovery for Grok /
Claude / Codex together; `--set cdp` moves it back. The global
`chrome-devtools-mcp` package and `chrome-devtools-mcp-cli` uxc link stay so
restore is fast. Reopen agent sessions after a park so stale skill lists
clear.

**Slot exclusivity:** the browser slot holds one backend at a time.
`apply-browser-backend --set ego|cdp` prepares the selected side, then stops
the other (`scripts/runtime/browser-slot-mutex-lib.sh`):

| Selected | Prepare | Teardown other |
| --- | --- | --- |
| `ego` | (probe Ego) | `chromeDebugAutoStart.enabled=false` + stop `chrome-debug` processes + park chrome-devtools skill + kill uxc chrome-devtools sessions |
| `cdp` | `auto_start=true` + wait `:9222` + restore chrome-devtools skill | stop Ego processes |

Everyday browsers (`chrome` / `edge` / `brave`) are never touched.

### Unified hotkeys, badge, and WezTerm startup

From WSL, `wezdeck-browser ensure` prepares the configured browser slot
on demand. `wezdeck-browser focus` raises Ego or opens the CDP inspector.
Both work without a WezTerm window. A Windows keyboard shortcut can run
`wsl.exe --exec /absolute/wsl/path/to/scripts/runtime/cli/wezdeck-browser focus`
using the primary WezDeck checkout path.

The CDP MCP launcher `wezdeck-cdp-mcp` reads the installed Windows Runtime
configuration and waits for its configured port before starting
`chrome-devtools-mcp`. Applying the CDP backend registers this launcher in
OpenClaw. The Runtime's single-instance mutex prevents duplicate managers.

`Alt+b` / `Alt+Shift+b` and the right-status browser slot follow `backend`:

| | `backend=ego` | `backend=cdp` |
| --- | --- | --- |
| **WezTerm `gui-startup`** | Quiet ensure ego (lite) running; no focus steal | Helper auto-starts headless debug Chrome (existing) |
| `Alt+b` | Ensure ego running; **do not** activate window | Headless debug Chrome (existing) |
| `Alt+Shift+b` | Ensure + **focus** ego window | Visible debug Chrome (existing) |
| Toast (success) | `Ego is running` on `Alt+b` only; `Alt+Shift+b` quiet (window focus is the signal) | Quiet on success (toast only on failure) |
| Badge | `Ego·Alive` / `Ego·-` / `Ego·?` | `CDP·Headless/Visible/-/?·port` |

When `backend=ego`, helper **ChromeDebugAutoStart** is turned off so WezTerm
boot does not also pull up the CDP instance. Switch back with
`apply-browser-backend --set cdp` (next helper ensure picks it up).

Status file (Windows runtime FS): `state/browser-agent/status.json`, written by
`apply-browser-backend`, the `ego-browser` CLI wrapper, the ego Alt+b
PowerShell helper (`ego-window.ps1` under `~/.wezterm-x/scripts/` after apply),
and the **helper ego heartbeat** (`EgoHeartbeatSampler` in
`wezdeck-runtime.exe`): while `backend=ego`, each helper tick may refresh
`ego.alive` / `updated_at_ms` (throttled to ~30s, or immediately on alive
flip). That keeps the badge off `Ego·?` when ego is still running but idle.
`Ego·?` still means the status file itself is stale or missing a usable
timestamp (helper down, path wrong, or no writer yet).

Probe:

```bash
ego-browser nodejs -e "console.log('ego-browser ready')"
curl -sS -m 3 http://127.0.0.1:9222/json/version
cat "$(wslpath -u "$LOCALAPPDATA")/wezterm-runtime/state/browser-agent/status.json" 2>/dev/null \
  || cat /mnt/c/Users/$USER/AppData/Local/wezterm-runtime/state/browser-agent/status.json
```

## Open links target (`slot` | `system`)

The optional host `link-open.sh` CLI has a browser-target switch, separate
from the Agent backend and purge target. Web repository links use their own
browser navigation. See [glossary](#browser-glossary).

| Value | Behavior |
| --- | --- |
| `slot` (default) | Ensure the **visible browser slot**, then open the URL there (`cdp` → WezDeck debug Chrome; `ego` → Ego). Alias: legacy `debug`. |
| `system` | **system handler** (`wezterm.open_with` / `Start-Process`) |

No terminal keybinding is installed for this CLI.

Config (machine-local):

```lua
-- wezterm-x/local/constants.lua
link = {
  open_target = 'slot', -- or 'system' (legacy: 'debug' ≡ 'slot')
},
```

After edit: `skills/wezdeck-runtime-ops/scripts/sync-runtime.sh` then reload WezTerm. On `gui-startup` / config reload, Lua publishes `state/link-open/config.json` under the Windows runtime state dir so bash can read the same value without parsing Lua.

## The four daily paths (CDP)

The default day is **headless**: the Windows helper auto-launches a headless Chrome the moment it boots, MCP / agent tools attach without ever surfacing a window, and nothing is allowed to grab the foreground or flash the taskbar. When you actually need to look at the page yourself, you pivot from your default browser through `chrome://inspect` (or `edge://inspect`) — no need to switch the headless instance to visible just to peek.

1. **Daily — auto-start (zero keystrokes)**. Helper boot runs `ReconcileOnStartup` then mode-agnostic detection on `localhost:<remote_debugging_port>` + the configured `user_data_dir`; if any chrome (visible or headless) is already there it adopts the existing PID, otherwise it launches a fresh headless one. The status segment lands on `CDP·Headless·<port>` immediately. MCP servers in your agent / Claude Code config can stay attached via `--browser-url=http://localhost:<port>` across sessions; nothing depends on you having pressed `Alt+b`.
2. **Programmatic — agent tools and MCP**. With auto-start running, every Chrome DevTools MCP server, every agent that takes `--browser-url=http://localhost:<port>`, and every CDP-aware automation script just connects. The endpoint always answers (you can confirm with `curl -sS http://localhost:<port>/json/version` from any pane in WSL or Windows). The agent never has to wait for a human to "set up" the browser. **OpenClaw** registers this as local `mcp.servers.chrome-devtools` (see [`openclaw/README.md`](../openclaw/README.md#chrome-devtools-mcp) and skill `openclaw/workspace/skills/chrome-devtools/`); Grok/Claude MCP sessions are separate processes that still attach to the same CDP port.
3. **Human inspection — `chrome://inspect` from your default browser**. Open your normal Chrome (or Edge / any Chromium) and go to `chrome://inspect/#devices`. Click *Configure…* in the *Discover network targets* row and add `localhost:<remote_debugging_port>` (default `9222`). The headless instance's pages and service workers appear under *Remote Target*; click *inspect* on any one to open the standard DevTools window — Console, Network, Elements, Sources, Performance — fully connected to the headless session your agent is driving. This is the path for "agent broke, let me look at what it sees" and "I need to manually adjust state then hand it back". It works because the launch flags use `--remote-allow-origins=*`, so the WebSocket from `chrome://inspect` is not rejected. The headless instance keeps running afterward; closing the inspector does not change anything in the session.
4. **Manual override — `Alt+b` / `Alt+Shift+b`**. Reserved for the cases where `chrome://inspect` is not enough: `Alt+b` resets the instance to headless (kills any visible chrome on the same port + user_data_dir first, then relaunches headless), `Alt+Shift+b` kills headless and switches to a fully visible chrome (pops a window into the foreground). Use these when the agent flow requires a clean slate, or when `chrome://inspect`'s read-mostly view is not enough and you need a real visible browser window to type in. After either action the right-status badge flips to `CDP·Headless·<port>` or `CDP·Visible·<port>` to confirm.

## Auto-start behavior

The Windows helper auto-starts a headless Chrome debug instance the moment it boots (after `ReconcileOnStartup`), so `http://localhost:<remote_debugging_port>` always has a CDP endpoint for MCP / agent tools without requiring `Alt+b` to be pressed first.

- Detection is **mode-agnostic**: any chrome already running on that port + `user_data_dir` is adopted as-is regardless of mode (so a visible session you started yesterday survives helper restarts intact). Only when nothing is running does the helper launch one, and that launch is **always headless** to avoid interrupting whatever app currently owns the foreground.
- Auto-start never steals focus and never writes the WindowReuseService cache (those belong to user-driven `Alt+b`).
- To disable: set `chrome_debug_browser.auto_start = false` in `wezterm-x/local/constants.lua`.
- The `chrome_debug_browser.headless` field still governs the user-driven `Alt+b` path and is independent of auto-start.

## `Alt+b` — headless launch / reuse

Launches or reuses the Chrome debug browser profile from `wezterm-x/local/constants.lua` in headless mode. Pressing it never steals focus or flashes the taskbar; MCP clients attach via `--browser-url=http://localhost:<port>`.

The launch always adds these hardening flags:

- `--remote-allow-origins=*` — covers MCP `http://localhost:<port>` clients and the human-debug path through `chrome://inspect` / `edge://inspect` / `devtools://devtools`. The wildcard is acceptable because Chrome binds the port to 127.0.0.1 and the dedicated `user_data_dir` is not the user's main profile.
- `--no-first-run`, `--no-default-browser-check`.
- `--headless=new` and `--window-size=1920,1080` — headless defaults to 800×600, which breaks MCP screenshots and viewport-sensitive scrapes.

Browser extensions are **not** disabled — install whatever you need via `Alt+Shift+b` (visible mode) → `chrome://extensions/`. The extensions are stored in the dedicated debug `user_data_dir` and persist across mode switches, so a headless instance launched later will load them too.

If a visible-mode Chrome is already holding the same port + `--user-data-dir`, the helper terminates it (entire process tree) before launching headless so the Chrome singleton lock is released — this is the automatic mode switch; `Alt+Shift+b` is the visible-direction companion.

In `hybrid-wsl` this goes through the same Windows native helper path as `Alt+v`. In `posix-local` it stays unavailable until a native WezDeck Runtime exists.

## `Alt+Shift+b` — visible launch / reuse

Launches or reuses the same Chrome debug browser profile in visible (headful) mode for manual acceptance or UI verification. Shares the same `user_data_dir` (cookies, logins, extensions state preserved across mode switches) and same port as `Alt+b`, so only one mode can run at a time.

Pressing this when a headless instance is running will kill that headless first, wait for the `--user-data-dir` singleton lock to release, and start a visible Chrome with the same hardening flags (minus `--headless=new` and `--window-size=1920,1080`, which are headless-only). MCP connections from the previous headless session will drop and can be reestablished on the visible instance. The right-status segment flips to `CDP·Visible·<port>` after launch.

## Right-status layout (browser slot and neighbors)

Right-status order (left → right):

`IME` · **browser slot (`Ego·…` or `CDP·…`)** · **`◆ SessionBridge·N`** (session-bridge watch, absent while idle) · **plugin badges** (e.g. the optional contrib remote plugin's `OppoRemote·…`) · **`SystemDisk·…` / `WslDisk·…`** (system + WSL host disk, absent while healthy) · **`Memory·…`** (guest mem, absent while healthy) · **`LoadAvg·…`** (guest load, absent while healthy) · attention counters

The browser slot follows `WEZDECK_BROWSER_BACKEND` (see [backends](#browser-backends-ego--cdp)). The `◆ SessionBridge·N` badge is owned by the session-bridge take/watch flow; it renders only while the poller heartbeat is fresh (no always-on `SessionBridge·-`). Take is started through the CLI/OpenClaw flow, not a terminal hotkey. See [`openclaw/docs/session-bridge.md`](../openclaw/docs/session-bridge.md). Heartbeat file: `state/session-bridge-watch/status.json` under the WezTerm runtime state dir. Disk / mem / load: [`host-disk.md`](./host-disk.md) · [`guest-oom.md`](./guest-oom.md) · [`diagnostics.md`](./diagnostics.md) "Guest load badge".

## Right-status browser badge

### `backend=ego`

| Badge | Meaning | Style |
|---|---|---|
| `Ego·Alive` | ego process recently alive (`status.json` ego.alive) | running-attention palette, Bold |
| `Ego·-` | backend is ego but process not running | idle palette, Italic |
| `Ego·?` | ego heartbeat older than `browser_agent.ego_heartbeat_timeout_ms` (default 120 s) | warning palette, Italic |

With a live helper, the ~30s ego heartbeat should keep `Ego·Alive` / `Ego·-`
current while `backend=ego`. Persistent `Ego·?` usually means the helper is
not running or `browserAgentStatusPath` is missing from manager-config (re-run
`wezdeck-runtime-ops` / restart WezTerm so `ensure-wezdeck-runtime.ps1`
rewrites config).

Marks stay ASCII words (readable next to `CDP·Headless`) so the tab-bar font does not
leave a blank hole between IME and attention.

### `backend=cdp` (default when status missing)

The WezTerm right-status renders just to the right of the IME segment as a fixed-width badge. The four states share the same glyph count so the bar width never jitters when you switch CDP modes:

| Badge | Meaning | Style |
|---|---|---|
| `CDP·Headless·<port>` | headless ready | inactive palette, Normal intensity |
| `CDP·Visible·<port>` | visible ready | running-attention palette, Bold |
| `CDP·-·<port>` | helper alive but Chrome not running (`mode=none` or `alive=false`; auto-start failed or you killed chrome and have not relaunched). The port falls back to `remote_debugging_port` when no state file exists yet | idle palette, Italic |
| `CDP·?·<port>` | helper itself looks dead — its `state.env` heartbeat is older than `helper_heartbeat_timeout_seconds`, so the chrome state file may be arbitrarily stale and the badge cannot be trusted | warning palette, Italic |

## State file contract

The helper writes the current mode/port/pid/alive to `chrome_debug_browser.state_file` (defaults to `$runtime_state_dir/state/chrome-debug/state.json`) on every successful request, and rewrites it to `mode=none, alive=false` the moment the Chrome process exits.

Liveness detection runs through `ChromeLivenessWatcher`, which subscribes `Process.Exited` plus a 5-second `HasExited` poll fallback, and re-subscribes on helper restart through `ReconcileOnStartup`.

After a tracked Chrome exits, the same 5-second poll keeps looking for a new chrome.exe matching the same port + `user_data_dir` and adopts it if one shows up — Chrome's own auto-update path kills the running chrome and immediately respawns a fresh one on the same port, and without this re-detection the badge would stay at `CDP·-·<port>` until the user pressed `Alt+b`. Adoption uses the same mode-agnostic match spec as `AutoStart`, records the actual mode (headless vs. visible) read from the new process's command line, and re-subscribes `Process.Exited` on the new PID.

## End-to-end smoke check

```bash
curl -sS http://localhost:<port>/json/version
```

A healthy chain returns a JSON blob with `Browser`, `Protocol-Version`, and `webSocketDebuggerUrl`; that single response confirms helper, chrome, and the inspect path are all live.

If the badge shows `CDP·?·<port>`, run `wezdeck-runtime-ops` or restart WezTerm to respawn the helper. See also [`diagnostics.md`](./diagnostics.md) for the runtime-side traceability fields.

## History purge by domain

`browser-history-purge` (PATH CLI, `scripts/runtime/cli/`) deletes given
hostnames from a browser's history and address-bar suggestions — e.g. after
internal services moved domains and the old hosts keep winning autocomplete.
Agent entry: [`skills/browser-agent/SKILL.md`](../skills/browser-agent/SKILL.md)
(`历史记录按域名清理`).

```bash
cp wezterm-x/local.example/browser-history-purge.domains wezterm-x/local/   # once, then edit
F=wezterm-x/local/browser-history-purge.domains
browser-history-purge --target chrome --domains-file "$F"           # dry-run (counts only)
browser-history-purge --target edge --domains-file "$F"             # everyday Edge
browser-history-purge --target brave --domains-file "$F"
browser-history-purge --target chromium --domains-file "$F"         # all installed of the three
browser-history-purge --target chrome-debug --domains-file "$F"     # WezDeck debug profile
browser-history-purge --target chrome --domains-file "$F" --apply --stop   # close, purge, reopen
browser-history-purge --target chrome-debug --domains-file "$F" --apply --stop --no-restart
browser-history-purge --target chrome --recycle-backups --backup-keep 0    # drop old bak only
browser-history-purge --target ego --domains a.example.com --apply
```

- `--target` is **required** and names a [profile id](#browser-glossary); it is
  deliberately independent of `WEZDECK_BROWSER_BACKEND` (backend fills the
  slot; purge names which User Data to scrub). Hostnames match exactly —
  `pollodev.com` does not cover `a.pollodev.com` and vice versa. No domain
  list is built in.
- **`chrome` / `edge` / `brave`**: **everyday** Windows Chromium browsers. Default
  profiles and process names live in
  [`scripts/runtime/browser-history/browsers.tsv`](../scripts/runtime/browser-history/browsers.tsv)
  (`%LOCALAPPDATA%\…\User Data\Default`; `--profile` overrides). Same SQLite
  purge for all three: History (`urls` / `visits` + side tables), Shortcuts
  (`omni_box_shortcuts`, the main "type a word → old host first" source) and
  Top Sites. Dry-run reads temp copies, so it is safe while the browser runs.
  `--apply` refuses (exit 3) while any process of that browser holds the
  target User Data — a process without `--user-data-dir`, or one pointing at
  it — or while its `lockfile` exists; the WezDeck debug Chrome (own
  `--user-data-dir`) does not block everyday targets. Then it backs up the
  three files, deletes, and checks `integrity_check`, orphan visits and
  residue (exit 1 if any fails). With browser Sync on, other devices keep
  their copies. Missing install (no `History`) → skip with a message, exit 0.
- **`chrome-debug`**: WezDeck debug Chrome
  (`chrome_debug_browser.user_data_dir` in `wezterm-x/local/constants.lua`,
  override `BROWSER_HISTORY_PURGE_CHROME_DEBUG_USER_DATA`). Only processes
  with that `--user-data-dir` count as holders. Prefer
  `--apply --stop --no-restart` so the helper can bring headless back;
  `Start-Process --restore-last-session` would drop debug launch flags.
- **`chromium`**: runs `chrome`, `edge`, and `brave` in turn for every install
  that has `Default/History`; skips the rest. If one browser's `--stop` or
  purge fails, that leg is recorded and the others continue; overall exit is
  the worst leg status. `--profile` is not allowed with `chromium`.
- **Backups / recycle**: before delete, copies go to
  `<profile>/.history-purge-bak/<stamp>/{History,Shortcuts,Top Sites}`. On
  verify success, retention keeps the newest `--backup-keep` stamps (default
  **1**; `0` deletes all). Failed verify keeps every stamp for rollback.
  Legacy sidecar `*.bak-<stamp>` files are included. `--recycle-backups`
  applies retention only (no history delete).
- **`--stop`** (chromium-family target + `--apply`) **closes that browser** —
  get explicit consent first. Using the same holder test, it sends a graceful
  `taskkill /PID` to the browser process (no `--type=`), waits 20 s, then
  `taskkill /F` on whatever still holds the profile. Everyday targets never
  touch the debug profile; `chrome-debug` only touches the debug profile.
  Once holders are gone the normal backup / delete / verify runs; everyday
  browsers reopen via `Start-Process <exe> --restore-last-session` unless
  `--no-restart`. If processes survive the forced kill it changes nothing for
  that browser and exits 3 (`refused=stop-failed`). All Windows calls go
  through `windows-shell-lib.sh`.
- **`ego`**: ego (lite) keeps its DB locked and exposes no CDP, so the purge
  drives `chrome://history/?q=<host>` through `ego-browser nodejs`: one
  process per domain (`--per-domain-timeout`, default 180 s), select → shadow
  DOM `删除` → confirm until the search is empty, then a fresh search must
  read back 0. Dry-run reports first-page hits only.
- Observability: one `browser_agent` row per run
  (`browser-history-purge completed|failed`, `target`, `mode`, counts,
  `refused`, `duration_ms`; with `--stop` also `stopped` / `forced` /
  `restarted`; `chromium` may also log `browsers` / `skipped` / `failed`;
  backup fields `backup_keep` / `backup_recycled` / `backup_kept`).
  Tests: `tests/hook-units/test_browser_history_purge.sh`.
