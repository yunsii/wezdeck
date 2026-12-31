# Web console motion

The motion spec for the web console (`web/`): which tool animates what, the
shared tokens, the rules, and how to verify. Split out of
[`web-pwa.md`](web-pwa.md) (2026-11-24) when that doc crossed its budget.

## Spec

Same stack as coco-forge (`apps/coco-platform`): Tailwind 4 for CSS state
transitions, `motion` 12 (`motion/react`) for elements entering and leaving.
Tokens live twice and must agree: CSS `styles/motion.css` (`--motion-exit
90ms / short 150 / medium 240 / long 340`, `--ease-enter / exit / standard`,
Material 3 emphasized curves) and JS `lib/motion.tsx` (`DURATION`, `EASE`,
`ENTER`, `EXIT`, presets such as `dropIn`). `MotionProvider` (root) wraps
`LazyMotion strict` with `domAnimation` loaded as its own chunk after first
paint (`lib/motion-features.ts`) — use `m.*`, not `motion.*`, and no
`layout` / `layoutId`: motion runs those per frame in JS, so a list
re-rendering on the main thread stalled them (2026-12-03) — and
`MotionConfig reducedMotion="user"` (opacity only under reduced motion).
A selected block moving between items is `SlideIndicator`
(`lib/slide-indicator.tsx`): one element per group — the nav rail, any
`Segmented` — a CSS transform transition (FLIP) the compositor runs,
started by a mouse or pen **press** (pointerdown; back if released off the
item or cancelled) and by a touch tap's click, as Radix Tabs and native
segmented controls do; the heavy switch it causes runs `afterPaint` (a
frame later), so it is already on the compositor. Measured at 4x CPU: it
starts 3–5 ms after the click and advances every frame through 90–380 ms
list renders (screencast frames).
The open row of a list (会话 / 工单) **switches at once**, on every width:
wide, the row's own tint (`data-selected`, deck.css); on a phone, the
last-opened mark (`SessionSelection`). No block, no slide, no fade. From
2026-12-10 to 12-11 a block slid from row to row (`RowSelectionIndicator`,
above the rows so no row was promoted under it); it lit the target first
(hover, press, then the block arriving), read as unnatural wide as on a
phone, and was dropped — mail and chat clients switch the row at once
too. A phone's switch has no motion at all for a second reason: it happens
as the detail covers the list, and a fade of the mark on the way back would
replay a switch the person never needs and fight Android's back-swipe
screenshot, which already shows the mark. A finger's press on a row list
shows no press tint (`data-press-by=touch`, `notePressSource` on every
`[data-row-list]`): the tint or mark comes on the lift, and a press colour
held until then lit the row first — on a phone it stacked under the mark
into a darker flash (2026-12-11, missed twice: first checked with a mouse
only, then only where the block was drawn). Settings-style menus (主机 /
我的 / 诊断) swap at once as well. 交互调试 › 会话行切换 follows the lists:
the row's tint wide, the mark on a phone.

