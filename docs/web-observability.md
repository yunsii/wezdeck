# Local Web observability

The host browser batches selected `client-trace` events to the loopback Runtime
(`POST /api/v1/web-events`, capability `web.events`). Only the production
console's allowed write origin can submit them; a remote-mode browser sends
none. The Runtime accepts at most 20 events / 64 KiB per batch, keeps only
allowlisted scalar fields (route pathname only; no message text, token,
query or hash), and rotates
`%LOCALAPPDATA%\wezterm-runtime\logs\web-client.log` at 1 MiB with three
older files. The browser queues at most 120 events while the Runtime is down;
`browser queue overflow` records the number lost after it reconnects.
Delivery is best effort: a page closed before its next flush can lose its tail,
and a retry after a partial disk write can duplicate a `page` + `seq` pair.

```bash
scripts/dev/web-events.sh                 # newest 200 local Web events
scripts/dev/web-events.sh '<session-id>'  # search current + rotated files
scripts/dev/web-events.sh '<op-id>'       # browser + relay write stages
```

`web-write` records requested / host-accepted / failed; `relay.log` records
the same `op_id` on the host write. `session-sync` marks a changed total,
status or replacement in the host snapshot; `chat-render` marks the reveal
cursor after the page painted. `session-follow` records an auto-navigation
from a replaced / redirected session id (`action` = from, `id` = to; with
`skipped=cycle` when the page refuses a hop that would bounce back).
`host-diag` / `host-reload` carry the host's `--reason` (why a snapshot,
reproduce steps, or page reload was requested). An accepted `send` means
tmux got the paste and Enter, not that the agent recorded it in the
transcript. Compare these stages with `wezdeck-wsl diag` when a message is
missing. The local diagnostics page also reads the current `web-client.log`
alongside the Windows and WSL logs.

## Session return flicker

Start with the page where it happened. Record the device, build, route,
whether the detail was reloaded or opened directly, list offset before open,
keyboard state, and whether back used the page button or system gesture.
`wezdeck-wsl diag` reaches a foreground phone or local browser and prints the
snapshot path; `build` must match `hostRequest.deployed` before judging a fix.
It broadcasts UI steps to every connected client, so do not send a `back` step
when another live page could be affected.
An absent relay socket, hidden page, or unanswered client is missing evidence,
not a clean sample. Use an isolated browser on the same build and report the
device gap until the page is reachable again.

```bash
native/wezdeck-wsl/bin/wezdeck-wsl diag --wait 15 --reason 'session return flicker'
snapshot=/absolute/path/from/diag-output
jq '{build, deployed: .hostRequest.deployed, page, scroller,
  returns: [.events[] | select(.kind == "session-list-return")],
  navigation: [.events[] | select(.kind == "nav-frames")],
  list: [.events[] | select(.kind == "session-list-diff" or .kind == "layout-shift")]}' "$snapshot"
```

| Signal | Meaning / next check |
|---|---|
| `session-list-return.source=fallback` | No saved list offset, including direct or reloaded detail; target must be 0. `saved` keeps the previous list offset. |
| `firstFrameAfter != target`, `maxDeviationPx >= 4`, or `finalTop != target` | Real scroll displacement. `firstFrameBefore`, `firstCorrection`, `corrections`, `resizes`, and `startHeight` / `endHeight` show whether it arrived on mount, by scroll, or with keyboard resize. |
| `sample-list.scrollSource=none` | No scroll container was sampled: `scrollJumps=0` says nothing. `page` means the phone list, `split-list` the wide list; compare `scrollStart`, `scrollEnd`, and `maxScrollDelta`. |
| Scroll values stable, `session-list-diff.orderChanged` or added / removed rows | List data moved. Compare the host epoch and explicit refresh before changing scroll code. |
| Scroll and row positions stable, `layout-shift` or `nav-frames.maxGapMs > 50` | Rendering or compositing. Record painted frames on the same device/viewport; a final screenshot and `scrollTop=0` do not prove there was no flash. |

With `stop=interaction`, a changed `finalTop` can be deliberate user scrolling;
judge the first-frame values and correction count instead.

`session-list-return` is one row per return after settling or the next user
action/navigation. It replaces per-frame correction rows so a 1 s scroll fight
cannot evict the preceding navigation from the 300-event browser ring. Local
Web pages also send its scalar fields to `web-client.log`; remote pages retain
it in the pulled snapshot. If the page closed before the row was sent, inspect
the snapshot's `previous` navigation and restore events. `firstFrameBefore`
and `firstFrameAfter` are rAF DOM readings, not painted pixels. `sample-list`
starts **after** a diagnostic step, so it can miss the first return frames;
pair it with `nav-frames` or an
isolated CDP/Ego painted-frame capture.

Before shipping a return fix, require a red/green case for the actual path:
list offset 0 and nonzero, detail reload/direct open before back, keyboard
height change, first visible frames, and position after at least 1 s. Wait for
the list to become visible; URL change alone precedes the React commit. Ship
through the usual canary, then check the affected device runs the deployed
build ([`daily-workflow.md#verification`](./daily-workflow.md#verification)).

## Local bridge & HTTP slow-request timing

- `wezdeck-wsl relay` logs `event=rpc_slow` (`>= 300 ms`, override
  `WEZDECK_RELAY_SLOW_RPC_MS`) with `read_ms` / `live_ms` / `cards_ms` /
  `post_ms` / `meta_ms` / `transcript_ms` / `screen_ms` phase breakdowns on
  `sessions` / `session` into `relay.log`.
- `wezdeck-wsl serve` logs `event=bridge_rpc` (`via=local`, excluding fast
  `bridge.status` / `remote.diag.pending` heartbeats) and threshold-gated
  `event=bridge_rpc_slow` (`>= 300 ms`, override `WEZDECK_BRIDGE_SLOW_RPC_MS`,
  with `read_ms` / `live_ms` / `cards_ms` / `meta_ms` / `transcript_ms` phase
  breakdowns on `remote.sessions` / `remote.session`) into `relay.log`.
- `RuntimeWebServer` logs `slow http request` (`>= 500 ms` or HTTP 5xx) and
  `slow wsl bridge call` (`>= 300 ms` read / `>= 1000 ms` write, plus
  `elapsed_ms` on bridge failures) into `helper.log` under `wezdeck_runtime`.
- Summarise both local bridge and remote relay RPC timings together via
  `scripts/dev/relay-latency-report.sh` (`--via local` for loopback only).
