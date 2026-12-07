# Local Web observability

The host browser batches selected `client-trace` events to a loopback entry
(`POST /api/v1/web-events`, capability `web.events`): the POSIX entry
(`wezdeck-host local`) writes `~/.local/state/wezterm-runtime/logs/web-client.log`
in WSL, the Windows Runtime (when the POSIX entry is down) the file below. Only the production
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
the same `op_id` on the host write and Codex `/new` `session_new_conv` rows.
For local Runtime writes, the browser Origin and clipped UA appear as
`client_origin` / `client_agent` on that row and its 30-day
`remote-write-results.json` receipt; they stay outside the action args and
`client_op` hash, and message text is never logged. `session-sync` marks a
changed total, status or replacement; `chat-render` marks the reveal cursor.
`session-follow` records auto-navigation (`action` = from, `id` = to;
`skipped=cycle` refuses a hop that would bounce back).
`host-diag` / `host-reload` carry the host's `--reason` (why a snapshot,
reproduce steps, or page reload was requested). An accepted `send` means
tmux got the paste and Enter, not that the agent recorded it in the
transcript. Compare these stages with `wezdeck-host diag` when a message is
missing. The local diagnostics page also reads the current `web-client.log`
alongside the Windows and WSL logs.

## Offline cache

The query cache on disk (IndexedDB, `lib/query-provider.tsx`, docs/web-pwa.md
"Offline data") reports as `query-cache`:

- `action=durable` — once per load: whether the browser keeps this origin's
  storage (`state` = `already` | `granted` | `denied` | `unsupported` |
  `failed`), with `length` = bytes used and `total` = quota. `denied` means
  the cache may be evicted under storage pressure (or after a week unused on
  Safari outside the home screen).
- `action=restore` — once per load: `outcome` = `restored` | `migrated` (the
  pre-2026-12-03 single blob, rewritten as records) | `version` (written under
  another `CACHE_VERSION`, dropped) | `empty` | `unreadable` | `failed`;
  `count` queries restored, `skipped` unreadable records dropped, `total`
  records past 7 days dropped, `length` bytes read, `ms` taken. A cache that
  "keeps getting lost" shows here as `version` / `empty` rows, or as
  `denied` above.
- `action=write` — only when a flush fails (`outcome=failed`, `reason` = the
  error name, e.g. `QuotaExceededError`) or writes more than 1 MB
  (`outcome=large`); `count` records, `length` bytes.
- `action=remove` — TanStack could not hydrate the restored cache and dropped
  it.

A remote-mode browser (the phone) posts no events; its ring buffer still
carries them — read them from a `wezdeck-host diag` snapshot:

```bash
jq '[.events[] | select(.kind == "query-cache")]' "$snapshot"
```

## Mobile typing stability

On a phone, focusing the session composer starts a text-free `chat-typing`
sample. The diagnostics snapshot includes `chatTyping.current` while focused
and the last eight anomalous focus periods in `chatTyping.recent` (kept in
browser storage for 24 hours, including across a reload). Each summary holds
fetched message count (including items not yet mounted by progressive history),
input count, viewport and composer resize counts, unprompted
scroll and visible-anchor displacement, frame gaps over 50 ms, long tasks over
80 ms, and thread layout shifts including those after recent input. Gesture
scrolls, new messages, and keyboard/composer resize settling are excluded from
unexpected displacement. No keystrokes or message text are sampled.

Each such move also gets its own event (up to 20 per focus period, so the
ring keeps the rest): `chat-typing-shift` (an unexpected scroll or anchor
move: signed `scroll` / `anchor` / `composer` / `client` / `height` deltas)
and `chat-typing-layout` (a thread layout shift, also right after input:
`value`, `recentInput`, `sources` naming the moving element — a text run by
its parent, `text: true`, with `msg` / `inForm`). Both carry the IME state:
`composing` (between `compositionstart` and `compositionend`),
`sinceInputMs`, `sinceComposeMs` — for "it flashes while composing Chinese"
(2026-12-05; desktop Chromium driven by CDP `Input.imeSetComposition`
did not reproduce it).

`chat-hold-result` records the keyboard-focus hold's scroll correction count,
maximum and total correction, viewport sizes and longest frame gap. Its
correction count and maximum also enter the persisted typing summary. A phone
snapshot with `chatTyping.recent` can distinguish a scroll/geometry shift from
a stalled main thread; stable geometry and frame timing still cannot prove or
exclude a compositor-only pixel flash. This probe does not change pagination
or scrolling behavior.

```bash
native/wezdeck-host/bin/wezdeck-host diag --wait 15 --reason '手机输入时消息区闪烁'
snapshot=/absolute/path/from/diag-output
jq '{chatTyping, holds: [.events[] | select(.kind == "chat-hold-result")]}' "$snapshot"
```

Use the snapshot path printed by `diag` as `snapshot`. A recent record is a
signal to inspect, not proof of a painted flash; compare its route, build and
time with the reported incident.

## Session return flicker