| Change                                       | How                                                                                                                                                                                         | Timing                                              |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------- |
| state: hover, press, open, a colour          | Paint-only CSS `background-color` / `color` transitions (avoid `opacity` transitions inside split scrollers so Chromium never spawns `ActiveOpacityAnimation` + multi-row `Overlap` layers) | short, standard                                     |
| an element arrives / leaves (a chip, a hint) | `AnimatePresence` + `m.div` with a preset; the leaving element keeps its last content                                                                                                       | enter medium + enter curve; leave exit + exit curve |
| a page / pane                                | View Transitions (`lib/view-transition.ts`) for top-level / mobile route changes; within a wide split, switching conversations swaps directly at `opacity: 1` (no `.pane-enter` dip); on phones, creation-flow hops (`/new` → `/job-*` → real session) also swap in place with no View Transition and one stable pane key across `job-local-*` → `job-*` | 0 ms inside split & creation flow; 120–240 ms on pushed pages |
| a section (会话 / 工单 / 主机 / 我的)         | The page swaps a frame after the click (`afterPaint`); only the nav's selected block slides (`SlideIndicator`: the rail's block; the phone tab bar has no block, only the accent colour) | short, standard |
| the section a 主机 / 我的 subpage is in | `SectionStrip` under the `PageBar`: the old title rolls out and the next rolls in, in the scroll's direction, one curve for both, a strip apart, clipped by the strip (no overlap); showing or leaving the strip is instant, where the heading itself is ([`web-pwa.md`](web-pwa.md) "Sticky context") | short, standard |
| a category (工单 status keys, any `Segmented`) | A tap: the selected block slides (`SlideIndicator`) and the list swaps a frame later, at once — a page slide-in after the tap read as lag (2026-12-03). A sideways drag on a phone pages (`view-swipe.tsx`): the list follows the finger with the view beside it, both opaque; let go past 30 % of the width (or flick) and it slides over, short of it it springs back, past either end it moves a quarter of the finger and springs back. One transform on the track, a CSS transition; the swap commits with `flushSync` in the frame the transform resets | block short; page follows the finger, release medium |
| the open row of a list (会话 / 工单)          | Switches at once, wide and phone: the row's own tint (wide) or the last-opened mark (phone), no slide or fade (2026-12-11; the 12-10 sliding block read as unnatural); keyboard (j / k, Alt+j), clicks and taps alike | instant |
| a session row / list section comes or goes  | Leaving, a veil of the list's surface fades in over it, then its height closes; arriving, its height opens, then the veil lifts (`rowPresence`, `--row-veil` on `li[data-worktree]::before`) — a background colour and a height, no opacity, no transform, so it is allowed in the wide split; a row changing section fades out in the old one while it opens and fades in in the new, the copy leaving is `inert`; `AnimatePresence initial={false}` under a list keyed by tag, so a tag filter or page swap animates nothing; rows keyed by worktree, so a row gaining a second session stays one row | both heights after an exit's beat, medium + standard, in lockstep — a jump's old copy closes in the frames the new one opens, so rows below the old place stay still (they dropped ~67 px and sprang back while the two differed, 2026-12-11); veil exit before (leave), veil short from half-way (enter) |
| a session row jumps within its section (new activity sorts it to the top) | The same leave and arrive as a section change: the fewest rows whose move explains the new order (longest run kept, `session-row-moves.ts`) get a fresh key, so the old copy fades out and closes while the new opens and fades in, the rows between moving with the heights — never a transform over the neighbours (layers in the wide split) nor motion's `layout` (stalled under list renders); the focused row never jumps (a new key drops focus). 交互调试 › 会话行切换: t | as a section change |
| a number or short label changes in place (badge counts, git counts, context %, 转到后台) | Rolls in a clipped slot (`components/ui/roll.tsx`, after motion-craft-lab's RollingNumber / BlurSwap): `RollingNumber` rolls each changed digit, up when the value grew, down when it shrank, marks fixed; `TextSwap` rolls the new label up. It moves `top`, no opacity, no transform, so no animation layer (allowed in the wide split); first paint and reduced motion do not roll. 交互调试's 慢放 0.4× switch stretches every JS (`MotionScale`) and CSS (`[data-motion-slow]` tokens) timing in a demo 2.5× | medium, standard |
| a list row is read (dims)                  | A veil of the list's surface at 45 % fades in over the row (`li[data-handled]::after`, `deck.css`), as opacity 0.55 looked — a `background-color` transition, paint only, so allowed in the wide split; the `opacity-55` class had switched in one frame | medium, standard |
| the global banner shows / clears            | `GlobalBanner` slides its row's height between the notch and its own (the page gives the notch up in the same frame), its text sliding down from under the top edge; closing keeps the last text and leaves in the frame the page takes the notch back; every frame scrolls the page by however far the reader's middle element moved. No opacity; `data-sliding` while it moves | open medium + enter curve; close exit + exit curve |

Rules: states move one way (a list row is hover 9 % → pressed 12 % → open
15 % of the accent, `.list-row`, never white → grey → blue); never ease
between two unrelated `box-shadow`s (a 999 px veil into a 3 px bar painted
the row solid blue); prefer `opacity` / `transform` over `background-color`
for anything that changes while content renders (a background transition
froze ~140 ms and jumped); travel stays small (≤ 8 px). A phone push paints what the list should
show on the way back **before** it navigates (the last-opened mark,
`useMarkOpening`: two frames): Android's back swipe shows a screenshot of
the page as it was left, then the live page, so anything changed in the
same task as the push switches again on the swipe — the in-app back button
never shows it, so test both ways back. Verify with
`scripts/dev/web-frame-probe.sh` ([`remote-access.md`](remote-access.md#testing-locally)):
`grey-step`, `snap`, `row-fill` and the other findings fail the run, `jank`
(main-thread stalls) is reported as a warning. A switch has a case per way
in — keyboard, mouse click (hovered and pressed), touch tap — each read
frame by frame: the row-switch tests once drove keys only and missed the
click's early tint. On the person's phone, `wezdeck-host diag` with a
`watch` step records each frame around a `click`, `back` or `navigate`
(`replace: true` is the detail's own switch) — [`remote-sessions.md`](remote-sessions.md);
it reads the DOM, so a frame only the browser draws (the swipe's
screenshot) shows up as the first live frame already right.

Queued user bubbles keep their opacity during entry, then use the medium
opacity transition when the transcript confirms delivery. A bubble stays
until its transcript line is revealed, even when the host already dropped it
from the outbox (the line can wait behind a reply still unfolding):
dropping it at once left a frame with neither, the thread shrinking by the
bubble and growing back (`holdDeparted`, `session-queued-handoff.cdp.test.ts`). The sticky prompt
allows a 4 px margin around the pin threshold. The pinned summary shares the original bubble’s text inset. The original keeps its layout throughout the handoff. Once the original bubble’s bottom meets the summary, scroll brings the original in under the summary. The summary keeps an opaque fill while its text fades, then the fill fades over the original. The browser keeps the original text wrapping and attachments in place. A jump holds it until the original reaches its target, then highlights the original with an inset ring and restores keyboard focus. The sent history uses an inset ring for the selected row. Inspect transitions in `chat-sticky` and jump outcomes in `chat-jump-prompt`.

Reserve the create button’s final space in session and ticket toolbars from
the first render. Hide and disable it until write access is confirmed so
the search field and neighboring controls keep their positions.
The session detail title row also reserves the avatar and action slots
while session data loads. Quota alerts can add a row when they are needed.
The session list skeleton uses the loaded row height (rows carry their repo line; there are no repository headings).
The repository links sheet opens at its final viewport-bounded height and
shows link-shaped placeholders until the response arrives.

## Compositor layer discipline (Chromium HiDPI)

On fractional-DPR displays (`1.25×` / `2.625×`, Chrome 152 / Android tablet Vulkan + Skia Graphite), Chromium `CompositeAfterPaint` promotes any CSS `opacity` or `transform` animation (`ActiveOpacityAnimation` / `ActiveTransformAnimation`) to a dedicated GPU layer and then overlap-promotes (`Overlap`) adjacent rows, dividers, and scrolling containers into temporary GPU squashing layers. Creating or destroying those layers toggles text between LCD subpixel and grayscale antialiasing and re-snaps fractional coordinates, reading as multi-row or title-bar flicker (2026-11-27).

Enforced rules:

- **Ambient status indicators and chat entrances** (`.led-running`, `.chat-reveal`, the grow box's edge): animate a registered `@property` number mixed into a colour (paint only), never CSS `opacity` / `transform` / `rotate` — in the thread scroller one such layer beside the newest row, or the scroller itself promoted, flickered its text on a HiDPI phone (2026-12-11, `chat-stream.cdp` counts `Active*Animation` layers while calls arrive).
- **A custom property written every frame** (the grow box's `--grow-fresh`, `chat-grow.tsx`): register it with `@property { inherits: false }` and let only the element that reads it take it (`--grow-fresh: inherit` on the veil `::after`). An unregistered one inherits, so each write restyles the whole subtree: on the thread box that was every message, and a long Agy reply spent most of each phone frame in style recalc (2026-12-31; headless 6× CPU: style 7.7–9.2 s → 2.9–3.1 s per 20 s, frames 171–335 → 437–821). `chat-stream.cdp` checks that a message inside the box reads `0px` while the box eases.
- **Split-list row states** (`.list-row` / `::before`): use paint-only `background-color` transitions, never `opacity` transitions on pseudo-elements.
- **Loading skeletons & file reader handoff** (`components/ui/skeleton.tsx`, `components/ui/content-reveal.tsx`, `host-file-body.tsx`, `host-file-sheet.tsx`, `lib/highlight.ts`): keep individual `<Skeleton>` bars static (`.skeleton-bar`, 13% text tint) and wrap each block in ONE `<SkeletonGroup>` (`.skeleton-pulse`: `0.32 → 1 → 0.32`, `1.7s cubic-bezier(0.4, 0, 0.6, 1)`, 0 delay, `contain: layout paint`) inside a solid `opacity: 1` card matching resolved width/padding, with screen-reader-only `aria-label`. Gate modal skeletons with `useDelayedLoading` (`150 ms` delay, `240 ms` min hold), crossfade exiting skeletons (`110 ms`) against incoming content (`140 ms`, or ±8 px directional glide on nested file stack hops) via `<ContentReveal>`, prefetch host files + Shiki tokens on pointer/focus/touch via `HostFileContext.prefetchFile`, keep header action buttons mounted (`disabled` until data arrives) + `[scrollbar-gutter:stable]` for 0 CLS, and run Shiki syntax highlighting off the main thread in `highlight.worker.ts` with `startTransition` + 60-line `.code-chunk` (`content-visibility: auto`) to eliminate 180–280 ms main-thread stalls.
- **Sheet steps** (`sheet.tsx` `step`, `useStepSlide`): a sheet with views inside it (a list, then one item's editor — the tag panel's 编辑标签) passes `step={{ key, depth }}`; the sheet owns the hop, so no caller hand-rolls it: the body slides in 8 px from its direction (deeper from the right, back from the left, `content-slide-forward/back`, 150 ms, fading from 0.5) and the sheet's height glides from the old view's to the new one's (WAAPI on the popup, 240 ms `--ease-enter`; a bottom sheet's top edge never snaps), the body scrolled to its top; none under reduced motion. Traced `sheet` `action=step` (`slide`, `from`, `to`). Frame probe 2026-12-04: height 401→316 and back monotonic, content 8→0 px, new view on the next frame.
- **Headers & sheets** (`host-file-sheet.tsx`, `sheet.tsx`): never mount `animate-spin` (`ActiveTransformAnimation`) inside a persistent title bar; opaque `fullscreen` sheets glide via short pure `translateY` (`200 ms` enter / `130 ms` exit, locked at `opacity: 1`, retaining last stack item across close) sized to `h-full` with an integer `min-h-16` (64 px) header (no hidden `Drawer.Backdrop`, no full-viewport `transition-opacity`, no fractional scroller top). Desktop non-fullscreen dialogs use integer `translate-y-2` + `opacity` (`180 ms` enter / `110 ms` exit) with zero `scale(...)` so HiDPI text never blurs mid-transition. Only the phone's bottom sheet swipes down to close: wide, a sheet is a dialog and its presses never reach the drawer's swipe (`stopSwipeWhenWide`) — a press that drifted a pixel on a non-button control used to start one and lose its click (2026-12-04, the tag page's switch). `Switch` renders a native `<button>` for the same reason in the phone sheet (the swipe lets buttons through).
- **No glass material**: headers, the composer and mobile navigation are flat surface bars since 2026-12-03, toasts a solid card since 2026-12-04 ([`web-ux.md`](web-ux.md#11-notifications--banner-toast-page-status)). Keep the text field on its existing compositing layer.
- **Composer suggestions** float above the input over the thread. When images are picked, the popover clears their thumbnail row so preview and removal remain clickable. Commands, `@` agent skills, ticket target repos (by key or alias, [collab](collab.md#10-observation-surfaces)) and optional Feishu members, ticket mentions and sent history share the popover surface and scroll their active option into view inside the panel. Member English name, default name, department and email stay inline when space allows and wrap only as needed; only the preferred name enters the draft. Member results the page already fetched answer a repeated query at once for 10 minutes (`composer-contacts.ts`, trace `contact-suggest via=page-cache`); the host keeps its own cache on disk. Center a one-line member row in its minimum height so its top and bottom text insets match. A trigger can be completed after earlier text in the same input, and every matching part of a candidate is highlighted. Image placeholders do not trigger suggestions. Arrow keys select, Tab accepts and Esc closes while the input keeps focus.
- **Composer height** grows immediately so the new lines fit on the first
  frame. The measured minimum eases out over 150 ms on shrink and snaps with
  reduced motion. The tools and send buttons center in the single-line field
  and keep that bottom inset as it grows.
- Claude API error cards (`chat-command.tsx`) display the full message inline,
  wrapping long URLs within the thread. Device diagnostics can inspect the
  card with `[data-testid=api-error]`.
- **Composer caret & bottom status bar** (`message-composer.tsx`, `session-statusbar.tsx`, `session-tags.tsx`, `chat-landing.ts`): isolate the `[data-text-field]` composer pill on its own static `transform-gpu` layer so the textarea's 530 ms blinking caret and focus-ring repaints never leak Skia Graphite dirty-rect strobing into `SessionStatusBar` below; lock single-line statusbar `TagLine` rows to `24 px` (`min-h-6 max-h-6` = `63.0` exact physical px at `2.625×` DPR) with `8 px` multiples on the desktop `<form>` (`md:gap-2 md:pt-2 md:pb-4`); guard `tag.inert` writes; skip wide-split `focusin` rAF `scrollTop` spam and `form.scrollIntoView` when no soft keyboard is open.
- **Automated guards**: `split-list-stability.cdp.test.ts` queries CDP `LayerTree.compositingReasons` across `idle ↔ running` switches and fails if any `ActiveOpacityAnimation` or `ActiveTransformAnimation` layer appears; `host-file-viewer.cdp.test.ts` verifies integer `scrollerTop >= 64`, zero lingering animated GPU layers after sheet settle, `< 0.001` CLS, and no longtask stall across open → nested code hop → back → close; `session-statusbar.cdp.test.ts` guards `24 px` integer statusbar geometry and zero focus-induced mutations/shifts at `2.625×` DPR. `<ContentReveal>` + `useDelayedLoading` also back `ticket-diff.tsx`, `mermaid-block.tsx`, and `ticket-run-chat.tsx`.

## Split switches

Measured frame by frame on real
conversations, a switch also had to: skip router scroll restoration on a
detail page (`restoresScroll`: the router carried the old item's offset
onto a location it had no entry for and applied it after render, so the
new conversation showed its middle and the sticky prompt flashed); land
a conversation at its bottom before the first paint (`chat-scroll.ts`,
a layout effect; the rAF landing stays for late layout); hide the sticky
prompt while the thread is pinned (`following`; content landing under a
pinned thread put the bottom > 48 px away for the glide's few frames);
warm a conversation before it opens (`prefetchSession` on row hover /
focus / press and j / k's neighbours: an uncached one drew a Loading…
frame with the page collapsed); and hold the previous ticket, inert,
until the next arrives (`keepPrevious`, no Loading… between tickets),
scrolled to its top. `split-switch.cdp.test.ts` samples every frame
after a switch.

The split list itself must stay pixel-still across switches (2026-11-27):
`Draft` pills (`chat-draft`, `ticket-draft`) use `text-meta leading-none py-0.5`
(16 px inside a 20 px `leading-5` caption line) so hiding/showing a draft on
selection never changes row height (±4 px before), and `SessionSubRow` computes
its `compact` mode from the raw saved draft rather than `visibleDraft` so an
empty idle sub-row with a draft never collapses its second line (±13.5 px
before). List rows and wide-shell chrome use integer multiple-of-8 dimensions (`72 px`
left rail, `32 px` bottom status bar, fixed `h-18` 72 px session rows (two centered lines without tags; three with 18 px tags),
`h-8` 32 px repo headings, `56 px` inset-shadow split head) so neither `.vt-split-list`
nor `.list-row` transitions land on half-pixel boundaries at 1.25x or 2.625x DPR
(e.g. a `68 px` rail sits at `178.5` physical px on a 2.625x tablet and caused
5,752 changed pixels across switches). Wide splits (`session-split.tsx`, `tickets-view.tsx`, `console-me.tsx`,
`console-diagnostics.tsx`) lock the split grid to `h-[100cqh] overflow-hidden`,
isolate `.vt-split-list` and `.vt-split-pane` with `contain: strict`, and on
real conversations give `SessionDetail` a fixed 3-row shell (static
`SessionHeader`, dedicated `session-thread-scroll` `.overflow-y-auto` middle
row, and non-sticky bottom `<form>` with `ComposerBox` + `SessionStatusBar`)
so `session-detail` stays bounded to viewport height and scrolling messages
never tear behind the bottom status bar. Wide-split conversation switches also
omit `.pane-enter` (`opacity: 0.4 → 1` over 120 ms) and swap directly at
`opacity: 1` like tickets (2026-11-27): fading the whole detail pane dipped the
static header/composer chrome on every click and promoted/demoted a full-pane
GPU layer on HiDPI screens, reading as a blink; `SessionHeader` also seeds its
avatar and title from the already-loaded session list row so cold switches
never flash `Loading…`. In the same pass, `SwipeActions` (row swipes, removed
2026-12-03) omitted idle `translateX(0px)` layers until a horizontal drag
started, `motion.css` scopes `view-transition-name` to
`html:active-view-transition`, `TagLine` keeps its observers stable and caps
single-line height to prevent statusbar height bounces (paired with stale-on-timeout
git/worktree caching in `git_status.go` / `session_env.go`). `.list-row`
hover/press states remain paint-only (`background-color` on the row / `::before`)
and the selected surface (`SessionSelection`) swaps at once with the
selection; rows carry no `layout` (position) animation, only the height
enter / leave above. Both were written as a shared
`layoutId` and `m.li layout="position"` but never ran under `domAnimation`;
under `domMax` (briefly, 2026-12-03) the selection glide crossed the rows
between and failed the pixel guard below, so they were made static. Unrelated
rows, the detail pane, and the running dots never receive an animation layer.
The CDP guard in `split-list-stability.cdp.test.ts` rejects opacity layers and
multi-row `Overlap` squashing, while allowing the one short-lived selection or
reorder transform. Its pixel guard samples clipped screenshots of an uninvolved
row across switches, so it checks the whole row at fractional DPR without
depending on Chromium's variable screencast event count.

Live-device list-flicker observability (2026-11-27): `client-trace.ts` records
`layout-shift` (`PerformanceObserver` CLS ≥ 0.001, ignoring recent input, noting
whether a shifted source is inside `.vt-split-list`) and includes `listScroller`
(rect, row count, viewport scroll offset/height) in every diagnostics snapshot;
`split-column.tsx` emits `split-list-scroll` on unprompted `scrollTop` jumps
(≥ 4 px with no user scroll/touch/pointer in the previous 600 ms);
`session-list-trace.ts` emits `session-list-diff` on row order/membership/status
churn or rapid render bursts (≥ 6 renders/s); and `host-diag.ts` supports the
read-only `sample-list` step (`wezdeck-host diag --steps '[{"do":"sample-list","ms":2000}]'`)
to sample every row's `getBoundingClientRect()` and `.vt-split-list` `scrollTop`
across `requestAnimationFrame` frames and report `shiftedFrames`, `maxDx`/`maxDy`/`maxDh`,
`scrollJumps`, `scrollSource` (`page` on phones, `split-list` on wide screens),
`maxScrollDelta`, and `subpixelRows`.
For return-to-list diagnosis and the one-event scroll summary, follow
[`web-observability.md#session-return-flicker`](./web-observability.md#session-return-flicker).

Rendering cost of a switch (2026-11-24, CPU profile of a real conversation,
symbolized against a source-mapped build): one ~76 ms long task — React
render ~30 ms, markdown (streamdown → remark / rehype) ~25 ms, the forced
layout of landing ~15 ms — plus ~120 ms of native style / layout / paint for
the whole page of messages. Now a conversation opens with a bounded tail
and adds earlier ones only when the reader scrolls near the top, up to
16 items or about 1,200 estimated pixels per slice (`useProgressiveFloor`,
`chat-progressive.ts`; the browser's scroll
anchoring keeps the view still as they land above; once complete, 加载更早
renders at once as before). Older manually paged items are `.chat-item` blocks
with `content-visibility: auto` and estimated intrinsic height, so off-screen
history skips style / layout / paint. Result: no long task in three profiled
switches (was 76 ms); web-frame-probe's worst main-thread stall per press
went from 109–124 ms to 0–56 ms. The relative-time formatter
(`formatAgo`) is cached per locale — building one per row was the top app
cost of a ticket switch, where every row re-renders.

Opening a conversation never scrolls with animation: after it lands, the
thread keeps growing for a moment (markdown laid out, the progressive
render adding earlier items), and a pinned thread used to glide after it —
a scroll animation on every switch (1910 → 2694 over ~150 ms). For
`LANDING_MS` after landing (extended while it grows) growth jumps to the
landing target inside the ResizeObserver callback, which runs before paint
(`useLandBeforePaint` / `grewWhileLanding`, `chat-scroll.ts`; `chat-landing.ts`):
normally the bottom, or — when newly completed (`status === 'done'`, with no
waiting prompt card or pending send) and the latest message itself is taller
than the viewport — the start of that
latest message (leaving `StickyPrompt` clearance when unpinned, so the reader
starts from the top instead of only seeing the tail, with `JumpLatest` to skip
to the end; traced as `chat-land`; `chat-landing.cdp`, 交互调试 › 进入会话的长回复落点). Later
opens (`idle`) and running sessions land at the bottom and follow (since 2026-12-19). A question whose bottom lands exactly
at the sticky clearance line counts as out of view, so its prompt remains visible.
Messages brought in by the first
post-mount fetch over a persisted IndexedDB cache also advance the reveal
baseline (`nextBaseline`, `ChatThread` `syncing`) so already-finished replies
render statically instead of replaying through the streaming animation. The
glide is kept for a streaming reply. The initially loaded page of thread items
uses real heights, including items backfilled near the top: estimated
`content-visibility: auto` heights made those items grow and shrink over several
painted frames, changing fractional scroll offsets and re-rasterizing visible
text despite stable DOM positions when switching idle Codex conversations.
Older history loaded manually still skips off-screen layout. The
`web-frame-probe` `glide` finding checks the landing on painted frames.
`chat-backfill` traces each near-top slice; the page itself keeps the
first message on screen in place as the slice mounts above it (browser
scroll anchoring off meanwhile, `chat-backfill-anchor`): during a fling the
browser's anchoring did not, and the history shot up
([`web-observability.md`](./web-observability.md#thread-shoots-up-while-loading-earlier-messages)). Scroll, upward wheel/touch and
`ArrowUp`/`PageUp`/`Home` keep older messages reachable even at scroll offset
zero. A tall cached conversation stays on its initial tail while the reader
is at the bottom: the reverse Codex switch previously mounted 6 then 14
messages, doing 130 ms of off-screen Markdown work and repainting the pane.
`chat-preload` waits for the fetched page's internal backfill before requesting
the next host page on an upward scroll; it reads the current DOM marker because
the detail can mount after the preload observer. Its completion signal checks
again without requiring another gesture.

The turn line (运行中… / 用时) at the thread's end stays mounted: it used to
render only once every new message was revealed, so each poll of a running
turn that brought a reply unmounted it and brought it back with its
entrance — a jitter every second or two, and 运行中 gone mid-turn. While
messages are still being revealed a turn the host calls done reads working
(`revealingTurnState`, `chat-turn.tsx`), so 完成 never shows above text still
unfolding. It and the queued bubbles enter only when they appear in an
open conversation: switching to a running session slid the turn line in on
its own (2026-11-25).

Switching to a running session also jittered: the thread's easing box
(`SmoothGrow`, `chat-grow.tsx`) held its height from mount and caught up a
frame later, so every growth while the conversation landed painted a frame
cut off at the old height — blank, content, blank. Until `LANDING_MS` it now
follows its content (no height) and holds from then on — but only while the
thread follows its bottom: `chat-scroll.ts` marks the scroller
`data-unpinned` when the reader leaves it, and the box lets go. Held while
the reader was up in the history, earlier messages mounting above could not
grow the page, so the browser's scroll anchoring clamped the reader to the
bottom (phone `chat-jump source=external` right after `chat-backfill`,
2026-12-02; reproduced in ego, not in headless Chromium, which did not anchor
that mount — `chat-stream.cdp` checks the release instead). Check it with
`web-frame-probe.sh sessions --ids A,B --status running` (20 changed pane
frames per run → 8, the swap plus the list row's tint). The probe's `blank`
finding flags a painted frame with the pane flat (no conversation): that
jitter, or the fade first tried from opacity 0.

Queued bubbles sit below the easing box, like the turn line: inside it, a
tool call landing above a queued message grew the box from its clip and
carried the bubble down and back (+29 px over 220 ms per call). A queued
message settling in as a real one (`.chat-settle`) snaps the box in the
ResizeObserver callback, before paint, and keeps the reader's distance to
the end: the bubble leaves in that frame, and easing the message in slid it
77 px up over five frames. `session-queued-handoff.cdp` samples after paint
(a task posted from rAF; rAF itself reads before the frame's ResizeObserver
fixes) and holds the queued bubble within 8 px and the settled message
within 8 px of it. Found by replaying the moment with
`repro-session.sh --from … --to …` ([`daily-workflow.md#verification`](./daily-workflow.md#verification)).

Session tags (`components/deck/session-tags.tsx`, `.session-tag` in
`deck.css`) are coloured by meaning, a translucent fill of their tone (so an
accent tag still shows on the open row's accent tint): an agent wears its
own colour and mark (Claude clay + starburst, Codex green + terminal, Grok
ink + bolt; `--agent-*` per theme), 主 the accent and 副 neutral, a status its
tone (running / waiting / done), a branch and a repo neutral with their git
icons. The list rows and the session header share them.

## Optimistic writes

Default: a user-initiated write whose outcome the client can predict renders
the intended state in the same frame — no spinner, no "Saving…", no disabled
control group while the request is in flight. Pending UI belongs to first
reads without cache and to the exceptions below, not to confirming a click.
The console is a remote control over a relay, so every round trip is visible;
optimism is what makes a toggle feel local. This follows the TanStack Query
optimistic-updates guide (cancel → snapshot → update → rollback →
revalidate) and the equivalent SWR `rollbackOnError` model: rollback on
error is the failure UX, not a loading state.

The same rule covers reads: a foreground reconcile (wake / back online)
stays silent while it succeeds — the warm cache plus overlays is already
the visible truth, so `foreground-sync.tsx` shows a notice only when a
sync fails, and keeps tracing every outcome.

Rules:

- **Apply at 0 ms, roll back on failure.** Snapshot the previous cache (or
  the baseline fields for an overlay), apply the intent, and on error
  restore the exact snapshot plus a toast naming what failed; offer retry
  when repeating the action is safe. Never swallow the error silently.
- **Pick the mechanism by surface count.** One query cache (settings,
  prefs, device lists): `onMutate` snapshot + `setQueryData`, `onError`
  rollback, `onSettled` invalidate. Several caches or surfaces at once
  (session list + detail + tab badges): the read-time overlay store in the
  next section.
- **Guard the race.** `cancelQueries` before the optimistic write so an
  in-flight refetch cannot overwrite it; tag operations with `opId` so a
  late settle / rollback cannot clobber a newer intent; keep a settling
  TTL as the last-resort exit.
- **Block the repeated submit, not the surface.** Disabling the same
  control against double-submit is fine; disabling a whole segmented
  group, form, or page while one key is pending is a loading state in
  disguise.
- **Keep the observability contract.** `optimistic` trace rows
  (`apply | settle | rollback | timeout`, `latency_ms`) for overlays,
  `web-write` (`host-accepted` / `failed`) for single-cache writes. A
  rollback the user saw but the trace did not record is a blind spot.

Exceptions (confirmation / pending UI stays):

- Destructive or irreversible steps and server-side confirmation flows
  (`session.delete` check → `needs_confirmation` review, worktree
  discard): the review UI is the product, not a loading state. Once the
  user confirms, the list removal itself is optimistic again.
- Outcomes the client cannot predict (push permission prompts, test push,
  pairing): in-place toast or inline progress for that action only; never
  freeze unrelated controls.

Verification: unit-test the rollback path (a forced error restores the
snapshot), and cover new optimistic interactions in the CDP style of
`optimistic-ui.cdp.test.ts` — a 0 ms assertion on click plus the
settlement-window guards below.

## Optimistic overlay settlement

Web `/new` shows one toast from confirmation through the host write and
session prefetch: it starts as a loading state and updates in place on success
or failure. A follow initiated by that write does not add another toast;
cross-device follows still announce the switch. The client traces the
operation duration under `session-restart` (`action=new`). The thread
itself is optimistic: `/new` / `/clear` apply a `new-chat` overlay at 0 ms
(empty, writable, no prompt card or busy line — `applyNewChatOptimistic`)
that only the detail's `chat_id` moving off the baseline chat settles; a
read-only answer from the old chat meanwhile does not end it, a failed write
rolls it back, and the 15 s TTL is the last exit.

Read-time optimistic overlays (`optimistic-state.ts`, `optimistic-state-project.ts`,
`optimistic-tickets.ts`) project state across separate TanStack Query caches (list
and detail) via `useSyncExternalStore`. To prevent single-frame tearing and
layout-shift flashes when the host confirms an action (2026-11-28):

- **Never reconcile inside `queryFn`**: deleting an external-store overlay before
  TanStack Query commits the fresh payload forces React to render a stale frame
  (`overlay = undefined` + old cached `waiting` data), flashing prompt cards and
  the `24 px` composer-blocked notice back onto screen. Run `reconcile*` only in
  post-commit `useEffect` (reading raw cache data via `client.getQueryData` when
  the hook uses `select`).
- **Coordinate cross-query settlement (`settledOn`)**: when the list query settles
  before the detail query (or vice versa), mark only that surface settled and keep
  the overlay alive for the lagging surface until both caches catch up (or a
  genuinely distinct new prompt arrives via `isDistinctNewPrompt`). Never fire a
  timeout warning toast once any surface has confirmed settlement.
- **Keep prompt fingerprints stable through teardown**: hash bare `waiting_kind`
  without volatile terminal screen tails (`keys:<waiting_kind>`), and treat a
  structured prompt downgrading to bare `keys:` with the same `waiting_kind` as
  teardown rather than a new prompt.
- **Verify the settlement window in CDP**: optimistic CDP tests
  (`optimistic-ui.cdp.test.ts`) must not stop at the 0 ms click assertion — flip
  host state to settled and guard the entire poll handoff with a
  `MutationObserver` + `PerformanceObserver('layout-shift')` asserting zero prompt
  remounts, zero list-tone bounces, and zero statusbar shifts.
