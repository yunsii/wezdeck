# OPPO Remote + Host Input Stickiness

Operator notes from the **2026-10 → 2026-11-10** investigation on host
`nut`: OPPO 互联 (O+ Connect) Pad remote-control, Cloudflare One Client
(WARP), long Windows uptime, and “CPU looks fine but typing/mouse feel
sticky”.

Related: [`guest-oom.md#guest-vs-host-memory-meters`](./guest-oom.md#guest-vs-host-memory-meters)
(`VmmemWSL` / `wsl-host-mem.sh`),
[`diagnostics.md`](./diagnostics.md) (WezTerm `latency` proxies — not HID
latency), open-questions §21 (RDP lid-close vs Oppo confounder).

## Triage first (do not merge causes)

| Feel | Primary suspect |
|---|---|
| Sticky **only** inside the Pad remote view; console keyboard/mouse fine | Remote path (same-LAN vs cross-net, Wi‑Fi RTT, encode/refresh) |
| Sticky **at the PC console** (Notepad / desktop) as well | Host state (long uptime, `VmmemWSL`, soft faults, long-lived WezTerm) |
| Whole desktop “new login / PIN” mid-work | RDP auto-reconnect — [`diagnostics.md#open-questions`](./diagnostics.md#open-questions) §21 |

Reference close: console + remote felt bad after ~**26 d** Windows uptime
(boot **2026-10-15**); after reboot **2026-11-10**, host free RAM ~16 GiB →
~41 GiB, `VmmemWSL` Private ~42 GiB → ~9 GiB; later the same day **cross-net**
remote felt smooth. Operator conclusion: **long uptime / host memory
stickiness was the larger input-delay factor** for that incident.

## Long uptime / host memory (local input)

Not Windows-only: soft faults / reclaim pressure exist on Linux and macOS
too. This host’s loud shape is **Windows + WSL2 balloon + long GUI**:

- `autoMemoryReclaim=gradual` — guest `free` calm while Task Manager still
  shows a large `VmmemWSL` Private (see guest-oom meters).
- Transition Faults/sec high (often 5k–20k+) with modest average CPU —
  micro-stalls feel like input lag.
- Multi-week `wezterm-gui` (observed ~17 d, Priv ~1 GiB, continuous redraw)
  keeps the compositor busy.

**Mitigation order (least → most invasive):**

1. Restart WezTerm.
2. `wsl --shutdown` (returns host RAM; kills panes/agents).
3. Close fat Windows apps (Chrome / Feishu / O+ Connect windows).
4. Reboot Windows when uptime is many days and (1)–(3) are not enough.

Reboot is effective, not the only lever.

## Same-LAN vs cross-net (OPPO Pad)

Login/signaling is always cloud (`PHSRC://<vendor-relay-host>:4118` /
`:3443` → e.g. `<relay-ip>`). Media tries **P2P hole-punch** afterward.
Read peer topology from:

`%APPDATA%\O+Connect\devicespace\rc-daemon-sdk*.log`

```text
receive P2P request (public <peer-wan>:… local <peer-lan>:…), delay r:…/c:…
```

| Scenario | Peer `local` | Public IPs | Feel (typical) |
|---|---|---|---|
| Company Wi‑Fi baseline **2026-11-10 09:33** (good) | `<office-peer-ip>` | same as PC (`<public-ip>`) | Same `/22` as PC `<office-host-ip>/22` → snappy |
| Home / pad on IoT Wi‑Fi | `<home-lan>` | **different** WAN than PC | Cross-NAT punch; can still be OK if host is healthy |

PC prefix `/22` covers `192.168.0.0`–`192.168.3.255` only — **`<home-lan>`
is cross-net**.

`delay r:/c:` is **hole-punch probe RTT**, not keypress→pixels latency.
For the actual per-session link quality use the
[Link quality probe](#link-quality-probe).

## Cloudflare One Client (WARP) and OPPO

On this host the tray “One Client” **is** `CloudflareWARP` /
`warp-cli` (org `pollodev`). Observed profile: `WarpWithDnsOverHttps` +
Split Tunnel **Include** (includes full `<private-warp-subnet>`, `<private-warp-subnet>`,
`<private-warp-subnet>`, …). DNS on the Ethernet NIC becomes `127.0.2.2` /
`127.0.2.3` while connected.

| Observation | Note |
|---|---|
| OPPO already connected, then enable WARP | Session usually **stays up** |
| WARP already on, then start OPPO | Sometimes fails to establish; **not 100%** — after reboot / same-LAN, connect-with-WARP-on succeeded (2026-11-10) |
| Include `<private-warp-subnet>` vs Oppo Wintun | Community Oppo TUN conflicts often use `<private-overlap-subnet>`; treat as a **hypothesis** for infra split-tunnel audit, not a proven sole cause |
| `DisconnectedReason.settingsChanged` | Device profile refresh (seen around 2026-10-23/24) |

Ops tip when establishment is flaky: **connect OPPO first, then WARP**.
Do not treat WARP-on as “must be laggy” when the host was just rebooted and
topology is healthy.

Infra can verify mis-routed private traffic in Zero Trust **Gateway
Network/DNS logs** by Device ID during a failed OPPO connect window (traffic
that never enters the tunnel will not appear).

## Link quality probe

`desktop_agent.*.log` (one file per remote session, ~1 week kept) logs the
encoder's congestion controller. That is enough to reconstruct **when the
link stalled and how far behind the Pad's picture was**, after the fact:

```bash
scripts/dev/oppo-remote-quality.sh report            # one row per session, last 7d
scripts/dev/oppo-remote-quality.sh timeline          # newest session, per minute
scripts/dev/oppo-remote-quality.sh timeline 20261121-0859 --bucket 10
scripts/dev/oppo-remote-quality.sh watch --keys      # live STALL / OK lines while you work
```

Signal (field meanings inferred from behaviour, not vendor docs):

```text
[EncoderQualityCalc] limit=0(isdrop=1, 0.78), bandwidth=…(recv=1319,1485657), …, diff=34(0,113), 11027, …, drop=11, send=10
                                   ^quality            ^acked  ^in-flight bytes            ^queue delay ms
[CSingleDesktop] Too few frames sent, drop 7, send 7, fps 40
```

| Healthy | Stalled |
|---|---|
| in-flight ≈ 0, queue delay ≈ 35–200 ms | in-flight 0.5–1.7 MB, queue delay 2–11 s, acked bytes collapse to ~KB |
| `Too few frames` with `drop 0` (static screen — not a symptom) | `Too few frames` with `drop > 0`; encoder raises crf / lowers bitrate |

A *stall second* = queue delay ≥1 s, `isdrop=1`, or `Too few frames` with
`drop > 0`; runs within 5 s merge into one episode. `keys@stall` counts key
presses that landed inside an episode (the "typing lags" feel).
Topology (`same-LAN` / `same-WAN` / `cross-net`) joins the session window
against `rc-daemon-sdk*.log` (own `receive public ip` vs peer `receive P2P
request`). Verdict: `BAD` = stall ≥20 % of the session or worst lag ≥5 s;
`rough` = any episode.

Reading it: a stall with large in-flight bytes is the **network path**
(Pad Wi‑Fi / home uplink / ISP route) not draining. Host CPU/memory
stickiness shows up instead as sluggish **console** input with in-flight ≈ 0
(see [Triage first](#triage-first-do-not-merge-causes)).

Baseline (2026-11-14 → 11-21, 26 sessions, all **cross-net**: Pad
`<home-gateway-ip>06` at home behind a changing WAN, PC `<office-host-ip>` at the
office): long smooth sessions exist (10 h / 4 h at 0 % stall), while BAD
ones cluster in short reconnect bursts (11-15 08:4x, 11-17 22:50–23:45,
11-21 08:5x) with 3–11 s worst lag and 40–60 % stall. Which hop is at fault
is tracked by the [Pad badge](#pad-badge) episodes — [`diagnostics.md#open-questions`](./diagnostics.md#open-questions) §25.

## Pad badge

Live view of the same signal on the WezTerm right status, plus a per-stall
history that says **which side** was at fault.

```bash
scripts/dev/install-oppo-remote-watch.sh            # systemd user unit wezterm-oppo-remote.service
scripts/dev/install-oppo-remote-watch.sh --check    # unit state + status.json
scripts/dev/oppo-remote-quality.sh episodes         # recorded stalls + blame
```

| Badge | Meaning |
|---|---|
| (absent) | no active O+ Connect session |
| `Pad·ok` (muted) | connected, <10 % of the last 5 min stalled |
| `Pad·23%` (amber) | not stalled now, but 23 % of the last 5 min was |
| `Pad·4.4s` / `Pad·76%` (red) | stalled now — picture ~4.4 s behind, or (no delay reading) 76 % of the last 5 min stalled |
| `Pad·?` | session active but the producer went stale (>20 s) |

Producer: `oppo-remote-quality.sh daemon` tails the newest
`desktop_agent.*.log` (session = no `SLUninitialize` yet and written within
2 min), writes `state/oppo-remote/status.json` every 2 s while active / 30 s
idle, and reads the Pad model from `*_main.log` (`deviceName`). While a stall
is open it pings the office gateway and the OPPO relay (`Server [ip:4118]`
from the sdk log) every tick, plus a 30 s baseline while healthy, and on close
appends one row to `state/oppo-remote/episodes.ndjson`:

- `blame=office` — relay ping loss ≥20 % or max > 3× / +40 ms over baseline
  during the stall: own uplink/LAN is part of it.
- `blame=beyond-office` — office path flat while the stream backed up: the
  Pad side (home Wi‑Fi / home router / ISP) is the bottleneck.

The Pad-side Wi‑Fi (RSSI, band) and the home router are **not visible from
the PC** — O+ Connect logs nothing about them and the home LAN is not
reachable from the office. Check them on the Pad (router admin page, e.g.
`<home-gateway-ip>` on a Xiaomi-style LAN) and compare `episodes` before/after a
change (router reboot, 5 GHz, moving closer).

Media path note: O+ Connect is built on the Oray SDK (`MPStream`). A session
starts on relay TCP (`switch mode to fw(tcp4)`) and moves to direct UDP once
hole-punching succeeds (`P2P_CONNECTED_0`, ~40 s on 2026-11-21); stalls seen
that day happened on the direct P2P path, not during relay↔P2P flapping.

## What to capture for a “good” baseline

When remote feels good, record at least:

1. Subjective note + whether **console** input is also fine;
   `scripts/dev/oppo-remote-quality.sh report --days 1`.
2. PC IPv4 / prefix; latest sdk `receive P2P request` peer `local` + public.
3. `warp-cli status`.
4. `scripts/dev/wsl-host-mem.sh` (`VmmemWSL` Private / host free).
5. Windows uptime (`LastBootUpTime`).
6. Optional: ping peer LAN IP and `<relay-ip>`.

Company good baseline sketch: peer `<office-peer-ip>`, same public IP as PC,
WARP Connected, gateway ping &lt;1 ms, relay ICMP ~8 ms, P2P `r≈10` /
`c≈18–20`.

## Log / process map

| Path / process | Use |
|---|---|
| `%APPDATA%\O+Connect\devicespace\rc-daemon-sdk*.log` | Login, P2P request / `P2PHolePunch`, `delay r/c` |
| `%APPDATA%\O+Connect\devicespace\*rc-daemon-service*.log` | `Server Address` / connect address (cloud entry; series recreated **2026-10-15 01:33**) |
| `%APPDATA%\O+Connect\devicespace\desktop_agent.*.log` | Per-session congestion controller (in-flight bytes, queue delay, drops) + key events — parsed by `oppo-remote-quality.sh` |
| `oplus_remote_service` TCP | Often `<relay-ip>:3443` (control); peer media may be UDP P2P |
| `warp-cli status` / `warp-cli settings` | One Client state + Include list |

Pre-**2026-10-15** hole-punch history lives in older
`rc-daemon-sdk.20261009-*.log` (P2P already present then). The
`rc-daemon-service` volume starts at that service restart — do not read
“no older service log” as “no older remote use”.
