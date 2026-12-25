# Known external issues

Problems this repository can only watch or work around: upstream bugs and
machine / network quirks. Moved here from
[`diagnostics.md#open-questions`](./diagnostics.md#open-questions) on
2026-12-01, former numbers kept for old references. Each says what we do
meanwhile and what would end it. Fixable-by-us questions stay in that list;
how to investigate a host failure is
[`development-environment-troubleshooting.md`](./development-environment-troubleshooting.md).

## VS Code tsgo memory and tuning

Former #5–#7 (2026-08-04), the TypeScript native server (`tsgo`) in VS Code
on the `ai-video-collection` monorepo. `goMemLimit: "6GiB"` fixed the CPU
burn (CPU −93 % at equal or higher RSS; it could not get below 3.94 Gi under
the old 3 GiB limit). Still unmeasured: where the heap goes and whether its
+1.1 Gi drift over 21 h of editing is a leak — take a heap profile with
`js/ts.server.pprofDir` + `dev.saveHeapProfile` (needs `go tool pprof`).
`validate.enabled: false` is honoured (diagnostic calls return in < 5 ms);
`suggest.autoImports: false` is delivered but `Built autoimport registry`
still logs — verify per key against the `config:"…"` struct tags in the
`tsgo` binary, not the settings schema. Settings table:
[`guest-oom.md`](./guest-oom.md).

## Grok clears the screen on focus

Former #14 (2026-08-20). Grok emits `\e[2J` on CSI FocusIn under any
multiplexer; the local fix is the focus-filter wrapper
([`tmux-ui.md#grok-build-in-tmux`](./tmux-ui.md#grok-build-in-tmux)).
`grok update` re-points `~/.grok/bin/grok` at the bare binary, so after every
update run `grok-with-focus-filter.sh --check` → `--install`, then exit /
`--resume` the panes. Ends when stock Grok stops clearing under plain tmux
(`repro-grok-focus-flash.sh inject-real` → `no-clear`); then remove the
wrapper. Upstream report: `/feedback` 2026-08-20.

## Windows PIN re-login (RDP auto-reconnect)

Former #21 (2026-10-19). Infrequent drops to the Windows Hello PIN screen
with the desktop, WezTerm and WSL feeling freshly booted. Event pattern:
Winlogon **4008** (failed to connect the user session) plus a burst of
per-user service **7031** after Terminal Services session arbitration, once
preceded by an RDP **1149** from a private address. Working hypothesis: a
laptop RDP left connected, lid closed, later auto-reconnecting and taking the
console. OPPO 互联 is a confounder, not proven. Meanwhile disconnect mstsc
before closing the lid and turn off client auto-reconnect. Ends when the next
RDP source is identified and a month passes without 4008 + 7031. Separate
from Pad remote lag: [`remote-input-stickiness.md`](./remote-input-stickiness.md).

## WSL mirrored mode churns on the `vgate0` adapter (OPPO Connect)

Former #30 (2026-11-21; cause confirmed 2026-12-17). `vgate0` ("Rust Wintun
Tunnel") is not a VPN: OPPO Connect's `devicespace.exe` (service
`O+Connect Service`, auto-start) creates it. While it exists, WSL mirrored
mode deletes and re-adds its address about every 2 s, though Windows itself
shows a steady address. Chromium in WSL then fails in-flight loads with
`ERR_NETWORK_CHANGED`; curl and ping are fine. This is why
`web/tests/remote.cdp.test.ts` flakes in WSL; the release gate reruns files
that failed only with it once (`scripts/dev/web-affected-tests.sh`).

- Check: `timeout 30 ip monitor address | grep -c '^Deleted'` (0 = quiet).
  Match the interface by address; its `ethN` number changes.
- Workaround: restart `O+Connect Service` from an elevated shell. On
  2026-12-17 the adapter vanished, deletions went from about 5 per 10 s to 0,
  and three Chromium loads logged no `ERR_NETWORK_CHANGED`. The service came
  back without `vgate0`; what recreates the adapter is unknown.
- Otherwise run browser checks in Chrome or Ego on Windows.

Why WSL re-adds it is open; `vgate0` and Cloudflare WARP shared one IPv6
link-local address, which may matter. Ends when the check stays 0 with
`vgate0` up after a WSL or OPPO Connect upgrade.

## Claude Code drops text between thinking blocks

Former #32 (2026-11-23). A reply shaped thinking → text → thinking →
tool_use is written to the session `.jsonl` without the text, so the web
console (which reads only the transcript) cannot show it; the TUI does.
Upstream: [#74260](https://github.com/anthropics/claude-code/issues/74260)
(still open on 2.1.331). Nothing to recover from disk; mirroring the
terminal or owning the process through the SDK was weighed and deferred
(low return). Ends when `scripts/dev/transcript-text-gaps.py` on a fresh
session after a Claude Code upgrade reports 0 suspected drops.

## Fatal machine check on the WSL guest

Former #15 (2026-09-23). The reference panic and its triage table:
[`development-environment-troubleshooting.md#fatal-machine-check-mce--reference-2026-09-23`](./development-environment-troubleshooting.md#fatal-machine-check-mce--reference-2026-09-23).
Still open: whether WHEA-Logger / Hyper-V-Worker
logged a host echo of the 2026-09-23 panic, and whether it was a one-off
thermal / power glitch or a standing hardware path. Pair the next
`kernel-panic-*.txt` MCE with Event Viewer timestamps; escalate to the
memory / XMP / undervolt row only on recurrence.

## Windows programs from WSL run as administrator

Symptom: `ego-browser` reports that ego lite closed the connection because it
is running as administrator, or a window started from tmux never shows up.

Windows does not filter an S4U token, so despite "Limited" the
[`WezDeck WSL Boot` task](setup.md#windows-host-hybrid-wsl) runs as a full
administrator in session 0. It starts WSL first, so the default interop route
(`/run/WSL/1_interop`) belongs to it, and every process without
`WSL_INTEROP` (tmux, agents) uses that route.

After sign-in the Runtime monitor points the default route at the
`WezDeck WSL Keepalive` one, which has the normal desktop token
([`wsl-interop-route.sh`](../scripts/runtime/wsl-interop-route.sh), as root
through `wsl.exe --user root`). Running sessions follow at once. It rechecks
every minute, so a restarted keepalive is picked up, and a guest-side guard
(`wezdeck-interop-guard-<pid>`) puts the boot route back at sign-out.

Check with `scripts/runtime/wsl-interop-route.sh check`, or the `interop=` and
`action=` fields of each `outcome=checked` row in the watchdog `health.log`:
`desktop` is right, `elevated` is the boot route, `broken` means no answer.
If `elevated` persists while signed in, rerun
`scripts/dev/install-headless-runtime-startup.sh`; the link is WSL-internal,
so a WSL upgrade may also have changed it.

Ends when Windows filters S4U tokens or WSL lets a distribution choose its
default interop route.

## Weasel candidate bar missing in one application

Seen once (2026-12-25, Weasel 0.18.0, Chrome 159). Chinese input still
commits in Chrome but no candidate bar shows, while Feishu is fine. Weasel's
server only computes candidates; `weasel.dll` draws the bar inside each
application's own process, so one long-lived process can lose it alone.
Replacing Chrome's main process fixed it with the Weasel server untouched.
Why it broke is unknown; Weasel 0.18.0 had been installed minutes before that
Chrome process started, which is a coincidence until shown otherwise.

Two restarts that do not restart anything:

- Closing Chrome's windows can leave the main process in the background, and
  the next launch reuses it. Use `chrome://restart`.
- Weasel's "redeploy" reloads config and dictionaries; `WeaselServer.exe`
  keeps its PID.

Check process start times before believing a restart. To see which side is
broken, type in the application and list top-level windows of class
`WeaselPanel`: a healthy application owns a visible one under its own PID
(the server's own panel stays hidden).

For agents: do not close Chrome and relaunch it with
`--restore-last-session`; on 2026-12-25 that opened one blank tab. Ask the
person to use `chrome://restart`; `Ctrl+Shift+T` is the way back if a window
was closed.

On recurrence, sample the panel in the broken process before restarting it:
no panel (never created) and a hidden panel (created, not shown) are
different bugs. Ends when that sample supports an upstream Weasel report, or
a Weasel upgrade passes three months without it.
