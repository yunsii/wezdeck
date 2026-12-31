# Web console jank (掉帧)

How to find out why a web console page stutters — on a phone first of all —
and how not to fool yourself on the way. Born from the 2026-12-31 hunt for
「agy 会话输出长文本明显掉帧」, which took a day because of the traps listed
below. Frame flashes and jumps (a row painted one frame off) are a different
question: [`remote-access.md#testing-locally`](remote-access.md#testing-locally)
(`web-frame-probe.sh`, `repro-session.sh`).

## The ladder

1. **The person's own data.** `native/wezdeck-host/bin/wezdeck-host diag`
   brings every open page's snapshot ([`remote-sessions.md`](remote-sessions.md#diagnostics-on-demand)).
   In its `events`, `longtask` rows next to `nav` / `nav-frames` say where
   the time went:
   - a steady train only while one page is open (2026-12-31: 100–130 ms
     every ~300 ms on the Agy session, none after switching away) is that
     page's main-thread work — not the device and not the network;
   - slow writes or reads are `rpcLatency` / `link` (relay path, WebRTC vs
     WebSocket), a separate question
     ([`remote-input-stickiness.md`](remote-input-stickiness.md)).

   ```bash
   jq -c '.events[] | select(.kind == "longtask" or .kind == "nav" or .kind == "nav-frames") | [.t, .kind, .data]' \
     ~/.local/state/wezdeck/remote-uploads/diagnostics-<ts>-<id>-<client>.json
   ```

2. **Reproduce on this machine.** `scripts/dev/web-jank-probe.sh` starts its
   own stack with a stand-in Claude session, opens the **real session page**
   on a phone viewport with the CPU slowed (`--cpu 6`), lands one long reply
   once the page has settled, and prints per run the main thread split
   (busy = script + style + layout, from CDP `Performance.getMetrics`),
   long tasks, frames, and the long-animation-frame scripts that cost most;
   `--map` names each one's source line (a sourcemap build, cached by
   source fingerprint). `--reply FILE` replays the person's own reply text
   (an Agy reply: the `PLANNER_RESPONSE` `content` in its transcript).
   Headless Chromium by default; `--browser ego` to measure on the Windows
   GPU, with the「wezdeck 卡顿」window in front.

3. **Read the split before any attribution.**
   - **Style** dominating: something rewrites style on a big ancestor every
     frame — an inherited custom property (the 2026-12-31 case), a class or
     attribute that selectors depend on. Restyling a thread costs in
     proportion to everything in it, so it grows with the reply.
   - **Layout**: a read after a write inside a loop (`getBoundingClientRect`,
     `scrollHeight` per item), or many reads per frame across callbacks.
   - **Script**: renders. `notifyManager.js` (TanStack Query notifying
     subscribers) and `scheduler.production.js` (React) mean components
     re-render; find which ones before touching the code.

4. **A/B before claiming a fix.** Same machine and load, at least two runs
   each: the build before the change, the change, and ideally the feature
   switched off (the ceiling). A change that matters moves style or script
   ms, frames and long tasks together. Revert what does not move them —
   three plausible fixes were dropped this way on 2026-12-31.

5. **Guard it.** A check that fails on the old code
   (`scripts/dev/red-green.sh`), e.g. `chat-stream.cdp` reads `--grow-fresh`
   inside the box; then ship and let the person look again.

## Traps (each cost hours on 2026-12-31)

- **Forced layout is not extra work by itself.** Long-animation-frame
  `forcedStyleAndLayoutDuration` lands on whichever callback reads first in a
  frame whose DOM changed; remove that reader and the same layout runs at
  paint. Three callbacks led the attribution (hidden rail's slide follow,
  section strip, chat preload) and fixing them changed nothing measurable.
  Judge by totals.
- **Headless Chromium may paint nothing.** Its GPU process connects to the
  `WAYLAND_DISPLAY` / `DISPLAY` it inherits, even headless; when WSLg stops
  answering, that process never finishes starting and no page ever fires
  `requestAnimationFrame` (2026-12-31: 0 frames on every Chromium version
  here, 60 a second with the two variables unset). Every cdp test that waits
  on frames then times out, the release's L0 smoke included, and a probe
  reads as "fast". `vitest.cdp.config.ts` and `repro-session/head-playwright.mjs`
  drop both variables; the probe still counts a blank page's frames first
  and stops (exit 2). A 3.5× pixel ratio without a GPU also painted nothing:
  the probe uses 1× headless.
- **A hidden page does not stream.** `document.hidden` shows a new reply
  whole (`chat-stream.ts`): an ego window behind others measures a page
  that never streamed. The probe prints `streamed false` and says so.
- **ego prints only when it exits.** Sync with it by a clock (`CFG.epoch`,
  as `repro-session.sh` does), not by waiting for a line it printed.
- **Stack set-up.** A transcript created after the relay started was not
  picked up; a second run on the same session id showed the reply as read
  (the page cache kept it). The probe writes every run's transcript first
  and opens a new session per run.
- **Measure the real page.** 我的 › 交互调试 demos sit in another shell
  (section titles, its own strip) and pointed at costs the session page
  does not have.
- **One run is noise.** The same build gave 5.0 s and 1.6 s of long tasks
  in two runs on a loaded host.

## Case: Agy long replies (2026-12-31)

- **Symptom.** The phone stuttered while an Agy session showed a long
  reply. Agy writes a whole reply at once (often ~5000 characters), and the
  page reveals it at reading pace for a minute or more.
- **Cause.** `chat-grow.tsx` eases the thread box's height and writes
  `--grow-fresh` on that box every frame for the veil at its clip edge. An
  unregistered custom property inherits, so each write restyled every
  element of the thread.
- **Fix** (`256445b6`). `@property --grow-fresh { inherits: false }`, and
  only the veil takes it (`--grow-fresh: inherit` on `::after`). Headless,
  6× CPU, 20 s, the real reply: style 7.7–9.2 s → 2.9–3.1 s, frames
  171–335 → 437–821, long tasks 11–18 s → 4–7 s. Rule kept in
  [`web-motion.md`](web-motion.md#compositor-layer-discipline-chromium-hidpi).
- **Not the cause** (measured, reverted): wrapping only the newest
  characters for the ink-in, stopping the hidden rail's slide follow, and
  skipping the section strip on a page without titles.
- **Left.** After the fix most of the busy time is script: TanStack Query
  notifications and React renders while the reply streams (ego, 6× CPU:
  script 12–15 s of 20 s). The next round starts there: which queries
  notify during a stream, and which components re-render for it.
