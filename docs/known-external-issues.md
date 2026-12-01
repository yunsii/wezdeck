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

## WSL mirrored mode churns on the `vgate0` VPN adapter

Former #30 (2026-11-21). With the WireGuard / Wintun adapter "Rust Wintun
Tunnel" up on Windows, WSL mirrored mode deletes and re-adds `eth1` about
every 2 s (`ip monitor address`), and Chromium in WSL fails in-flight loads
with `ERR_NETWORK_CHANGED` — why `web/tests/remote.cdp.test.ts` flakes in
WSL; the release gate reruns files that failed only with it once
(`scripts/dev/web-affected-tests.sh`). To settle it: disconnect that VPN and
run `timeout 30 ip monitor address | grep -c '^Deleted .*eth1'`; 0 → file a
WSL issue with `collect-wsl-logs.ps1`, still churning → look elsewhere.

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
