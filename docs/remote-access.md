# Remote access (remote web console → sessions and tickets)

Status: **live** (2026-11-22). A paired remote web console opens
`https://wezdeck.yuns.love/console/sessions` from anywhere: collab tickets, runs and
transcripts, every live agent session on the host (read its conversation,
send it a message, answer its confirmation dialog), and replies to tickets
waiting on you. Writes need a device key the host approved once.

Agent coding from the phone is still OpenClaw ([`mobile-access.md`](./mobile-access.md));
this doc covers the structured ticket view.

Terms (host, terminal, local / remote web console, desktop / mobile,
device): [`architecture.md#terms`](./architecture.md#terms).

## Shape

```mermaid
flowchart LR
  P[Remote web console] -- "HTTPS + WebSocket /relay/client" --> W[Worker wezdeck.yuns.love]
  W --> D[HostRelay Durable Object]
  H[wezdeck-host relay on the host] -- "outbound WebSocket /relay/host" --> W
  P -. "WebRTC DataChannel (preferred)" .-> H
  H --> T[ticket api → ~/.agent/tickets]
```

| Part | Code |
| --- | --- |
| Worker entry (`/relay/*` → DO, rest → TanStack Start SSR) | `web/src/server.ts`, `web/wrangler.jsonc` |
| HostRelay DO (forwarding, presence, auth) | `web/src/relay/host-relay.ts` |
| Browser link (WebRTC first, WebSocket fallback, latency) | `web/src/lib/remote-link.ts`, badge `web/src/features/remote-badge.tsx` |
| Collab reads choose loopback Runtime or the link | `getCollab` in `web/src/lib/runtime-client.ts` |
| Host side | `native/wezdeck-host/relay.go` (`wezdeck-host relay`) |
| Install / tokens / pairing | `scripts/dev/install-remote-relay.sh` |
| Acceptance | `web/tests/remote.cdp.test.ts` |

- The host only dials **out**; no port is opened and NAT does not matter.
- The DO only forwards frames. What can run is decided on the host by the same
  allowlist as the Runtime bridge (`collab.Flags` in `internal/collab/collab.go`): read actions
  only, values regex-checked.
- On the host itself the page keeps using the loopback Runtime; the remote
  link starts only when loopback is unreachable (or with `?remote=1`).

## Transport order

1. The browser opens `wss://…/relay/client` (always kept: presence,
   signaling, fallback).
2. When the host is online it offers a WebRTC DataChannel (STUN
   `stun.cloudflare.com`, non-trickle: SDP carries all candidates, one
   round trip over the relay socket). pion on the host answers.
3. DataChannel open → requests and pings move to it; the relay carries
   nothing else. Not open within 15 s, ICE `disconnected` for 3 s, or ICE
   failed → stay on the WebSocket relay; retry WebRTC every 60 s (or back off
   60 s → 180 s → 600 s when `samePublic=no`, reset on `online` / manual retry).
   In the foreground, 3 consecutive missed pongs (6 s) or a silent RPC timeout
   fall back from WebRTC or force-reconnect a half-open WebSocket; returning to
   the foreground or regaining network (`visibilitychange` / `online`) resets
   reconnect backoff and sends an immediate 4 s liveness probe.

Why direct often fails on a phone, and the mic button: mobile browsers hide
their LAN address behind mDNS (`xxxx.local`); the host cannot resolve it
(multicast replies do not reach WSL) and cannot be dialed first either — the
Hyper-V firewall blocks all inbound to WSL (`DefaultInboundAction: Block`),
and opening it on a work machine is not the trade we want. So while on the
relay after a failed attempt the badge offers **授权以局域网直连**: a
microphone grant makes the browser offer its real address (stream closed
immediately, nothing recorded — fe1's meeting-link trick), the host then dials
out and the stateful firewall lets the replies in. It only helps on the same
LAN; across networks direct needs hole punching or TURN. The host's answer
carries `samePublic`, so the button is hidden when the device is on another
network and the badge tooltip says hole punching failed.

`rtc_answer` log rows carry `offer_cands` / `answer_cands` (counts per
candidate type, `mdns=` for hidden host addresses) and `same_public=yes|no|unknown`
(both sides' STUN addresses equal or not; addresses are not logged). First
phone records: `host=4(mdns=4) srflx=2 same_public=no` → ICE failed after
30 s every time (phone and the office host on different networks; the office
side / VPN blocks UDP hole punching). Steady state there is the WebSocket
relay unless TURN is added.

No TURN yet: when hole punching fails (common on carrier CGNAT) the
WebSocket relay is the fallback. `?transport=websocket` forces it.

## Sessions

What the relay answers about agent sessions — the session RPCs (list,
transcript, send, keys, new session / ticket, clear), local reads for a
browser on the host, attachments, repo to-dos, diagnostics on demand,
account limits and the agent adapter contract — lives in
[`remote-sessions.md`](./remote-sessions.md). Writes among them are signed
as described next.

## Writes: device keys

The remote web console creates an ECDSA P-256 key in the browser (non-extractable,
IndexedDB `wezdeck-device`) and registers its public half; the host approves
it once:

```bash
scripts/dev/install-remote-relay.sh --devices          # pending / approved
scripts/dev/install-remote-relay.sh --approve <id>     # id = sha256(pub)[:8] hex, shown in the web console
scripts/dev/install-remote-relay.sh --revoke <id>
```

Each write carries `{device, payload, sig}`: the host verifies the signature
over the exact payload text, then uses only the signed `action` / `args`,
rejects a clock skew over 2 min and any reused nonce (seen nonces kept 5 min
in `remote-nonces.json` beside the store, so a restart does not reopen the
window; `nonce_store.go`). Message text is pasted with ESC / control
characters dropped (`paste_safe.go`): an embedded `ESC[201~` ended the paste
and the rest typed keys (Shift+Tab) past the `key` allowlist. Store:
`~/.config/wezdeck/remote-devices.json` (0600); `relay.log` is 0600 too. Cloudflare (or anyone holding
the pairing token) can read but cannot forge a write. Logs: `event=write` /
`event=write_denied` rows with device id.

Browser writes carry `client_op`. Except for upload chunks, the host stores
`started` and the result in `remote-write-results.json` (0600, 30-day done-receipt prune).
Local Runtime writes also retain the browser Origin and clipped UA as `client_origin` / `client_agent`;
this metadata stays outside action args and the dedup hash. A duplicate returns that result;
`write.status` lets the same device query it after a lost reply. A `started` write is never replayed automatically.
Desk-input hold errors discard the receipt for timed retry; local Runtime has the same read.

### Hardening (2026-12-01 audit)

- **Web Push** took only the shared token (a revoked device kept getting titles; any holder could hijack another id). `subscribe` / `unsubscribe` / `prefs` / `test` now carry a device-key proof (`host-push.ts` `verifyPushProof`: id = sha256(key)[:8], ECDSA over `{a, d, ts, e}`, ±2 min); the host lists approved ids on `hello` and each `push.emit`, the DO delivers only to those (its `host_offline` push uses the last list), a token rotation drops all subscriptions, max 16. Logs: `push_denied`, `push_reset`, `push_sent unapproved=N`.
- **Pane writes**: `ticket.manager.send` goes through `pasteSafe` (a raw `ESC[201~` typed the rest as keys) and the 20000-char cap; `guardSession` writes only to a pane still running an agent binary (was: refuse bash / zsh / sh only).
- **`session.file`** (text, and images up to 4 MB) reads the session's own checkout, plans and artifacts, then any checkout of a repository in `repos` (not one rooted at `$HOME` or above); it refuses `*.env`, `.git/`, `.ssh/`, `.gnupg/`, `.aws/`, `shell-env.d/`, `wezterm-x/local/`, and a cwd / repo root at or above `$HOME`; URL credentials are redacted. `collab.diff` reads regular untracked files only, ≤ 1 MiB.
- **Accepted risk**: the loopback entry (`wezdeck-host local`, `127.0.0.1:35793`) and, behind it, the Windows Runtime's action endpoint (`127.0.0.1:35791`) trust a local write that sends the console's `Origin` (a local process can forge it). On this single-user host such a process already runs as the user and can drive tmux directly; closing it would make the host browser pair like a phone. Reopen if another Windows user, a network-allowed agent sandbox or mirrored-network containers appear. The console origin is the larger trust anchor: whoever can deploy `wezdeck.yuns.love` (the Cloudflare account, its API token, the web build's dependencies) controls this host, because that page writes locally and its same-origin script can use the browser's non-extractable device key to sign. Device signatures stop forgery from other origins, not from a malicious deploy; guard those accounts (2FA, an API token scoped to this zone's Workers).
- **Rate limit**: Cloudflare zone `yuns.love` rule `688d7d33…` (phase `http_ratelimit`, Free plan's one rule): `wezdeck.yuns.love` except `/assets/*`, per IP + colo, 60 requests / 10 s → block 10 s; verified a burst gets 429 after ~60 and recovers, the host relay's open socket untouched. Anonymous requests could otherwise burn the daily free quota.
- **Headers / CSP**: HTML gets `frame-ancestors 'none'`, `X-Frame-Options`, HSTS, `nosniff` (`web/src/security-headers.ts`, `public/_headers`), plus `script-src 'self' 'nonce-…'`, **enforced since 2026-12-03** (report-only from 12-01 20:36 logged no `csp_violation` from real use; Workers logs on this plan keep about 3 days, so a 7-day window cannot be queried at once): `server.ts` mints a nonce per request, `router.tsx` sets `ssr.nonce` so every SSR script carries it, violations go to `/relay/csp-report` (no token, ≤ 8 KB, logs `csp_violation` with directive and origin+path only). zod is imported from `#/lib/zod` (jitless; its `Function('')` probe counts as eval). Mermaid output is re-sanitized with DOMPurify before insertion (`mermaid-block.tsx`), `htmlLabels` kept. A blocked script still reports there; query `scripts/dev/relay-cf-logs.sh --service web --hours 72 --event csp_violation`, and roll back by setting the policy as `content-security-policy-report-only` again in `security-headers.ts`.

Hardening (2026-11-23 review): the device store is read-modify-written by
both the relay (register) and `install-remote-relay.sh` (approve / revoke)
under one `flock` on `remote-devices.json.lock`, and the relay writes it
atomically (tmp + rename), so a revoke cannot be undone by a racing register;
device names drop control characters (stored and printed) so `--devices`
cannot be spoofed with escape sequences. A device also sends `info`
(`clientInfo` in `device-state.ts`: Chromium's UA client hints — real
brand, major version, OS version, model — else the UA parsed by `bowser`,
MIT; ua-parser-js 2.x is AGPL — plus standalone, language, screen, the UA
clipped to 300) and every page load refreshes it and `seen_at` (written
only when the info changed or an hour passed); `--devices` prints
"Chrome 157 · Android 16 · model", added, last seen. The name used to be
the UA's first "(…)" — "Linux" for a Chrome phone (frozen UA), "Android 16"
for Firefox — too little to pick the device to revoke. A pairing-token rotation also sends
the host `bye` for every evicted cid, closing that client's WebRTC peer, not
only its DO socket. `diag.submit` accepts chunks only from the cids the
request was pushed to, once each. A `#pair=` link must look like a token
(`[A-Za-z0-9_-]{16,128}`) and needs a confirmation before it replaces a
different token on the device. Each paste uses its own tmux buffer, a resent
upload chunk counts toward the 8 MB limit, relay log `action=` values are
quoted, `session.image` serves only listed sessions, and `ticket attach`
rejects a recorded session id that is not `[A-Za-z0-9_-]{1,128}`.

## Badge

The collab header shows the link when the page is remote:

| Badge | Meaning |
| --- | --- |
| `WebRTC 直连 · 局域网 · N ms` | DataChannel, host-side address private |
| `WebRTC 直连 · 公网 · N ms` | DataChannel through NAT / public IPv6 |
| `WebSocket 中转 · N ms` | via the Durable Object |
| `主机离线` | host socket not connected (DO presence) |
| `令牌无效，请重新配对` | handshake refused (checked via `/relay/auth`) or evicted with close 4401 after a token rotation; no retry loop |

N = median of the last 5 round trips (ping every 2 s, end-to-end to the host
process). Hover shows the last WebRTC failure. Data attributes
(`data-mode`, `data-path-detail`, `data-rpc-webrtc`, `data-rpc-websocket`)
are what the acceptance test reads.

Measured 2026-11-21 (same home LAN, production):

| Client | WebRTC | WebSocket relay |
| --- | --- | --- |
| Windows Chrome → WSL host | LAN, `host↔host <private-host-ip>`, 1 ms | 85 ms |
| WSL headless Chromium | public IPv6 host candidate, 1 ms | 91 ms |

## Protocol

JSON text frames with `t`:

| Direction | Frames |
| --- | --- |
| browser → DO | `rpc {id, action, args}` · `sig {data: offer}` · `ping {id}` |
| DO → host | same plus `cid` (one per browser socket) · `bye {cid}` |
| host → DO | `res {cid, id, ok, result\|error}` · `sig {cid, data: answer}` · `pong {cid, id}` · `hello` |
| DO → browser | `host {online, since}` · host frames without `cid` |
| DataChannel | `rpc`/`res`, `ping`/`pong` without `cid` |

Host keepalive is the literal text `ping`, answered by
`setWebSocketAutoResponse` without waking the DO. Both sockets use the
hibernation API, so an idle link costs no DO duration; usage stays far
inside the Workers Free allowance.


A reply over 200 KB goes over the DataChannel as `part` frames (`{t:"part", id, seq, total, data}`, 60 KB slices of its JSON text cut on UTF-8 boundaries; `relay_parts.go` → `web/src/lib/reply-parts.ts`): Chrome takes at most 256 KiB per DataChannel message, and a bigger send used to fail silently, leaving the web console to time out. A failed send logs `rtc_send_error`.

## Auth (MVP)

Two random tokens in `~/.config/shell-env.d/wezdeck-remote.env` (0600),
mirrored as Worker secrets `RELAY_HOST_TOKEN` / `RELAY_CLIENT_TOKEN`:

- host: `Authorization: Bearer` on `/relay/host` (an unset secret refuses
  every host — `relay/auth.ts`; "Bearer undefined" used to get in);
- browser: subprotocols `wezdeck.v1, token.<secret>` (browsers cannot set
  WebSocket headers); stored per device in `localStorage` from a
  `#pair=<token>&invite=<one-time>` link (the fragment never reaches the server).

One-time approval invite (2026-11-27): `install-remote-relay.sh --pair` mints a
single-use `invite` (SHA-256 stored in `remote-devices.json` `invites[]`, valid
24 h) alongside the shared client token. Already-approved devices keep working
and can re-pair with the same link (consuming the invite so strangers cannot
reuse it); once a pairing link is bound (or the host already has devices and a
link carries no invite), new unknown devices calling `device.register` are
refused (`device_register_denied` with `reason=pairing_already_bound |
invite_already_used | invite_expired | invite_invalid`) and never enter
`pending`. Running `--pair` again issues a fresh invite for the next new device.

Host socket failover & relay observability (2026-11-27): `HostRelay` tracks each
host socket with a short `hid`, marks superseded sockets `replaced` before
closing (`4000`), routes client frames to the newest `OPEN` non-replaced host
socket, and catches `host.send()` failures (`host_send_error`) instead of
blackholing frames onto a stale/closing index-0 socket after a TCP reset.
`/relay/health` reports `hosts`, `hosts_total`, `host_id`, `clients`, and
`clients_total`; Cloudflare Worker logs record `host_connected`, `host_closed`,
`host_send_error`, `client_connected`, `client_closed`, `client_send_error`
(closing broken client sockets and notifying the host `bye`), and
`presence_changed`. The host relay also logs `send_error` / `ping_error` if
writing to the DO socket fails; the page's `linkEvents` ring (80, apart from
UI traces) keeps disconnect / timeout forensics. Reads in flight on a dying
page socket are resent at once (`rpc_resend`, `dropInflightReads`).

WSL disk reclaim started from **主机 → 主机资源 → WSL 磁盘** uses a signed
`disk.reclaim.start` request. The host records the verified device ID and
task ID on NTFS before WSL stops. The Windows worker keeps writing phase and
outcome there while the WSL relay is unavailable. On reconnect,
`device.hello` causes the relay to send `disk.reclaim.progress` to that
device, and later state changes use the same targeted frame. The page also
refetches `disk.reclaim.status` so a missed frame cannot hide the final
result. No raw command or transcript enters the push frame; only task ID,
phase, clipped error and reclaimed byte counts do. The loopback Runtime uses
the same signed-off UI flow with a browser-local target ID and status polling.
Any device also gets `last` (latest run of any origin, first error clause)
and `disk` (disk-guard's gap): a 上次 line, and under 10 GiB 不值得为此重启.

Rotation (`rm` the env file, rerun install + `--push-secrets`) evicts open
browser sockets: each carries a SHA-256 tag of its token, checked by the DO on
every message and on every new connection (the host reconnects with the new
token right away).

Reads need an approved device too (2026-11-24, `relay_auth.go`). The
client token is one secret every paired browser shares, so it names no
device: revoking a device used to drop only its write key while it kept
reading everything (a revoked Firefox did, re-registering right after). Now
each relay connection (cid — its DataChannel is the same cid) first sends
`device.hello`, signed like a write (device key, ts, nonce); the host binds
that cid to the device and checks, on every read, that the device is still
approved — a revoke refuses the next read and drops its WebRTC peer, no
reconnect needed. WebRTC signaling (`sig`, capped at 16 peers) and host
diagnostics pushes / `diag.submit` also require an approved `device.hello`
connection, so an unapproved or revoked browser cannot probe host ICE
candidates or inject diagnostics. Open without `device.hello`:
`device.register`, `device.hello`; writes carry their own signature (`diag.submit`
also runs `device.hello` and retries once on `NotApprovedError`). The host
persists recent `cid → device` bindings (2 h TTL in `relay-authed.json`, 0600,
still re-checked against `remote-devices.json` on every read) across relay
restarts so DO-buffered RPCs do not hit `read_denied`, and browsers proactively
re-send `device.hello` whenever `host.since` advances; a read still refused as
not approved on a socket that already said hello retries once (`retriable` in
`remote-auth.ts`; `remote-test-stack.sh restart-relay` reproduces it). The
page says hello once per socket (`remote-link.ts`) and maps
the refusal to "not approved — 我的 › 设备授权" (`remote-auth.ts`); a new
device requests access there (the button was 启用写入). Logs:
`device_register` (cid, device id, state), `device_hello` (ok / err),
`read_denied` (cid, action). A `device.register` the host never answered (link still connecting, a timeout) is `unconfirmed`, not 等待批准: the page retries it when the link comes up, on return to the front and every 10 s (`retryUnconfirmed` in `device-state.ts`, client trace `device-register-retry`); until 2026-12-05 it waited for 重新检查 and held back every write meanwhile — seen-acks silently, so viewed sessions stayed 未查看. The test stack runs `WEZDECK_RELAY_OPEN_READS=1` and `WEZDECK_TEST_FAKE_AGENT_PANES=1` (its `cat` sessions take writes)
(honoured only with a private `WEZDECK_ATTENTION_FILE`: its browsers' keys
cannot be pre-approved); `WEZDECK_TEST_GATED_READS=1` starts it gated to
walk approve → read → revoke by hand. `/relay/health` requires
`Authorization: Bearer <client or host token>` (`--check` loads and sends the
client token) and returns `401` without touching the Durable Object otherwise.

Writes add device signatures (above). Cloudflare Access in front of
`/console` + `/relay/client` and pinned DTLS fingerprints remain follow-ups
([open questions](./diagnostics.md#open-questions)); Access is not enabled on
the account yet.

## Cost and free tier

Everything runs on the Cloudflare **Workers Free** plan; nothing here can
produce a bill — over a limit, that kind of call fails until 00:00 UTC
(08:00 Beijing) and then works again. Checked against the official
[Durable Objects pricing](https://developers.cloudflare.com/durable-objects/platform/pricing/)
in 2026-11:

| Resource | What uses it | Free limit / day |
|---|---|---|
| Worker requests | SSR pages, the relay handshake, `/relay/auth`, `/relay/health`, `/relay/usage` (static assets are free) | 100,000 |
| Durable Object requests | the `HostRelay` object: each WebSocket **upgrade** is 1, **incoming** WebSocket messages count **20:1**; outgoing messages and protocol pings are free | 100,000 |
| Durable Object duration | 128 MB × wall time while the object is active and cannot hibernate | 13,000 GB-s |

Why WebSocket stays cheap here: `HostRelay` uses the hibernation API
(`ctx.acceptWebSocket`), so between messages it is hibernation-eligible and
bills no duration even with a web console and the host connected all day; the host's
keepalive `ping` is answered by `setWebSocketAutoResponse` (no wake, no
time). What is billed is the incoming messages: every RPC is two (web console →
relay, host → relay) and the web console's RTT ping every 2 s is two more. The
busiest hour in the relay log (2026-11-22) had 810 WebSocket RPCs: ≈ 1,620
+ 3,600 ping messages ≈ 5,400 incoming / h ≈ 270 requests / h — a full day
at that rate is ≈ 6,500 of the 100,000 Durable Object requests. A direct
WebRTC DataChannel bypasses the relay and costs nothing. Free plan requires
SQLite-backed Durable Objects (`new_sqlite_classes` in `wrangler.jsonc`).

**Usage card** (我的 › 用量, `console-usage.tsx` → host `usage` → `/relay/usage`,
`relay/usage.ts`, adapted from forge's admin usage page): today's Worker
requests, Durable Object requests / duration and WebSocket messages in /
out against those limits, from the Cloudflare GraphQL Analytics API,
cached 5 minutes. Analytics count every message while billing counts
incoming ones 20:1, so the card computes the billable number itself:
`durableObjectsInvocationsAdaptiveGroups` grouped by `type` —
`hibernation` is one incoming WebSocket message delivered to the
hibernating relay (the periodic dataset's `inboundWebsocketMsgCount` stays
0 under hibernation), `http` is upgrades and presence fetches — billable =
http + ⌈hibernation ÷ 20⌉. `durableObjectsPeriodicGroups` (`activeTime` in
µs, `outboundWebsocketMsgCount`) cannot filter by script, so it is summed
over the `namespaceId`s the invocations reported; `workersInvocationsAdaptive` and `durableObjectsInvocationsAdaptiveGroups` both
filter `scriptName_in: ["wezdeck", "wezdeck-relay-do"]` so DO metrics stay
accurate after the standalone DO split. Measured 2026-11-22 (UTC day, ≈ 13 h in): Worker
949 requests; relay 245 http + 30,505 messages ≈ 1,771 billable of 100,000;
active 16.5 s ≈ 2 GB-s of 13,000. The card shows relay duration as time
(GB-s ÷ 0.128 — the relay's fixed 128 MB, counted decimal as Cloudflare's
pricing examples do, "seconds * 128 MB / 1 GB": 13,000 GB-s ≈ 28.2 h a day);
GB-s itself is explained once, in words, under 怎么计费 (zh 「GB-秒」, the
domestic clouds' rendering; Cloudflare's own zh pages keep "GB-s"), never as
a bare ratio. Numbers keep to one line (the name wraps instead). The token lives in the account that owns
the Worker (the personal Cloudflare account shown by `wrangler whoami`),
named `wezdeck usage (analytics read)`. It needs two Worker secrets — an
API token with only **Account › Account Analytics › Read** and the account
id:

```bash
cd web
npx wrangler secret put CF_ANALYTICS_TOKEN   # paste the read-only token
npx wrangler secret put CF_ACCOUNT_ID        # the account id (dashboard / wrangler whoami)
```

Without them the card says so and shows dashes. The page asks the host
(`usage` over the relay, a gated read: approved devices only —
`relay_usage.go`), and the host fetches `/relay/usage` with the host token,
the only credential the Worker accepts there (401 otherwise; it never wakes
the relay object). It used to take the shared client token, so a revoked or
never-approved browser still read the account's usage (2026-11-24).

## Testing locally

`scripts/dev/remote-test-stack.sh start [--home DIR]` builds the web app,
serves the production build with the Worker + `HostRelay` on `:3018`
(`vite preview`) and starts a throwaway host relay whose attention file,
device approvals, uploads, Claude status snapshots and a private copy of the
ticket store, sent-message outbox and deferred-message queue (new tickets /
replies write only the copy; a ticket run and new session's open-task-window
are stand-ins) all live in a temp dir
(`--home` also points it at fixture transcripts); it prints the `export`
lines the cdp tests need (`WEZDECK_TEST_ATTENTION`, `WEZDECK_TEST_DEVICES`,
`WEZDECK_TEST_UPLOADS`). `stop` ends it; the systemd relay is never touched.
Hand-typed stacks twice forgot `WEZDECK_REMOTE_UPLOADS` and wrote test
uploads into the real uploads dir — use the script.

A second stack beside another session's (another worktree) needs its own
port and a **short** state dir: `WEZDECK_TEST_STACK_PORT=3028
WEZDECK_TEST_STACK_DIR=/tmp/<short> … start`, then `eval` the printed
exports (they include `WEZDECK_REMOTE_URL`). `start` refuses a port that
already answers `/relay/health` — on 2026-11-25 a second stack's relay
joined the first one's `HostRelay` and the two kept replacing each other —
and a state dir over 90 bytes (unix socket paths cap at 108, so
`relay.sock` failed to bind). `start` records the port in the state dir and the exports carry `WEZDECK_TEST_STACK_PORT`: a cdp test's `restart-relay` without it once fell back to 3018 and knocked another session's relay off (2026-12-01). The relay runs with `WEZDECK_REPO` = the
stack's checkout (its `ticket` CLI is the code under test, not the primary
tree's) and `TICKET_COLLAB_RUN_CMD` = the run stand-in, so a fan-out
approved from the page dispatches nothing real. A worktree also needs
`web/.dev.vars` (gitignored; the stack's dev tokens) copied from the
primary checkout before its first build.

Versions are source fingerprints (`scripts/dev/source-fingerprint.sh DIR`:
the last commit touching it, `-dirty-<hash>` with uncommitted edits; web
tests excluded): the stack builds the web with it as the build id, and
`build.sh` stamps it into the relay, which logs `event=connected
version=…`. Before any cdp test, `web/tests/version.setup.ts` compares the
served `/build.json` and the test relay's version with the working tree and
stops with "restart the stack" on a mismatch — a stale stack once passed for
a real bug (`WEZDECK_SKIP_VERSION_CHECK=1` to probe an old build on purpose). Each file then re-checks in a few ms (`web/tests/stack-health.setup.ts`): the served build id must still be the run's and a console page's entry assets must load, else that file fails at once naming the cause — a `web/dist` rebuilt under a running preview once 500'd its old chunk names and 9 files timed out test by test (2026-12-01).
`ensure [--home DIR]` does that check first — plus the relay HOME the stack
was started with (`$STATE/home`: a stack the release gate restarted without
`--home` once served fixture screenshots from the real HOME) — and keeps a
current stack instead of rebuilding it; `start` skips `vite build` when `web/dist/client/build.json`
already carries the fingerprint (and `build.sh` skips a current relay).
`ensure` also loads the served page's own script: `wezdeck-release.sh`
rebuilds `web/dist` in place under the same fingerprint, and a running
preview kept rendering the old bundle's script name — a 500 on every page
until restarted.
The stack and affected-test runner use Vite's config runner so a linked
worktree can reuse the primary checkout's read-only `node_modules` without
writing `.vite-temp`.

**Run what the change can break, not every suite**:
`scripts/dev/web-affected-tests.sh [--run] [--all] [--base REF] [FILE...]`
plans `go test` (Go sources changed), `vitest related` (the web files' import
graph) and the cdp files whose `// covers:` globs match. Browser tests guard
the hard cases only: every file declares `// tier: core` (lifecycle, scroll
follow, pairing, optimistic writes, flash-free layout, PWA shell, composer —
the full gate, at most 24 files, budget 3–5 min) or `// tier: scenario` (a
change selects it through `covers`). Pre-commit (`cdp-conventions.unit.test.ts`) ratchets files / cases / core size — raising one is a commit with its reason — and a core run over 300 s (`WEZDECK_CDP_BUDGET_S`) fails ([validation-62..66]). A shared file (`SHARED`) or an unmapped source adds
the core tier, not every file (`--all` for that). `--run` hands the cdp files
to `scripts/dev/web-cdp-parallel.sh [-j N] [--all] [FILE...]`: N isolated
stacks (own port, state dir and Durable Object state; one `vite build`),
files dealt longest first by `~/.cache/wezdeck/cdp-durations.json`,
`ERR_NETWORK_CHANGED` files rerun once (skipped, and said so, when product
sources changed during the run), a run dir with `summary.json`. Core
gate on 4 stacks: ~130 s (23 s up) vs ~630 s for all files serially (2026-12-01).

**Did a switch flash? Measure it frame by frame**:
`scripts/dev/web-frame-probe.sh [sessions|tickets]` drives the test stack in
an ego task space (the agent browser, anonymous profile, the space id kept
under `~/.local/state/wezdeck/web-frame-probe/space` for reuse), presses
rows like a person (down, 120 ms, up) and records every animation frame's
DOM state (title, scroll, the open row's background and box-shadow, sticky
prompt, Loading…, view transitions) plus every painted frame (trace
screenshots — `Page.screencastFrameAck` needs a `sessionId` that ego's
`page.cdp` refuses; they come ~500 px wide, so a 3 px bar is below their
resolution while a filled row is not). `sessions` uses the two newest real
Claude transcripts on throwaway tmux panes (the stack's relay reads the real
HOME; `--ids A,B` picks them, `--status running` shows them running — a
running session's switch jittered where idle ones did not), `tickets` two
tickets of the store copy. A stale cached space id falls back to the named
space. It reports `loading`,
`transition`, `sticky`, `row-fill`, `grey-step` (a dark press veil: white →
grey → blue), `snap` (the pressed row's fill or tint layer stepping instead
of easing), `glide` (painted frames not at the bottom after a session
switch: a scroll animation), `landing` (a conversation's first frame not at its bottom / a
ticket's not at its top), `blank` (sessions: a painted frame with the pane flat, no conversation) and `pixels` findings, plus `jank` warnings
(main-thread stalls; compositor-run opacity still moves), keeps
`frames/*.jpg`, `samples.json` and `summary.json`, exits 1 on a finding and
logs one `category=web_probe` row. Run it before saying a visual flash is
fixed: screenshots and single assertions missed a 70 ms solid-blue row, a
frame at the old scroll offset and a Loading… frame (2026-11-24); reverting
the bar fix makes it report `row-fill` and `pixels` on every press.

Session lifecycle gates and real-driver acceptance are in
[`session-lifecycle-testing.md`](./session-lifecycle-testing.md).
The host also checks an attention entry's tmux session against the pane's
actual session before listing it or accepting a write. This prevents old
test entries that reused a live pane number from appearing as real chats.
The same rule applies when it decides which chat took over a cleared pane:
an entry from another tmux session never replaces the session's chat.
Hook tests explicitly bind their attention file to a temporary directory
and unset an inherited `WEZDECK_ATTENTION_STATE_PATH` at the top, so a
direct run from an agent pane cannot write fixtures into the live Windows
runtime state.
When deleting the selected session, the page warms a remaining session in
the same worktree and navigates directly to it. It falls back to another
worktree only after the group is empty, and to the list when none remain.

## Operate

```bash
scripts/dev/install-remote-relay.sh               # tokens (once) + build + user unit wezdeck-relay.service
scripts/dev/install-remote-relay.sh --push-secrets  # after creating / rotating tokens
scripts/dev/install-remote-relay.sh --pair        # pairing link + QR for the remote device
scripts/dev/install-remote-relay.sh --check       # unit state + /relay/health presence
scripts/dev/wezdeck-release.sh                    # publish primary master (coalesced + L0 smoke gate)
scripts/dev/wezdeck-release.sh --land HEAD        # integrate, push, and wait for coalesced batch
scripts/dev/wezdeck-release.sh status             # inspect coordinator phase, deployed SHA, pending queue
scripts/dev/wezdeck-release.sh rollback           # emergency rollback of Cloudflare worker + relay binary
```

`--land COMMIT` resolves the commit in the task worktree and delegates to the
primary `master`. The pipeline splits into three stages:

1. **Fast land (`wezdeck-land.lock`, ~2–5 s)**: merges onto primary `master`,
   checks i18n catalogs when the landed diff touches `web/src/` or
   `web/lingui.config.ts`, pushes `origin/master`, records
   the commit in `~/.local/state/wezdeck/release/state.json`, and releases the
   land lock immediately so concurrent worktrees never stall behind builds or
   tests.
2. **Singleton coalesced deploy (`wezdeck-deploy.lock`)**: after a short
   debounce window (`WEZDECK_RELEASE_COALESCE_S=5`, `--now` to skip), fixes the
   batch to an isolated local clone at its target commit (reaping orphaned temp
   clones), builds changed
   artifacts there, and runs the mandatory **L0 core availability smoke gate**
   (`scripts/dev/release-smoke-gate.sh` + `web/tests/smoke-core.cdp.test.ts` on
   an isolated `:3019` stack checks login, session reads, and receipt of
   submitted messages and confirmation keys by the process inside tmux).
   Relay changes also run the read-only client and partial-send retry tests.
   Session lifecycle changes also run the isolated quick lifecycle checks.
   The gate aborts deployment on failure. The release then deploys
   only changed relay DO protocol, host relay and Web page in that order,
   and verifies the public site with a live canary
   probe (`build.json` up to 20 s, HTML + entry JS up to 6×, `/relay/health`
   up to 5× reading the on-disk token file first — auto-running
   `wrangler rollback --yes` only on real failure), and notifies
   connected browsers non-disruptively via `wezdeck-host diag --notify-update`
   (shows a sticky "New version available · Reload" toast without changing the open page; pass `--force-reload` for
   immediate device-check reloads). `HostRelay` runs in its own standalone
   Cloudflare Worker (`wezdeck-relay-do`, `web/wrangler.relay.jsonc`) bound via
   `script_name`, so routine frontend deploys never recycle the DO or drop live
   WebSocket/WebRTC links (`wezdeck-relay-do` deploys only when `web/src/relay`
   changes). The frontend Worker has no local DO migration after the split;
   its old `HostRelay` namespace remains dormant. A bound class cannot also
   have a delete migration, which the release smoke gate checks.
   Each deploy carries the hashed asset archive at `~/.local/state/wezdeck/release/web-assets/` (old chunks for pages still open; copy errors block deployment),
   pruned before each deploy to files current within `WEZDECK_RELEASE_ASSET_KEEP_DAYS` (default 2; `web assets: pruned N` in the web log) — see `scripts/dev/release-web-assets-lib.sh`.
   Host relay switches between two systemd slots: the DO routes to the new
   host after `hello`, then the old host drains RPCs for up to 5 s before exit.
   The new host starts watchers and its control socket on activation; a DO
   still running old code triggers `active_fallback` after 1.5 s. Existing
   `cid → device` bindings survive, P2P peers survive transient WS blinks,
   the DO buffers RPCs for 3 s, and browsers retry pre-execution offline
   errors within 6 s. If additional commits
   landed on `origin/master` while a batch was shipping, the coordinator loops
   once to ship all of them together in a single coalesced batch; callers with
   default `--wait` (override with `--no-wait`) return once their commit is an
   ancestor of `deployed_sha`.
   A waited `--land` also records a local recycle intent before push; an
   independent watcher and later release invocations reconcile it only when
   `deployed_sha` contains the source commit. `release status` reports skipped
   or failed close-outs. The reusable clone is not a managed workstation and
   does not follow later `master` updates during a batch.
3. **Detached async regression (`scripts/dev/release-async-verify.sh`)**: runs
   `web-affected-tests.sh` outside all locks in a dedicated detached worktree
   through a transient user systemd service, and automatically cancels stale
   runs when a newer batch ships. The launcher waits for a startup marker;
   launch failures and test failures appear in `wezdeck-release.sh status` and
   `verify-*.log` instead of silently retaining an older success result. The
   test subprocess closes the verifier's lock FD before it can spawn tmux or
   browser daemons; a lock timeout is recorded as `FAIL`. The isolated relay
   build uses the existing source-fingerprint stamp and disables Go's redundant
   automatic VCS stamp, which can fail in a detached verification worktree.
`WEZDECK_RELEASE_LOCK_WAIT` sets the wait in seconds (300 by default).
The script fetches `origin/master` before integrating. A merge conflict
returns to the task worktree for resolution. If the remote advances during
the build, the script integrates the new tip and retries once with a fresh
build check.

The script builds once per candidate and verifies that the exact commit is
on `origin/master` before deploying either Web or relay. The two deploy jobs
can run together once the push is confirmed. Each skips an already-current
source fingerprint. `--only push|relay|web` selects jobs (a coalesced batch still ships others' web / relay commits, `batch_need`). Deploy-only
runs can fast-forward a clean primary checkout and require it to match the
remote tip. `--force` redeploys current parts. Logs live under
`~/.local/state/wezdeck/release/`, with a separate directory for the retry.

Affected tests run alongside delivery by default. `--gate` waits for them
before push and deployment. `--no-test` skips that run. `--commit MSGFILE`
formats staged Web sources, refreshes the translation catalogs, and commits
on the primary checkout before starting the release. After a Web deploy,
the script reloads connected consoles and checks their build.
`--no-reload` skips the reload.
The relay job requires the new slot's `event=active` version; on failure it
restarts the old slot if the DO had already replaced it.

Logs: `category=relay` rows (`connected` / `disconnected` / `rtc_state` /
`rtc_answer` / `rpc via=webrtc|websocket ms err` / `rpc_slow threshold_ms …` /
`bridge_rpc` / `bridge_rpc_slow`) in `journalctl --user -u wezdeck-relay` and
`relay.log` beside `wsl-bridge.log`; Worker logs via Cloudflare observability.
Every `res` frame also carries `host_ms` so browser diagnostics snapshots
(`rpcLatency` + `linkEvents` `rpc_slow` >= 1500 ms) separate host execution
from network RTT. Operator latency & Cloudflare log reports:

```bash
scripts/dev/relay-latency-report.sh                 # 24h p50/p95/max by action + transport
scripts/dev/relay-latency-report.sh --slow          # recent rpc_slow / bridge_rpc_slow with phase ms
scripts/dev/relay-latency-report.sh --days 7 --trend
scripts/dev/relay-cf-logs.sh --minutes 60 --summary # HostRelay DO event & close-code counts
scripts/dev/relay-cf-logs.sh --service all --event host_closed
```

Relay rooms: `/relay/host?room=<name>` and a page opened with `?room=<name>`
(sticky per tab) share their own Durable Object, so a throwaway test host
never displaces the real one — never stop `wezdeck-relay` to test.

Acceptance (local: `vite dev` with `.dev.vars` + a relay pointed at it;
production: the deployed site, test relay in `room=test`):

```bash
WEZDECK_REMOTE_URL=https://wezdeck.yuns.love WEZDECK_REMOTE_TOKEN=<client token> \
  corepack pnpm exec vitest run --config vitest.cdp.config.ts tests/remote.cdp.test.ts
```

### Host quick controls

In **Settings → This computer**, approved remote devices can connect or
disconnect One Client (WARP) and see OPPO remote-control status. The local
Windows Runtime exposes the same controls to its allowed loopback origins.
The WARP write takes an explicit target state, serializes changes, and
reads back the client state before reporting success. Check the current state
on the page if changing network routes interrupts the connection.

The OPPO row uses the optional sampler's heartbeat for the active session
and O+ Connect's main log for the latest completed connection attempt.
A missing or stale sampler shows an unknown session state. RPC outcomes and
durations are in the relay log under `host.warp.status`, `host.warp.set`,
and `host.oppo.status`. Writes also log the approving device or local origin.