Start with the page where it happened. Record the device, build, route,
whether the detail was reloaded or opened directly, list offset before open,
keyboard state, and whether back used the page button or system gesture.
`wezdeck-host diag` reaches a foreground phone or local browser and prints the
snapshot path; `build` must match `hostRequest.deployed` before judging a fix.
It broadcasts UI steps to every connected client, so do not send a `back` step
when another live page could be affected.
An absent relay socket, hidden page, or unanswered client is missing evidence,
not a clean sample. Use an isolated browser on the same build and report the
device gap until the page is reachable again.

```bash
native/wezdeck-host/bin/wezdeck-host diag --wait 15 --reason 'session return flicker'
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

On a mobile PWA return from an external page, `viewport-return-hold` records
the temporary `visualViewport.height - innerHeight` gap and its duration.
If the gap is within 4–96 px, the shell holds the stable visual height for up
to 800 ms; keyboard and orientation changes outside that range follow the
normal viewport resize path.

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

A tab switch back to 会话 (from 我的 / 工单) used to show `corrections: 2`
with `firstFrameBefore` = the leaving page's height (64 on a 347 × 714
phone's 我的) on every return (2026-12-03): the shell keyed the scroller and
the restore off `state.location`, set before the page renders, while the tab
bar followed `resolvedLocation`, a commit after it. Both now follow the
rendered matches (`console-shell.tsx`), so a healthy tab return reads
`corrections: 0` with `firstFrameBefore = target`. The router copied the
list's offset onto a page it had no entry for (我的 opened at its foot);
`.vt-page` is in `scrollToTopSelectors` (`router.tsx`), so a new page starts
at its top and back restores its own entry.

In 全部, a tab return still read `firstCorrection: scroll` with
`maxDeviationPx` 766 / 502 whenever the last-opened row was off screen, each
paired with `session-follow` `recent-mark` `in_view: false`: the cold-launch
reveal (`session-recent.ts`) was armed per mount, so every remounted list
scrolled that row to the middle and the restore pulled it back. It now runs
once per page load; a healthy return shows no `recent-mark` after the first.

Opening a session from the phone list still read as a flicker after that:
`nav-frames` showed one 55–93 ms gap on every push (2026-12-03). Two causes.
The tab bar has no `view-transition-name`, so it lived in the root snapshot,
whose new state shows at once: it vanished at the start of the slide and left
a blank strip. It is now its own `tabbar` group under the page (`motion.css`)
and steps back with the list. The push also froze for the detail's first
render inside `ViewTransition::ProcessCurrentState`, mostly closed overlays:
every `Sheet` mounted a Base UI drawer root while closed, and every list row
mounted its own context menu root. A `Sheet` now mounts on first open
(`components/ui/sheet.tsx`), and one `SessionRowMenu` serves the whole list
(`session-row-menu.tsx`; a row arms it on contextmenu / touchstart).
Sheet-wrapping components did work while closed too (session info built its
overview / usage / technical rows on every render; tickets, links, skills,
resume, actions and the command panel ran their hooks): they now sit in
`MountOnOpen` (`components/ui/sheet.tsx`), and `SessionInfo` keeps only its
`o` / `l` keys live until the first open. On device the push still read one
66–77 ms gap after the row-menu change; this cut the 4x-throttled thread time
of the push task by ~17 % (median ~340 → ~285 ms, 20 opens each).
On a 4x-throttled Pixel 7 profile the longest task of a push fell from a
median ~300 ms to ~220 ms (20 opens each, interleaved A/B on a loaded host;
noisy, so compare on the device's `nav-frames` `maxGapMs`).

Before shipping a return fix, require a red/green case for the actual path:
list offset 0 and nonzero, detail reload/direct open before back, keyboard
height change, first visible frames, and position after at least 1 s. Wait for
the list to become visible; URL change alone precedes the React commit. Ship
through the usual canary, then check the affected device runs the deployed
build ([`daily-workflow.md#verification`](./daily-workflow.md#verification)).

## Thread jumps to the bottom

"Scrolling back through the history, it suddenly jumped to the newest
message." Two rows in the browser ring say who moved it
(`chat-jump-trace.ts`, `session-detail-read.ts`):

- `chat-jump` — the thread arrived at its bottom from at least 300 px above,
  in one scroll event or within 1 s (a smooth scroll). `source` is the code
  that wrote the position just before (`settle` new messages while
  following, `jump` the 回到最新 button, `landing`, `follow` growth, `hold`
  keyboard, `keep-place` paging); with no mark, `reader` when it glided
  there (`travelMs` > 0: the reader's own fling or smooth wheel — a clamp
  lands in one event and our smooth scrolls are marked) and `external` when
  it arrived in one event: content shrank and the browser clamped, or scroll
  anchoring. `pinned` is the
  follow state the jump found (before arriving), `userAgoMs` the time since the reader's last
  wheel / touch / key, `fromGap` / `travelMs` where it came from and how
  fast.
