# UX Patrol — Design

**Status:** design, accepted 2026-12-05; not implemented yet.
**Owner split:** this repository owns the engine (collect → detect → judge),
exposed only through `wezdeck ux-patrol`. It holds no product knowledge.
Consumers (a scenario pack and skill kept next to the product they test)
own scenarios, personas, thresholds and reports.

UX Patrol walks a web app like a person — opens pages, scrolls, hovers, opens
menus — and reports what a person would feel: dropped frames, flashes, jumps,
overlapping or clipped layout, slow feedback. Objective signals gate every
finding; models only interpret evidence and explore flows.

## 1. Goals and non-goals

Goals:

- One CLI entry that runs any URL plus a declarative scenario on named
  device profiles (desktop and mobile are distinct device classes, not just
  widths), under CPU throttling calibrated to a device tier and fixed
  network throttling, and writes a
  machine-readable result with evidence (frames, screenshots, trace).
- One scenario serves both device classes: steps state intents, the engine
  maps them to mouse, keyboard or touch input per profile.
- Hard read-only guarantee: a patrol run never creates, changes or deletes
  data on the target, and never sends the target's own telemetry.
- Multi-model review across model families, with quota preflight and
  automatic fallback, reusing the adversarial-review provider layer.
- Persona-driven exploration as a separate, opt-in layer.

Non-goals:

- Replacing human usability testing. Persona runs rehearse; they do not
  validate.
- Visual baseline diffing of production pages. Content changes daily, so
  pixel baselines would be noise; layout rules and frame analysis are used
  instead.
- Field (RUM) metrics. Those stay in the product's own telemetry.
- Judging people or delivery quality (see the observability boundary in
  `AGENTS.md`).

## 2. Evidence behind the shape

