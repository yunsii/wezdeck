# Web console UX spec (2026-12-03)

One interaction language for every page of the console, modelled on IM
clients (Telegram, Discord): a rail, a list, a detail pane; lists that keep
their place; the newest data shown at once from cache. This file owns the
**page-level patterns** — list column header, selection, detail header,
settings rows, counts, loading and caching. Colours, type, radii and the
component set stay in [`web-pwa.md`](web-pwa.md#visual-language-2026-11-22-revised);
timing, easing and what animates stay in [`web-motion.md`](web-motion.md).
When a page needs something this file does not cover, add the pattern here
first, then build it.

## Why (audit, 2026-12-03)

The rules in `web-pwa.md` (flat edges, one component set) were not applied
the same way on every page. Found on the test stack, light and dark, phone
and 1400 px:

| Area | What differed |
|---|---|
| List header | 会话 drew outlined search, tag, terminal and 新会话 buttons (`border-brand-edge`, against Edges / flat); 工单 used a filled search, ghost icons and an `entry` 新工单 of another size |
| Filters | 会话: none since 2026-12-10 (one list in sections); 工单: raised iOS thumb on top, counts inline in the label |
| Selection | four looks: tinted pill (rail, tab bar), bar + tint (工单 rows), bar only (我的, 主机, 交互调试, unselected items greyed there), two segmented thumbs |
| Detail header | 会话: back + avatar + title, 56 px; 工单: LED + title + subtitle + ⓘ; 工单 cards partly outlined (flow, timeline), partly flat (摘要) |
| Cache | only `remote/*` and `runtime/collab` persist (`shouldPersist`, `lib/query-provider.tsx`); host, clients, WSL, browser, quota and habit pages start blank on every cold open |
| Loading | about 9 features use `Skeleton` / `useDelayedLoading`; 29 places print `Loading…` |
| Forms | One Client: status in a read-only `Field`, the switch an outline button under the list, `warp-cli`'s raw reason (`Settings Changed`) printed as is; no `Switch` control |

## Decisions (2026-12-03)

### 1. Columns and background levels

Rail → list → detail, as Telegram Desktop. The wide split swaps its detail
pane without a transition ([`web-motion.md`](web-motion.md#split-switches));
only indicators move (§8).

Every page of 会话, 工单 and their second levels uses the same three tones
(2026-12-03; before this the session header and composer were lavender
glass with a tinted edge and a shadow, the ticket header paper, the phone
list heads glass over white rows):

| Level | Tone | Where |
|---|---|---|
| Reading area | paper `bg-brand-deck` | rail, the detail pane's body (thread, ticket page), empty panes |
| Bars | surface `bg-brand-surface`, one `border-brand-edge` hairline, no tint, highlight or shadow | detail headers (`detailBar`), list column and its sticky head (`StickyBar`, 92 % + blur so a pushed-out section heading shows through), composer and tab bar (`Dock`) |
| Content on paper | surface, flat (Edges) | cards, message bubbles, sheets |

Fields on a bar are filled `bg-brand-soft` (search, composer), never a
second white. No glass anywhere (2026-12-04: the last of it, on toasts,
went with §11; `glass.css` is gone).

Cards on a 主机 / 我的 subpage keep one spacing, 12 px, on a phone: the
page gutter (`--page-x: 0.75rem`), the gap under the title bar, the gap
between cards and the card's own padding (`p-3`) — 2026-12-04, after the
gutter was 16, the gap under the bar 12 and 交互调试's card 8 by 12. A
section heading over a group lies on the paper, the full width of the
scroller, its rows a card below it, and it pins through the bar above its
scroller: `SectionHeading` + `SectionStrip` (hosted by `PageBar`,
`StickyBar` and `Sheet`; [`web-pwa.md`](web-pwa.md) "Sticky context") — a
new page of titled groups uses these two, never a hand-made sticky.

### 2. List column header — title bar + tool bar

Every list column (会话, 工单, 主机, 我的, 诊断, 工单动态) opens with the
same two bars (`components/deck/bar.tsx`; 2026-12-03, after the heads had
ended at 105, 56 and 68 px with different fills):

1. **Title bar** (`ListBar`), 56 px with its hairline on every page and
   width, so on a wide screen its line and the detail header's line (§4)
   run as one: title (wide; `BarTitle`, also on a phone where the page has
   no search), the search field, icon actions, the create action.
2. **Tool bar** (`ToolBar`), only when there is a filter: the `Segmented`
   (§5), a sync notice; the same tone and hairline.

A wide column renders them through `SplitColumn` (`bar` / `head`), a phone
page through `StickyBar` (`bar` / children, 92 % + blur). Search: one
`SearchField` — filled, borderless, `rounded-control`, 36 px, focus shows
the accent halo (Edges). Section headings inside a list (会话's repository,
工单's 执行中 / 静默超过 14 天) share `sectionBar`: 32 px, paper, a bottom
hairline only. Settings-style groups of rows (主机, 我的) share `groupEdge`:
a hairline above and below, none on top of the first group — its top edge
is the title bar's hairline (主机's group had stacked a second line there,
2026-12-03).

Actions: icon buttons are `ghost`, 36 px square, no border. The list's one
create action is `PrimaryAction`: solid accent, 36 px high, `＋ 新会话` /
`＋ 新工单` on a wide screen, the same 36 px square `＋` on a phone. One per
list; everything else is ghost.

### 3. Selection — a light tint, switched at once

Kinds by role, not by page:

| Role | Look |
|---|---|
| List row (the open item of a split) | **a light tint of the accent, whole row, text in its own ink**; it switches at once, no slide ([`web-motion.md`](web-motion.md#spec); a block sliding between rows, 2026-12-10 → 12-11, read as unnatural), as settings-style menus (主机 / 我的 / 诊断) do |
| Navigation (rail) | tinted pill behind icon + label |
| Navigation (phone tab bar) | accent colour on icon + label only, no pill (iOS / Telegram tab bar; the pill behind a small icon read as odd, 2026-12-04) |
| Segmented filter | one sliding thumb (§5) |

The selected row is the accent at `--row-tint-open` (15 %, dark 24 %) over the
list, one step past hover (9 %) and press (12 %); its title, secondary text,
status words, tags and dots keep their own colours, held to 4.5:1 on it by
`theme-contrast.unit.test.ts`. It was Telegram solid (white on
`--row-selected`) until 2026-12-10, when the open row became the tint the
reference used (dev_ya's November recap); the tint stayed when the block
that slid it between rows went (12-11). Hover and
press keep the tinted `.list-row` states. **Hover** answers to any input that
can hover (`any-hover: hover` — Tailwind's `hover:` is redefined in
`styles.css`, `.list-row:hover` likewise): `hover: hover` asks the primary
input only, so a touch tablet with a mouse showed no hover at all
(2026-12-04). Behaviour that depends on the primary input (touch shows
controls that a mouse reveals on hover, Enter in the composer) keeps
`hover: none` / `pointer: coarse`. A phone has no persistent
selection (it pushes a page); the row only flashes its press state, and the
last opened row (会话 and 工单, `lib/last-opened.tsx`) keeps the
`.session-selection` tint after going back; on 会话 a tap moves it to the
tapped row at once, so the page sliding out already shows it
(`useMarkOpening`) — and the push waits two frames until it is on screen,
since Android's back swipe shows a screenshot of the list as it was left
(without the wait it kept the row opened before, then the live list switched;
2026-12-11, trace `session-follow` `mark-before-push`) — and a list mounting on the way back marks it before its
first paint; `session-list-return` records `tintFirst` / `tintEnd` /
`tintSteps` to check it on a device. On a wide split the open row lands
in the list's view when it is opened by address, a key or a reload (会话 and
工单, `session-list-reveal.tsx`). The bar
marker (`.row-selected::before`) and bar-only rows go.

### 4. Detail header — `DetailTitle`

Session, ticket, host item, 我的 item: one header, a 56 px bar (a 55 px row
(`DETAIL_ROW`) plus the hairline, level with the list head; `detailBar`, §1): back (phone) · avatar or
status LED in a 28 px box · title (`text-body` semibold) over a one-line
`text-meta` subtitle (`DetailTitle`; a tap opens the item's info) · ghost
36 px icon actions right (ⓘ last). Set off from the body by the tone step
and one hairline — no frame, no extra rule, no coloured strip.
SessionHeader, TicketHeader, the ticket-unavailable bar and the 主机 / 我的
subpages (`PageBar`, spanning the pane while the body keeps its reading
width) share these pieces (`components/deck/detail-header.tsx`). Body cards are
flat `Surface`s (Edges): the ticket flow and timeline cards lose their
outline. The session header keeps its rule of no status chip (the thread
shows the state).

### 5. Filters and counts — `Segmented` + `CountBadge`

One segmented style everywhere: the raised thumb sliding between options.
**Counts are corner badges, not part of the label**: absolutely placed at
the label's top-right, so a label's width is its text alone and a count
going 9 → 10, or appearing, never shifts a label or the thumb. `CountBadge`
is one component for the tab bar, rail, filters and list rows:
`tabular-nums`, `99+` past 99, hidden at 0 (it takes no room, so hiding
moves nothing). Tone by meaning: counts that ask for action (等你 /
waiting) use the waiting fill with its ink (`--count-*` in deck.css: light
paints white on a deeper fill — amber-700, the primary indigo for running,
green-700, red-700 — since dark ink on the status hues read muddy there;
dark keeps bright fills with dark ink, running a light steel (`#8db4e6`)
in the selection's and buttons' hue rather than the sky-blue LED; session-row unread counts and the
rail's share it, `theme-contrast.unit.test.ts` holds each ≥ 4.5:1); plain totals (已完结,
全部) a neutral small badge or none.

### 6. Settings and forms — `SettingRow`

One row per setting, Telegram settings style: name (and a one-line hint)
left, control right.

- Two states → `Switch` (new in `components/ui`; each tap traces `switch`
  `action=press|cancel|click|change` with `id`, pointer `type`, `trusted`).
  Three or fewer choices →
  inline `Segmented`; more → current value + › opening a `Select` or a step
  sheet.
- A change applies at once, optimistically, under
  [Optimistic writes](web-motion.md#optimistic-writes): the switch moves,
  the row shows a small spinner while the host confirms, rolls back with an
  inline error under the row on failure.
- What the host returns is translated before it is shown. Raw tool output
  (`warp-cli`'s `Settings Changed`, error codes) goes to the row's technical
  details, never as the row's status line. An unknown reason shows nothing
  rather than raw text.
- Read-only facts stay `Field` rows; a control never sits in a separate
  button row under the list it belongs to. One Client becomes one
  `SettingRow` with a `Switch`.
- **智能体, not Agent.** Chinese UI copy calls the coding agents 智能体 — one word for the same thing across the app (2026-12-10: 51 strings said Agent / agent beside 27 saying 智能体). Product names (Claude, Codex, Grok) stay as they are.
- **One text-field size.** Every field you type in — a form (接力's 补充说明,
  a repository avatar's text, a tag name, a workstation's purpose, a snooze
  time) or a search in a sheet — is `Input` / `Textarea`'s `field` look:
  44 px tall, 15 px text, the same height as the buttons and selects beside
  it. The 32 px dense look is gone (2026-12-10: it read as cramped); only
  `bare` remains, for an input inside a box that is itself the field.
- **A text field's whole box is its hit area.** A field drawn as a box
  around a bare input (composer, new-session prompt, the tag editor's
  chips + input) marks the box `data-text-field`; a tap on its padding or
  empty room focuses the input, caret at the end (`lib/field-box.ts`, traced
  `field` `action=box-focus`; the press decides, since a swipeable sheet
  captures the pointer). Controls inside the box (a chip's ×, attach, send)
  keep their own tap. Never make only the text line clickable.
  Its 3 px focus halo must show whole: a sheet's scrolling body keeps
  `pt-1` above its first field (`sheet.tsx`; flush, the body clipped the
  halo's top in every sheet, 2026-12-05).
- **Pick before typing.** A value that repeats across items (tags) offers
  the ones already in use, most used first, filtered by what is typed;
  typing a known one case-insensitively reuses its spelling. What belongs
  to the value itself (a tag's colour, name, existence) is managed in one
  place for all items — the list title bar's tag panel, filter and manage
  in one list (row = filter, the filtering row in §3's open-row tint; a pencil
  inside the row — not ⋯, which promises a menu — opens an edit step in the sheet: name and
  colour as a draft saved by 完成, back discards, delete last and confirmed
  in place) — never per item and never expanded inline in the list. System markers (可升级 / 升级失败) sit in the same panel, filter only.

### 7. Data: cache first, then refresh

Every read shows the last answer at once and refreshes behind it
(stale-while-revalidate), in three tiers:

| Tier | What | Where |
|---|---|---|
| Persisted | lists and details (sessions, tickets), host snapshots (resources, clients, WSL, browser, One Client), settings, agents and quota, habit reports | IndexedDB; the allowlist is `persistedKey` (`lib/query-provider.tsx`) |
| Memory | live log polls (`runtime/diagnostics`), suggestions, disk candidates, the shell's resource alert strip (`['host.resources']`: a copy from disk slid an old alert in on a cold open and out again, 2026-12-04) | TanStack cache only |
| None | one-shot or secret answers (pairing, tokens) | never cached |

While a cached page refreshes, a thin progress line runs along the bottom
of its bar (Telegram's 更新中…; `RefreshLine` in `components/deck/bar.tsx`);
the content does not dim, blank or move. It shows only when the answer on
screen is older than 30 s (`useStaleRefresh`, `lib/use-stale-refresh.ts`):
a cold open from disk, a return after the host was unreachable — a 5 s poll
over fresh data never draws it — and only after 150 ms, so a quick refresh
never flashes it. Wired into the 会话 and 工单 list bars, the session and
ticket headers, and every `PageBar` (主机 / 我的 subpages). A refresh that
fails keeps the cached content; the existing notices say so with the age
of what is shown (工单's `Freshness`, 会话's foreground-sync notice).

### 8. Loading — skeletons with the final geometry

No data and no cache: after 150 ms (`useDelayedLoading`; faster answers show
nothing in between) a skeleton with the final layout's geometry — list rows
at their real height with the avatar circle, header at 56 px, cards at
their usual size. Data replaces it with a 150 ms fade (`ContentReveal`), no
size change. `Loading…` text appears only inside a button or an inline
action, never as a page or section's content.

The skeleton stands in for the data, never for the frame (2026-12-05):

1. **The frame is drawn at once.** Title bar, tool bar, a list's first
   section heading and its batch bar (仓库's 全选) show from the first
   frame in their final shape — without counts, disabled. A tab bar that
   waited for the data left a 16 px strip and pushed the list 38 px down.
2. **One geometry source.** The loaded row exports its box (padding, gaps,
   grid, lead size) and the skeleton imports it — `session-row-geometry.ts`,
   `TicketListSkeleton` beside `TicketRow`, the section bar `sectionBar` /
   `SECTION_HEADING_PAD`. No hand copies: they drifted.
3. **Lines are line boxes.** A placeholder line is one line box of the
   loaded text's style (`ListSkeleton` `lineClasses`, `h-[1lh]`), so bars
   are as tall as words; a row with a different shape (a meter, a stacked
   select) gets its own skeleton in its own file from the same constants.
4. **Most-likely shape.** Rows take the one-line-title case and the view's
   own section bar (待处理's urgency bucket, 工单动态's day); data that wraps
   may grow a row, never move the list's start.

Guards: `skeleton-geometry.cdp` holds the host's replies, then compares the
first section bar and row (工单, 工单动态, 智能体, 仓库; phone and wide) —
top always, height where the row does not wrap; `repo-links.cdp` does the
same for 会话.

### 9. Motion

Tokens and rules are [`web-motion.md`](web-motion.md). What moves:

- indicators slide between their positions — segmented thumb, tab and rail
  pill, list selection (shared layout, `--motion-medium`), the content
  under them does not;
- list items enter and leave with a height + fade (`--motion-medium`),
  rows around them glide (layout), never jump;
- skeleton → content fades (§8); a switch thumb springs; a pressed control
  scales to 0.97 and back (`--motion-short`);
- the wide split's pane swap stays instant; reduced motion keeps only
  fades.

### 10. Section titles and their actions

- **Pinning.** Titled groups pin through `SectionStrip`
  (`components/deck/section-strip.tsx`) under the bar above their scroller
  (`PageBar`, `StickyBar`, `Sheet`, `SplitColumn`); a title registers its
  look and content with `useSectionTitle` (`SectionHeading` does it for
  you), and the strip renders that content, controls included. Never a
  hand-made `position: sticky` title ([`web-pwa.md`](web-pwa.md) "Sticky
  context"). Once scrolled, a title counts as pinned when it reaches the
  edge, so a jump that lands one there shows it. The strip rolls only when a scroll carries
  a title past the edge; a list swapped under it (another view, a filter)
  changes the strip at once.
- **Tap** on a title brings its section to the top (under the bar) — the
  same on the strip.
- **Quick action**: one icon on the title's right (会话's repository: ＋, a
  new session there). Only one; nothing else on a title is a button.
- **Context menus**: the rest of a row's or title's actions are in a menu
  that opens on a **long press** on a phone and a right click on a desk
  (Base UI `ContextMenu`, 500 ms). A menu is never the only home of the
  quick action, and a tap never opens a sheet of links (2026-12-04: tapping
  a repository title opened its links; they are in its menu now).

### 11. Notifications — banner, toast, page status

Three kinds, each with one home and one look (2026-12-04; before this a
toast floated over every page — shown on one, still there on the page you
went back to, then gone — and the session page had its own centred pills):

| Kind | What | Where | Lives |
|---|---|---|---|
| Banner | the host's state (resources, offline) | the shell's top row, every page (`GlobalBanner`) | until the state clears |
| Toast | the result of an action: 已复制, 已清空 · 撤销, an error | under the page's top bar (`[data-top-bar]`: `PageBar`, `StickyBar`, session / ticket header) — never over a title or its back button | ~4 s, **and only on its page** |
| Page status | the page's own state: 无法同步 · 上次同步 10:20, 新对话启动中 | the page's title bar: the session's subtitle, the list's title (Telegram's "Connecting…") | while it holds |

- **Toasts belong to their page** (Telegram's bulletins hang on their
  screen): leaving it — push, back, a tab, a phone's hash page — clears
  them at once, no exit slide, before the transition captures the page
  (`lib/page-toasts.ts`, traced `toast` `action=page-clear`). Two kinds
  stay: `GLOBAL_TOAST` (about the app: 有新版本, 已更新) everywhere, and
  `CARRY_TOAST` (announces the navigation it comes with: 已归档 → the list,
  已切到…) for that one navigation, then it is the new page's.
- **One toast look**: a solid card a step above the page (`--toast-bg`),
  body text, a toned icon, the action as accent text (no pill), one soft
  shadow, no edge, `rounded-card`. `toast()` from `sonner` only; the
  `Toaster` is mounted once (`pwa-boot.tsx`), in the `toast-layer` that
  never moves with a page (forge's pattern).
- **Never a floating pill** for a page's state: say it in the title bar.
- The banner is its own transition layer over the pages, so a sliding
  page's shadow does not pass over it (`motion.css`).

### 12. Status marks — one dot

A status is drawn one way everywhere: a solid dot in the status colour
(`--brand-running` / `-waiting` / `-done` / `-error`; a hollow ring for no
state), the 会话 row's avatar corner dot. The app icon's ● ▲ ✓ ✕ shapes are
retired from the web (2026-12-05). Which status a dot means is said in
words — the row's own status text, or the dot's `label` / `announce`
(`Led`) for a screen reader when nothing beside it says so.

1. **An agent is the subject** (会话, the ticket's 管理会话, a subagent, the
   open-session edge bar): `AgentAvatar` with its corner dot — 48 px list
   row, 40 px card, 24 px nested or compact row, 20–28 px in a bar.
2. **Anything else with a state** (工单, a run, a flow node, a worktree, a
   device, a host check, a diagnostics entry, a background task): `Led` at
   the row's start, an 8–10 px dot in a box the row's lead width.
3. **A state inline** (进度行, a stage chip, 调度器运行中, the connection
   badge): `Led` beside the word, 8 px.

Shape no longer carries the meaning, so colour alone separates states for
the eye: keep the words. A run has no agent in its data yet, so its rows are
rule 2 until it carries one.

### 13. Meters — one track, the status fill

A share of a limit (额度, 用量, 主机资源) is one bar: the unused part is
`--meter-track`, the used part the status colour — running below 75 %,
waiting from 75 %, error from 90 % (a host meter uses its own warning and
critical lines). The track keeps ≥ 1.3:1 on both the page and a card in
both themes (`theme-contrast.unit.test.ts`); `--segment-track` and
`--brand-edge` are a control's fill and a hairline, and read as no track
in dark (2026-12-05).

1. **A bar** (用量, 主机资源): 6–10 px high, solid fill, the numbers in
   words beside it.
2. **A pill with words on it** (the composer's 额度 alert): the track as its
   ground, the fill at 40 % behind the words; the words take `brand-text`,
   since the label grey falls under 4.5:1 on the track.

### 14. Code views and review comments

Diffs (Git 状态, a tool call's Edit) and the file viewer draw lines with one
component, `CodeLines` (`code-lines.tsx`). In a writable session a click picks
a line (Shift / `J` `K` stretch it, `j` `k` move), `c` or 评论 opens the box,
Ctrl+Enter adds. Comments wait per session in localStorage; the tray above the
composer (and at the foot of those sheets) puts them in the draft as one
message (`path:lines`, version, code, comment). Traced `review`. A Git 状态
diff card (its head sticks) switches 改动 / 文件 in place: the file on disk,
added lines tinted, scrolled to the first change (no second sheet; read
with the diff so the first switch draws at once — guarded frame by frame).

## Guards (to add with the migration)

- `web/tests/ux-conventions.unit.test.ts`: feature code passes no `border*`
  class to `Button`; every list column renders `ListBar`; `Loading…`
  occurrences in `features/` ratchet down, never up; selection only through
  the shared selected-row class.
- `layout-stable.cdp`: changing a filter count leaves every label and the
  thumb where they were.
- A scenario cdp case screenshots 会话, 工单, 工单详情 and 主机 in both themes
  for review on change.

## Rollout

| Step | Scope | Status |
|---|---|---|
| P0 | this spec | done 2026-12-03 |
| P1 | components: `ListBar` / `ToolBar`, `SearchField` / `SearchTrigger` / `HeaderIconButton` / `PrimaryAction` (`components/deck/list-header.tsx`), `DetailTitle`, `SettingRow` + `Switch`, `CountBadge`; view tabs count as corner badges; `.list-row[data-selected]` + `--row-selected`; 交互调试 › 界面规范 › 界面规范组件 renders the pages' own pieces fed samples (`ViewTabsBar`, `TagFilterTrigger`, `ChatListItem`, `SessionListSkeleton`) — the demo-only `ListHeader` / `DetailHeader` copies went stale and were removed 2026-12-05 | done 2026-12-03 |
| P2 | pages: 会话 list (filter on top, solid rows), 工单 list, 主机 › 快捷控制 (One Client `Switch`, `warpReason`), ticket detail cards flat, 我的 / 主机 / 诊断 / 智能体 / 交互调试 lists solid. `.row-selected` remains only on the public landing / 架构解析 pages | done 2026-12-03 |
| P2.1 | background levels (§1): session and ticket headers on one `DetailTitle` row; header, list heads, composer and tab bar flat surface (no glass; §11); composer field filled | done 2026-12-03 |
| P3a | cache tiers: `persistedKey` (`lib/query-provider.tsx`) adds host snapshots (`runtime/*` but `diagnostics`), `host.*` status, habit report and schedule, scheduled tasks, push status and terminal client to the persisted tier; `persist-tiers.unit.test.ts` pins the list | done 2026-12-03 |
| P3b | `ListSkeleton` (`components/deck/list-skeleton.tsx`, 150 ms delay, real row height and lead) replaces 15 page / section `Loading…` lines (智能体, 仓库, 搜索, 技能, 自动标题, 命令, 用量, Git, 工作树, 输入统计, 工单列表, 动态, 诊断, run prompt); `loading-text-ratchet.unit.test.ts` lists the 8 left (buttons, labels) | done 2026-12-03 |
| P2.2 | bars: every list column's title bar and tool bar (`bar.tsx`), 56 px title bar lines aligned with the detail headers on wide; 主机 / 我的 subpages get `PageBar`; ticket bucket headings use `sectionBar` | done 2026-12-03 |
| P3c | `RefreshLine` + `useStaleRefresh` on the list bars, detail headers and `PageBar`; 主机 / 我的 phone heads opaque (no section headings slide under them) | done 2026-12-04 |
| P4 | motion pass, checked with `web-frame-probe.sh` | |

Each step lands and releases on its own.