- `session-push` — reads the host's change pushes started (`session-push.ts`
  via `session-detail-read.ts`): one row per 30 s while pushes arrive
  (`id`, `pushes`, `reads`) and one when the page leaves the session. A
  session that streamed with no such row got no pushes: the page fell back
  to its 1 s / 2.5 s poll (check `session_watch.go` is running in the
  process that answered — relay or local entry).
- `chat-scroll-intent via=scroll` — the thread moved up and away from the
  end with no wheel / touch / key event and no code of ours behind it
  (`watchReaderScroll`): a Pad's trackpad (Android) scrolls this way, so it
  is the reader and unpins. Before 2026-12-03 such a scroll left the thread
  pinned and the next arrival's `settle` pulled the reader back down
  (`chat-jump source=settle pinned=true` with `userAgoMs` in seconds).
- `chat-wheel-up` (`via` = `wheel` \| `key`, `gap`, `dy`) — a wheel notch
  up (or ↑ / PageUp / Home outside a text field) while pinned unpins at
  once (`chat-up-intent.ts`), and for 500 ms near the bottom does not
  re-pin. Before 2026-12-07 unpinning waited for the scroll to get 48 px
  away, and a streaming reply's follow wrote `scrollTop` every frame under
  the browser's ~150 ms wheel glide, cancelling it: a desk needed several
  notches to scroll up mid-reply. Not reproduced headless (CDP wheel
  events do not glide); a desk that still needs several notches with no
  such row points elsewhere.
- `chat-history-reset` — a poll replaced history the page had already
  loaded (merged `start` moved forward): `span` (`full` = the host sent a
  fresh last window, e.g. the transcript got shorter), `before` / `after`
  as `[start, shown]`, `total`, `rev` (`messages_rev` before / after).

```bash
native/wezdeck-host/bin/wezdeck-host diag --wait 15 --reason '翻历史时突然到底'
snapshot=/absolute/path/from/diag-output
jq '[.events[] | select(.kind == "chat-jump" or .kind == "chat-history-reset"
  or .kind == "chat-pin" or .kind == "chat-scroll-intent")]' "$snapshot"
```

`chat-jump source=settle` with a small `userAgoMs` was the follow-up scroll
racing the reader (fixed 2026-12-01: it re-checks the follow state when it
runs). `chat-history-reset` right before `chat-jump source=external` is
[open question #41](./diagnostics.md#open-questions).

## Thread shoots up while loading earlier messages

"Scrolling up, loading more threw me far back in the history." A fetched
page (60 messages) mounts its older part in slices near the top
(`chat-progressive.ts`); `chat-preload` asks the host for the next page
(`chat-preload.ts`). Rows in the browser ring:

- `chat-backfill` — a slice was asked for (`scrollTop` at most 160).
- `chat-backfill-anchor` — the slice mounted: `shift` is how far the first
  message on screen moved down in the content, `found` whether that message
  was still there, `scrollTop` where the reader ended. The page moves the
  reader by `shift` itself, with the browser's scroll anchoring off from the
  request to the mount: left to the browser, a slice mounted during a fling
  did not move the page (ego, 2026-12-04: `scrollTop` 133 → 90 with 1234 px
  mounted above), so the reader stayed at the top and the next slice and
  the next page followed at once. `found=false`, or a row whose `scrollTop`
  is near 0 after a large `shift`, is that failure back.
- `chat-preload` — the next page was requested (`trigger` `auto` /
  `ensure-user` / `manual`, `before`, `scrollTop`).

Reproduce on this machine with the person's viewport:
`scripts/dev/repro-session.sh --id SID --diag SNAPSHOT --scenario fling`
(Chromium's own fling after fast flicks; `scroll-up` drags never start one).

## Local bridge & HTTP slow-request timing

- `wezdeck-host relay` logs `event=rpc_slow` (`>= 300 ms`, override
  `WEZDECK_RELAY_SLOW_RPC_MS`) with `read_ms` / `live_ms` / `cards_ms` /
  `post_ms` / `meta_ms` / `transcript_ms` / `screen_ms` phase breakdowns on
  `sessions` / `session` into `relay.log`.
- `wezdeck-host serve` logs `event=bridge_rpc` (`via=local`, excluding fast
  `bridge.status` / `remote.diag.pending` heartbeats) and threshold-gated
  `event=bridge_rpc_slow` (`>= 300 ms`, override `WEZDECK_BRIDGE_SLOW_RPC_MS`,
  with `read_ms` / `live_ms` / `cards_ms` / `meta_ms` / `transcript_ms` phase
  breakdowns on `remote.sessions` / `remote.session`) into `relay.log`.
- `RuntimeWebServer` logs `slow http request` (`>= 500 ms` or HTTP 5xx) into
  `helper.log` under `wezdeck_runtime`; the local entry logs the same as
  `slow http request` rows (`category=local_http`) in the WSL `runtime.log`.
- Summarise both local bridge and remote relay RPC timings together via
  `scripts/dev/relay-latency-report.sh` (`--via local` for loopback only).