- Screenshot-only LLM review is weak: GPT-4o heuristic evaluation covered
  about 21% of expert-found issues and about 24% of its own reports were
  false ([arXiv 2506.16345](https://arxiv.org/abs/2506.16345)); models miss
  cross-screen issues ([arXiv 2507.02306](https://arxiv.org/html/2507.02306v1)).
  Severity ratings were within one level of experts
  ([arXiv 2508.16165](https://arxiv.org/pdf/2508.16165)).
  Hence: models never originate a finding without an objective signal or
  a located element, and they are trusted most for severity.
- A panel of models from different families correlates better with humans
  than one large judge and shows less self-preference
  ([PoLL, arXiv 2404.18796](https://arxiv.org/abs/2404.18796)).
- DOM layout rules report failures a person cannot see; a visual
  confirmation step separates real from spurious ones
  ([VERVE / Viser](https://eprints.whiterose.ac.uk/165542/)).
- rAF-sampled fps only measures the main thread; compositor scrolling can
  stay smooth while rAF reads 0, and partially presented frames exist
  ([web.dev smoothness](https://web.dev/articles/smoothness)). Smoothness
  therefore comes from the trace, not from rAF alone.
- Long Animation Frames attribute slow frames to scripts
  ([Chrome docs](https://developer.chrome.com/docs/web-platform/long-animation-frames));
  `web-vitals/attribution` names the shifted element (CLS) and the
  interaction target (INP) ([web-vitals](https://github.com/GoogleChrome/web-vitals)).
- In-repo precedent: `scripts/dev/web-frame-probe.sh` caught a 70 ms row
  flash, a stale scroll frame and a Loading… frame that screenshots and
  single assertions missed.

## 3. Architecture

```mermaid
flowchart LR
  SC["scenario.yaml<br/>(consumer)"] --> RUN
  subgraph RUN["ux-patrol run (P0)"]
    direction TB
    BR["browser<br/>headless Chromium · headed host Chrome over CDP"]
    CAL["CPU calibration<br/>BenchmarkIndex → rate per tier"]
    GUARD["read-only guard<br/>route · WebSocket · never_click"]
    INT["intents → mouse · touch · keyboard"]
    COL["collectors<br/>trace frames · LoAF · CLS · INP · DOM"]
    DET["detectors<br/>rules, no model"]
    BR --> CAL --> GUARD --> INT --> COL --> DET
  end
  RUN --> EV[("OUT/<br/>summary.json · evidence")]
  EV --> JUDGE["ux-patrol judge (P1)<br/>model panel, ≥2 votes"]
  JUDGE --> F[("findings.json")]
  SC --> EXP["ux-patrol explore (P2)<br/>persona agents"]
  EXP --> RUN
```

One `run`, from launch to exit code:

```mermaid
flowchart TD
  A["load scenario, pick devices"] --> B{"--browser"}
  B -->|headless| B1["launch Chromium in WSL"]
  B -->|windows| B2["start own Chrome on the host<br/>connectOverCDP"]
  B1 --> C{"mobile CPU tiers?"}
  B2 --> C
  C -->|yes| C1["calibrate: host BenchmarkIndex,<br/>bisect rate per tier, verify ±5%"]
  C -->|no| D
  C1 --> D["next device × repeat"]
  D --> E["re-measure host, rescale tier rate"]
  E --> F["fresh context: guard, collector script,<br/>device profile, CPU / network throttling"]
  F --> G{"profile verified in page<br/>and page visible?"}
  G -->|no| X["setup error → exit 2"]
  G -->|yes| H["steps: intent → input,<br/>trace per step, layout scan at snapshots"]
  H --> I["detect candidates per step"]
  I --> D
  D -->|all done| J["majority vote across repeats"]
  J --> K["host drift check, summary.json + evidence<br/>exit 1 with candidates, 0 when clean"]
```

Three layers, each usable alone:

1. **Collect + detect** (`run`): deterministic, no model, cheap. Exit code
   follows web-frame-probe: `0` clean, `1` findings, `2` setup error.
2. **Judge** (`judge`): models read the evidence directory, confirm or
   reject each candidate, rate severity, and may add issues only when they
   point at a frame or element in the evidence.
3. **Explore** (`explore`): persona agents drive the browser toward a goal
   through the same guarded session and record every step as a scenario
   that `run` can replay deterministically.

## 4. CLI surface

```
wezdeck ux-patrol run      --scenario FILE [--url URL] [--device desktop-1440,android-mid]
                           [--repeat 3] [--out DIR] [--browser headless|windows]
                           [--auth off]      # run a signed-in scenario signed out
wezdeck ux-patrol devices  [--json]          # list built-in device profiles
wezdeck ux-patrol calibrate [--browser headless|windows] [--json]  # CPU rate per tier on this host
wezdeck ux-patrol judge    --evidence DIR [--panel auto|LIST] [--min-votes 2]
wezdeck ux-patrol explore  --scenario FILE --persona FILE [--steps 30]
wezdeck ux-patrol quota    [--json]          # agy / claude remaining windows
wezdeck ux-patrol serve    [--run DIR ...] [--port 9440]  # local review page
wezdeck ux-patrol annotate DIR               # marks burned into PNGs
wezdeck ux-patrol selfcheck                  # fixtures with known answers
```

Browser, two modes (`--browser`, or `browser:` in the scenario):

- `headless` (default): Playwright Chromium in WSL in new headless mode
  (the full browser, `channel: 'chromium'`; `--headed` opens a WSLg window
  for comparison), resolved from `web/node_modules`. Good for fixtures,
  CI-like checks and runs nobody watches.
- `windows`: a visible Chrome on the Windows host, started by the patrol
  with its own profile (`%LOCALAPPDATA%\wezdeck\ux-patrol-chrome`) and a
  debugging port in 9333–9432, then driven over CDP (`connectOverCDP`).
  Headless renders without a GPU and on its own frame clock; the host
  Chrome has real compositing, vsync at the display rate (recorded as
  `display_hz`) and the fonts real users get, so frame and layout numbers
  are closer to a person's. The window must stay in front and uncovered:
  Chrome stops producing frames for hidden or occluded windows and
  throttles their timers, so a run whose page reports
  `visibilityState != visible` is voided as a setup error. The patrol
  never touches other Chrome instances; it stops only processes on its own
  profile before and after a run. Port notes: with WSL mirrored networking
  a WSL-side listen keeps the same Windows port busy for a while, so the
  launcher does not probe ports from WSL; it reads Chrome's stderr for a
  failed devtools bind and moves to the next port.

`summary.json` records `render` (`headless`, `headed-wsl`,
`headed-windows`), the browser version and the host load at start and end;
a busy host (load per CPU over 0.5) prints a warning, since frame numbers
then measure the host. Not the ego task space: ego page sessions hide
console output and the page from CDP to stay undetectable, and expose
events by polling, so request interception cannot be enforced there. Ego
only supplies login cookies (see Login state). The same Playwright path carries WebKit (see Devices and
interaction). CPU and network throttling come from the device profile, not
from flags. Routing every request (the read-only guard) disables
Playwright's HTTP cache, so each run measures a cold visit.

### Scenario file (consumer-owned)

```yaml
name: home-feed
url: https://example.com/
devices: [desktop-1440, android-mid]
locales: [en, ja, ar]          # appended by the consumer's URL template
themes: [light, dark]
auth:                          # optional; see Login state
  source: ego                  # ego | command | file
  signed_in: "[data-testid=avatar]"   # visible only when signed in
readonly:
  allow_post: ["/api/trpc/feed.list"]   # read-only queries sent as POST
  block_hosts: ["faro.example.com"]     # target telemetry
  never_click: ["[data-action=submit]", "text=/Generate|Buy|Upload|Delete/i"]
steps:                        # intents; mapped per device (see below)
  - wait: {networkidle: 2000}
  - scroll: {to: bottom, speed: human, times: 3}
  - reveal: ".card:nth-child(3)"          # hover on desktop, tap on mobile
  - open: "[data-testid=lang-switch]"     # must not hit never_click
  - snapshot: after-lang-switch
  - only: mobile
    swipe: {target: ".drawer", direction: down}
  - only: desktop
    key: Escape
budgets:                      # optional; per device class overrides default
  default: {loaf_ms: 150, cls: 0.1, dropped_frames_pct: 10}
  android-low: {loaf_ms: 250}
```

### Login state

A scenario signs in by naming where a session comes from; the engine has
no account source of its own. Every source yields a Playwright
storageState (cookies, optionally localStorage per origin):

| `source` | Keys | Where the state comes from |
|---|---|---|
| `ego` | `urls` (default: the scenario origin) | `Network.getCookies` in the local Ego browser, on a blank page, so the site sees no visit from the person's browser. Ego refuses cookie reads from scripts until the person enables `ego://flags/#allow-ego-node-cdp-cookie-reads`; that flag lets any local script read every site's cookies, so it stays the person's choice |
| `command` | `command`, `timeout_s` (60) | a shell command printing a storageState or a cookie array as JSON on stdout. This is the hook for any other source: a team's test-account service, a password manager, a cookie exporter. Keep secrets out of the command line itself: it is stored in `config.json` |
| `file` | `file` | a storageState file the caller manages |

The state is loaded once per run and kept in the engine process: it is not
written to `config.json`, `summary.json` or logs, and Playwright contexts
are off-the-record, so nothing lands in the browser profile.
`summary.json` records `auth` with the source, cookie count, domains and
cookies expiring within 10 minutes, never values. Screenshots and frames
of a signed-in page can show the account, so evidence stays local.

`signed_in` is a Playwright selector (CSS or `text=`, as in `never_click`)
visible only when signed in. After each load it is given 10 s to appear,
since client-rendered pages draw the account only after their own fetches; when it is missing the run stops with a setup error (`not signed
in`) rather than measure a signed-out page under a signed-in label. A
source that fails or returns nothing also stops the run: there is no
silent fallback to signed out. `--auth off` runs the same scenario signed
out on purpose, into an output directory suffixed `-signed-out`, so the two
can be compared. Signing in is never done by the patrol: a login is a
write.

### Output layout

```
OUT/
  config.json, summary.json        # run input; meta, metrics, candidates, blocked
  evidence/<device>/marks.json     # mark layer: boxes on the shots they were measured on
  evidence/<device>/shot-*.jpg     # viewport at each layout scan, CSS pixels
  evidence/<device>/crop-*.jpg, frames/*.jpg, final.jpg
  evidence/<device>/annotated-*.png  # after `annotate`
  review.json                      # after review in `serve`
  findings.json                    # after judge (P1)
```

Evidence paths are relative to OUT. Marks, the review page and
`annotate`: [ux-patrol-review.md](ux-patrol-review.md).

Finding fields: `id`, `dimension` (smoothness | continuity | layout |
a11y | reliability | flow), `rule`, `severity` (0–4), `device`,
`device_class` (desktop | mobile), `fidelity` (L1 | L2 | L3),
`locale`, `theme`, `step`, `selector`, `bbox`, `evidence` (paths and frame
timestamps), `metric` (value and budget), `votes` (backend → verdict and
reason), `summary`. It extends the field style of
`skills/adversarial-review/lib/findings-schema.json`.

## 5. Devices and interaction

Desktop and mobile differ in more than width: sites render different trees
from the user agent and Client Hints, input has no hover on touch, scrolling
is a compositor gesture with inertia, and phones are several times slower.
Emulating only the viewport produces false findings — for example a server
that picks the mobile tree from `Sec-CH-UA-Mobile` renders desktop markup
into a phone-width window and the client then hydrates a different tree.

### Device profiles

Built in, selected by name; consumers pick profiles from their own traffic
share and may override budgets, not the emulation itself.

| Profile | Class | Viewport / DPR | UA + Client Hints | Input | CPU / network | Engine |
|---|---|---|---|---|---|---|
| `desktop-1440` | desktop | 1440×900 / 1 | desktop Chrome, `mobile:false` | mouse, hover, keyboard | 1× / none | Chromium |
| `laptop-1280` | desktop | 1280×800 / 2 | desktop Chrome, `mobile:false` | mouse, hover, keyboard | 2× / fast 4G | Chromium |
| `wide-1920` | desktop | 1920×1080 / 1 | desktop Chrome, `mobile:false` | mouse, hover, keyboard | 1× / none | Chromium |
| `android-mid` | mobile | 412×915 / 2.625 | Android Chrome, `mobile:true` | touch, no hover | mid tier / 4G | Chromium |
| `android-low` | mobile | 360×800 / 3 | Android Chrome, `mobile:true` | touch, no hover | low tier / slow 4G | Chromium |
| `iphone` | mobile | 393×852 / 3 | iOS Safari | touch, no hover | 4× / 4G | WebKit (L2) |

A profile applies all of these together, or the run fails as a setup
error (exit 2):

- `Emulation.setDeviceMetricsOverride` (viewport, DPR, `mobile`)
- `Emulation.setUserAgentOverride` with `userAgentMetadata` (`mobile`,
  platform, brands) so Client Hints match the UA
- `Emulation.setTouchEmulationEnabled`
- `Emulation.setEmulatedMedia` features `hover`, `pointer`,
  `prefers-color-scheme` (theme)
- `Emulation.setCPUThrottlingRate`, `Network.emulateNetworkConditions`

### CPU calibration

A fixed multiplier is a different phone on every host: on one 12th-gen
desktop the host score moved between about 2700 and 4100 within a day, so
a fixed 4× spanned roughly 700–1000. Mobile profiles therefore name a CPU
tier, and every run calibrates first, following the Chrome DevTools CPU
calibration (Chrome 134+):

| Tier | Target Lighthouse BenchmarkIndex | Reference device |
|---|---|---|
| `mid` | 1000 | Pixel 5 |
| `low` | 264 | Moto G4 Power 2022 |

- Measure the unthrottled host with the Lighthouse BenchmarkIndex (GC-heavy
  string build plus array copy) in the same browser the run uses, then
  bisect `Emulation.setCPUThrottlingRate` (hundredths; fractional rates
  work: 2.5 measured 2.46×, 3.7 measured 3.80×) until the throttled score
  is within 2% of the tier.
- Benchmark windows are 1 s (Lighthouse's default), not DevTools' 250 ms:
  measured spread between samples was 5–10% at 250 ms, 1.4–3.6% at 1 s,
  and worse again at 2 s (GC and scheduler outliers).
- Verify on a fresh median of 3; a result more than 5% off is corrected
  in proportion (score ≈ 1/rate) up to twice, then flagged `unstable` with
  a warning. A host slower than a tier runs that tier unthrottled and says
  so; a failed calibration falls back to the profile's fixed `cpu`.
- Host speed also moves during a run (seen: 2686 at start under other
  load, 4029 at the end), so before every calibrated run the host is
  measured again (about 4 s) and the tier rate rescaled in proportion.
  Measured: with 8 busy threads the fixed rate gave 840 against a target
  of 1000 and the rescaled rate 1024; with 16 busy threads 656 against
  1150. Host swings over 25% between runs warn.
- `summary.json` keeps `cpu_calibration` (host score, per-tier rate,
  verified score and error, per-run host score and rate) and each
  device's `cpu` (source and per-run rates). Reports quote "mid tier (3.4× on this host)", not "4×".
- Calibration takes 15–30 s per patrol plus about 4 s per calibrated
  run; `selfcheck` calibrates once.
- Limits: throttling pauses the main thread only. GPU, raster, memory
  bandwidth and thermal throttling are not modelled, so L3 calibration on a
  real phone is still needed. A heavily loaded host makes the low tier
  unstable (seen at 16 busy threads: mid stayed at +1.4%, low +13%).
- Desktop profiles stay unthrottled except `laptop-1280` (fixed 2×); no
  public tier score exists for a mid laptop yet.

`summary.json` records the applied profile and checks it in the page
(`navigator.userAgentData.mobile`, `matchMedia('(hover: none)')`,
`innerWidth`) before the first step.

### Intents

Scenarios state what a person wants; the engine maps it per class.

| Intent | Desktop | Mobile |
|---|---|---|
| `reveal` (menu, preview) | mouse hover | tap |
| `scroll` | `Input.synthesizeScrollGesture` mouse wheel (browser-generated on vsync) | `Input.dispatchTouchEvent` drag with fling (real touch path) |
| `open` / `close` | click / `Escape` | tap / tap the backdrop or swipe down |
| `focus-input` | click, then type | tap, then shrink the visual viewport to a keyboard height |
| `navigate-back` | history back | history back and edge swipe |
| `resize` | window width steps | portrait ↔ landscape |
| `swipe`, `long-press`, `pinch` | — | touch gestures (`only: mobile`) |
| `key`, `tab-through` | keyboard | — (`only: desktop`) |

Touch scrolling caveat: `synthesizeScrollGesture` with
`gestureSourceType: 'touch'` does not scroll an emulated mobile page, in
headless or in headed Chrome (headed delivers only `touchstart`), so the
drag is dispatched one CDP event at a time (about 25 ms apart). A smooth page then
paints every other vsync while the finger moves, so touch smoothness is
judged by stalls over 50 ms (`touch_jank_frames`), not by dropped-frame
percentage; desktop wheel gestures keep the percentage.

`only: desktop|mobile` limits a step to one class; a step that has no
mapping for a class is skipped and listed, not failed.

### Fidelity levels

| Level | How | Trust | Use |
|---|---|---|---|
| L1 | Chromium with a device profile | layout, input and relative performance; no iOS-specific behavior | every run |
| L2 | Playwright WebKit with the same profile and intents | some WebKit differences; not real iOS Safari (keyboard, media policy differ) | P3 |
| L3 | a real Android phone over `adb forward` to its Chrome CDP endpoint | real frames and traces | periodic calibration: compare L1 `android-mid` with the phone on the same scenario and adjust profile throttling when they drift |

Real iOS devices need Safari Web Inspector on macOS and are out of scope.
Each finding carries its `fidelity`.

## 6. Collectors

| Signal | Source | Notes |
|---|---|---|
| Painted frames, dropped frames | CDP `Tracing` with `devtools.screenshot`, `cc` / `PercentDroppedFrames`, `PipelineReporter` | Chromium-internal events; pin and record the browser version in `summary.json` |
| Long animation frames with script attribution | `PerformanceObserver('long-animation-frame')` injected before load | Chromium only; cross-origin scripts are not attributed |
| CLS with shifted element, INP with target | `web-vitals/attribution` bundled into the page | per step, not just per page |
| Long tasks, console errors, page errors | `PerformanceObserver('longtask')`, CDP `Runtime` / `Log` | hydration errors match by message code |
| Per-rAF DOM state | probe from `web-frame-probe` (`probe.mjs`), made generic over scenario-declared selectors | flashes shorter than a screenshot interval |
| Layout geometry | DOM walk per device: bbox, `scrollWidth/clientWidth`, `elementFromPoint` samples, computed z-index | input for layout rules |
| Accessibility | axe-core with WCAG 2.2 tags (`target-size` enabled) | `incomplete` results go to judge, not straight to findings |
| Network | CDP `Network` | duplicate requests per action, hidden-tab polling, failed resources |
| Memory | `Performance.getMetrics` / heap size at start and after dwell | growth over a dwell step |

Throttling comes from the device profile (Devices and interaction). Each
scenario runs `--repeat` times
and reports the median; a candidate needs to appear in a majority of
repeats.

## 7. Detectors (rules, no model)

Common rules run on every device; budgets come from the scenario per device
profile, not per rule.

| Rule | Dimension | Signal |
|---|---|---|
| `loaf-over-budget` | smoothness | LoAF duration over budget during a step; names the script |
| `scroll-dropped-frames` | smoothness | dropped-frame percentage during a scroll step |
| `slow-feedback` | continuity | no paint change within 100 ms / no state change within 1 s after a click |
| `transient-state` | continuity | an empty, "not found" or loading state visible < 300 ms, then replaced (frame-probe rules) |
| `layout-shift` | continuity | CLS entry with attributed element during or after a step |
| `size-jump` | continuity | skeleton or placeholder bbox differs from settled bbox |
| `blank-frame` | continuity | painted frame with near-empty content after first contentful paint |
| `overflow` | layout | `scrollWidth > clientWidth` on text containers; element outside viewport |
| `occlusion` | layout | open overlay sample points resolve to another element |
| `overlap` | layout | an interactive element's centre resolves to another, bigger interactive element (it cannot be clicked there) while part of it still shows; a fully covered element is out of view, not overlapped |
| `small-target` | layout | desktop target under 24 px without the WCAG 2.5.8 spacing exception (a 24 px circle on its centre meets no other target); the offending neighbour is reported as `too_close_to` |
| `contrast` | a11y | axe `color-contrast` violations |
| `console-error` | reliability | page errors, hydration error codes, error-boundary text |
| `duplicate-request` | reliability | same request issued more than once for one action |
| `hidden-polling` | reliability | requests while `document.hidden` |
| `heap-growth` | reliability | heap growth over a dwell step above budget |

Mobile-only rules (device class `mobile`):

| Rule | Dimension | Signal |
|---|---|---|
| `mobile-tap-target` | layout | hit area under 44×44 CSS px (Apple HIG) / 48 dp (Material); severity 2 under 24 px or next to another target, else 1 |
| `hover-only-content` | flow | content or control reachable only through hover on the desktop run of the same scenario, with no tap path on mobile |
| `horizontal-scroll` | layout | document `scrollWidth > innerWidth` |
| `fixed-cover` | layout | fixed or sticky elements cover more than 25% of the visual viewport |
| `keyboard-cover` | layout | after `focus-input`, the focused field is outside the shrunk visual viewport |
| `safe-area` | layout | interactive element inside the notch or home-indicator inset |
| `small-text` | a11y | body text computed size under 12 px |
| `viewport-unit-jump` | continuity | `100vh` / `dvh` elements jump when the visual viewport height changes |
| `touch-swallow` | flow | a tap inside a gesture area produces no click on the target |
| `video-inline` | flow | video enters fullscreen on play, or shows no first frame / poster |

Desktop-only rules (device class `desktop`):

| Rule | Dimension | Signal |
|---|---|---|
| `focus-visible` | a11y | `tab-through` lands on an element with no visible focus indicator, or focus order jumps backwards |
| `esc-close` | flow | an open dialog or menu stays open after `Escape` |
| `hover-flicker` | continuity | moving the pointer across an edge toggles a state more than once |
| `wide-layout` | layout | on `wide-1920`, text line length over ~100 characters or content stretched edge to edge |
| `resize-reflow` | continuity | layout shift or overflow while stepping the window width |

The report groups findings by device class; one issue seen on several
devices is merged into one finding listing all affected devices.

Target rules (`small-target`, `mobile-tap-target`) only look at targets a
person can hit: the element's centre must be inside the viewport and
`elementFromPoint` there must resolve to it, so closed menus clipped by an
ancestor and cards scrolled under a sticky bar are skipped. A neighbour
counts against the spacing exception only where it is on top (probed 1 px
inside its edge). Size is the hit area, not the box: points out to half the
target size around it are hit-tested, and those landing on the control, its
padded `::before`/`::after`, its `<label>`, or a parent that takes the click
for it alone (inline `onclick`, React or Vue click props) and hugs it within
that margin count. A clickable card or banner around a close button is not
its hit area. `metric.box` keeps the box when the two differ.

Every DOM-only candidate (`overflow`, `overlap`, `occlusion`) gets a
cropped screenshot so the judge can drop invisible ones.

## 8. Read-only guard

The guard is in the engine, not in prompts.

- Playwright `context.route` on every request (CDP `Fetch` underneath).
  `GET`, `HEAD` and `OPTIONS` pass. `POST`, `PUT`, `PATCH` and `DELETE`
  are aborted unless the path is in the scenario's `allow_post`.
  `routeWebSocket` drops frames from the page to the server, and service
  workers are blocked so no request escapes the route.
- `block_hosts` (the target's telemetry and analytics) are failed for every
  method, so patrol traffic does not pollute the product's metrics.
- `never_click` selectors and text patterns are checked before each click
  and hover-click, including clicks chosen by explore agents. A blocked
  action stops that step and is reported.
- File choosers, downloads and `beforeunload` dialogs are denied.
- A signed-in run (Login state) is guarded the same way: requests the page
  sends on its own as that user (heartbeats, read receipts, token
  refreshes by POST) are failed like any other write.
- Every blocked request and action is listed in `summary.json`; a run with
  a blocked mutating request still counts as clean, so the scenario owner
  can decide whether the page needs it.

## 9. Agent layer

How an agent runs a patrol, signs in and reads the result is the `ux-patrol`
platform skill ([skills/ux-patrol/SKILL.md](../skills/ux-patrol/SKILL.md)).
A consumer repository adds a thinner skill with its scenarios, report
location and sharing rules.

Backends come from the shared provider layer
(`skills/adversarial-review/lib/provider.sh`). Add `providers/agy.sh`
(Antigravity CLI): `agy -p --output-format json --json-schema FILE
--mode plan --sandbox --model M --print-timeout T`, family by model id
(Gemini models → `google`, Claude models through agy → `anthropic`).

| Role | Default | Reason |
|---|---|---|
| Visual judge (frames, crops) | agy Gemini | strong multimodal, separate quota pool |
| Second judge | Claude or Codex | different family from the first |
| Explore (drive the browser) | Claude | stable multi-step tool use |
| Report synthesis | Claude | — |

- `ux-patrol quota` reads `agy usage` and the Claude status-line snapshot;
  `select-backends.sh` skips a backend whose 5-hour or weekly window is
  under a floor (default 15%) and falls back within the panel.
- `judge` fans out with `fanout_run_jobs --parallel`; a finding is kept
  only with at least `--min-votes` confirmations from different families.
  Single-family fallback is marked in `findings.json`.
- Judges get evidence, not the live browser. Explore agents get the browser
  only through the guarded session.

## 10. Observability and retention

- One `category=ux_patrol` log row per run (scenario, viewports, duration,
  candidate and finding counts, blocked count, backends, exit code) and one
  per judge call (backend, latency, verdicts), following
  `docs/logging-conventions.md`.
- Default `OUT` under `~/.local/state/wezdeck/ux-patrol/<run-id>/`. Traces
  and videos kept 7 days, the rest 30 days; cleanup runs at the start of
  each run. Consumers copy what they want to keep.

## 11. Rejected alternatives

| Alternative | Why not |
|---|---|
| Model scores screenshots end to end | coverage and false-positive numbers in §2 |
| Capping CPU frequency (power plan, cpufreq) | needs admin, slows the whole host, and the same clock gives different speed across CPU generations |
| Lighthouse only | page-load centric; no scroll smoothness, flashes or layout rules; user-flow timespans are kept as an optional collector later |
| Visual SaaS (Applitools, Percy, Chromatic) | baseline-based, external upload of logged-in pages, cost |
| Playwright MCP step by step for every run | high token cost per task; deterministic replay is cheaper and repeatable |
| Click blacklist as the only write guard | one missed selector writes production data |
| Mobile as a narrow desktop window | UA / Client Hints decide the rendered tree on many sites; hover and wheel input hide touch-only defects |

## 12. Verification

- `selfcheck`: local fixture pages, each planting one defect (transient
  empty state, skeleton size jump, overflow in a long locale, occluded
  menu, 200 ms main-thread block during scroll, duplicate request,
  mutating POST, hover-only menu, 32 px tap target, fixed bar covering
  the viewport, a page that renders a different tree when
  `Sec-CH-UA-Mobile` is `?1`) and one clean page. Every rule must fire on its fixture
  and stay silent on the clean page; the guard must block the planted
  POST; the device check must fail a profile whose UA and Client Hints
  disagree.
- Repeat stability: the same fixture run 5 times gives the same
  candidates.
- CPU calibration: `selfcheck` fails when the mid tier gets no rate;
  `calibrate` repeated on one host lands each tier within 5%, and under
  extra host load the rate drops while the throttled score stays on the
  tier.
- Consumers validate against real regressions (for example replaying a
  product's historical UX fixes before and after the fix).

## 13. Phases

| Phase | Scope |
|---|---|
| P0 (done) | `run` with guard (headless or `--browser windows`), L1 device profiles, intent mapping, `selfcheck`. Rules: `loaf-over-budget`, `slow-interaction`, `scroll-dropped-frames`, `blank-flash`, `layout-shift`, `console-error`, `hydration-error`, `request-failed`, `duplicate-request`, `horizontal-scroll`, `overflow`, `small-target`, `mobile-tap-target`, `overlap`, `fixed-cover`, `no-viewport-meta`; login state from `ego`, `command` or `file` |
| P1 | agy provider, `quota`, `judge` with cross-family votes |
| P1.5 | remaining rules: `transient-state` and `size-jump` (per-rAF DOM probe), `slow-feedback`, `occlusion`, axe (`contrast`, WCAG 2.2), `hidden-polling`, `heap-growth`, the other mobile-only and desktop-only rules, keyboard simulation for `focus-input` |
| P2 | `explore` with personas, recorded steps replayable by `run` |
| P3 | L2 WebKit path; L3 Android calibration over `adb`; optional Lighthouse timespan collector |

## 14. Risks and open questions

- Trace frame events are Chromium internals and may change between
  versions; record the version and keep fixtures as the canary.
- L1 emulation is not a phone: GPU, thermal throttling and real touch
  latency are missing. L3 calibration bounds the gap for Android only;
  iOS-specific issues stay out of reach until a macOS path exists.
- Headless and headed numbers differ (fonts change layout; headless frame
  pacing is noisier). Fixtures pass in both modes; production judgements
  should come from `--browser windows`, with headless as the unattended
  fallback. A headed run needs the desktop: it cannot run while the
  machine is locked or the window is covered.
- A signed-in run reuses the person's real session. A site that rotates
  sessions on a GET (Set-Cookie with a new token that invalidates the old
  one) could sign the source browser out; refreshes by POST are blocked.
  Prefer a dedicated test account where the site allows it.
- Some read-only APIs use POST; the allowlist is per scenario and starts
  empty, so first runs may under-render pages until it is filled.
- Model judges still produce false positives; votes and evidence pointers
  reduce them, human spot checks remain.
