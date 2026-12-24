# Web console as a PWA (mobile + desktop)

Status: **live 2026-11-22**: ink theme, WD icon, four mobile tabs (会话 / 工单 / 主机 / 我的; 现在 retired 2026-11-23), sessions with web console writes ([`remote-access.md`](./remote-access.md)). Command palette and Web Push are next. Remote transport
(WebRTC / WebSocket relay) is [`remote-access.md`](./remote-access.md); this
doc is the app shell, layout and interaction on top of it.

## Prior art

Surveyed fe1 (`~/work/fe1/cloud/apps/team`) and forge
(`~/github/forge/apps/web`), both personal-scale PWAs on Cloudflare:

| Topic | forge | fe1 | wezdeck |
| --- | --- | --- | --- |
| Service worker | hand-written, shell-only, build-id update toast | same; explicitly no API caching | **adopt** both |
| Offline data | TanStack Query persisted to IndexedDB (7 d) | none | **adopt forge**: show last tickets "as of HH:MM" |
| Safe area / touch | `viewport-fit=cover`, `env(safe-area-*)`, 44 px targets, hover only on `(hover: hover)` | missing; ~32 px buttons | adopt forge |
| Mobile navigation | bottom tab bar, pushed second-level pages, sheets | header dropdown | adopt forge |
| Desktop | none (mobile only) | split list/detail | adopt fe1 split **plus** keyboard (repo stance) |
| Install entry | settings page; iOS / WeChat text guidance | ⚙ menu, same guidance | adopt |
| Notifications | none | Feishu bot | **new: Web Push** |

## Decisions (2026-11-22)

1. **Manifest scope is the whole site** (`id`/`scope` `/`), `start_url`
   `/console`; installed app opens the console, the landing page stays
   reachable in-app (rail's WezDeck mark links it). Landing and `/architecture`
   share sticky `PublicHeader` (`public-header.tsx`: logo, nav links, click-only
   language/theme menus, console CTA; in-console language/theme live in 我的 › 外观).
   Landing uses `[data-deck]` ink and flat Telegram language: an interactive
   IM session preview (`AgentAvatar` + `.chat-list`) and flat feature slices. Light mode uses iris accents for outgoing messages, session selection and submit buttons. Dark mode uses smoke-violet user bubbles. Bars (detail headers, list heads, composer, tab bar) are the flat surface tone with one hairline; glass is left to notifications ([`web-ux.md`](web-ux.md#1-columns-and-background-levels)).
   `/architecture` (linked from landing and 我的; shows `‹` back from in-app)
   adds a wide sticky left TOC (compact horizontal chapter rail when narrow),
   flat surface sections, and a searchable `Capabilities` filter; prose covers
   concepts and flows (设备授权 `flows-access.ts`), files / endpoints folded.
   Diagrams are React Flow (`@xyflow/react`, lazy, desktop only) above their
   step list (keyboard path + mobile view). Data in `web/src/features/architecture/`;
   `tests/architecture.unit.test.ts` checks all Runtime / bridge / relay entry points.
2. **One route tree, layouts by width**: `<768px` mobile, `768–1279px` tablet
   (split, collapsible list), `≥1280px` desktop. Fixes today's gap at
   900–1023 px (neither `max-[899px]` nor `lg:` applies).
3. **Capability-aware navigation**: loopback Runtime → every section; remote
   link only → collab sections only (no "Runtime offline" pages).
4. **Mobile IA — four bottom tabs** (主机 added 2026-11-30; 现在 retired — its
   bands reshuffled on every agent turn and it duplicated both lists).
   会话 is the home: one unified Telegram-style full-bleed flat IM list across mobile and desktop (no outer rounded cards or separators between sessions and groups; compact mobile top bar merging search, connection badge and +; one quiet `bg-brand-deck` heading, the folded 已处理). Single-session worktrees render a fixed 72 px row with a 48 px avatar and session title only (no inline worktree description); multi-session worktrees render a compact foldable header plus left-rail-guided 40 px avatars in 72 px sub-rows when expanded, and collapse into a full group row keeping avatar, focus preview and timestamp. Waiting, done, and top 4 newest running sessions auto-sync incrementally in the background (`session-autosync.ts`, concurrency 2, waiting > done > running, running warm-refreshed every 15 s while visible, watermarked by `(status, waiting_kind, ts)`, traced as `session-autosync`) so tapping in opens straight from cache. Agent brand avatar, Kimi/gateway as a corner badge (from the profile name — `claude_kimi`, `claude_sub2api` — or, for codex, whose gateway is set in its config.toml, from the card's `backend`; the host is named in the avatar's label), its top-left dot the session state; line 2 is the message alone (the dot says running / waiting / done / failed — a state word only fills an empty line, or says 重启中); no unread badge; no status Segmented; then the
   one list, no repository sections (since 2026-12-10; the repo is on each row's bottom line): rows are worktrees, or session groups (checkouts sharing a branch description) joined into one row; panes keep tmux order inside a row. The list is one list newest first, then **已处理** folded below it, each by a time set once per event, so an open list does not reshuffle (`session-view-groups.ts` `listGroups`; below). Drag order (`chat_order`, 调整顺序, `Alt+Shift+↑/↓`) is gone with the repository sections; the host still keeps `chat_order.go` but the web no longer reads or writes it. Visits and streaming output never move a row;
   待跟进 to-dos at the bottom. Opening a session does not move its group; background activity and status refreshes update existing rows in place. A disabled-profile debug pane with a live pin stays grouped even when its failed first turn wrote no attention entry. Avatar icon plates are 10–12 px; the pure-color status dot matches them (it was 1 px smaller until 2026-12-02 and read too faint). All use a 1 px inset surface-color border, with no outer white ring. 交互调试 › 智能体头像角标按 48 / 40 / 24 px 并列渲染正式组件。 Since 2026-12-10 a chat row and a folded group lead with the repository (`repo-avatar.tsx`, `RowLeadContext` default `repo`): the repo's icon full-bleed — the host finds it (`repo_look.go`: a manifest's maskable icon first, made to be cut to a circle, then apple-touch / Next app icons, then favicon.svg / logo files, under the root and web/, app/, apps/*, packages/*, then any tracked app dir up to four levels down via `git ls-files` — fe1's cloud/apps/team/ — skipping tests, fixtures, examples, docs, vendor), or `wezterm-x/local/repos.json` sets icon / label / colour (template in `local.example/`) — else its name in two lines Feishu-style (two CJK characters a line; Latin a word a line — coco-forge → coco / forge — up to seven letters, the type shrunk to fit, one long word halved; nothing cut at four letters any more, no ellipsis), filled or outlined by a colour fixed by the name. The agent's brand sits bottom-right (Agy on a white plate) and, off the family's own service, its backend badge top-right; the unavailable mark takes the top-right when both apply. The row's place line drops the repo name (the avatar carries it, and its label); an open group's header keeps it, since its member rows keep the agent avatar. The `sessions` reply carries only an icon hash (`repo_looks`); the bytes come once per hash from `repo.icon` and stay in the persisted query cache (`repo-looks.ts`). The session header and the info sheet lead the same way (`SessionAvatar` in `session-row-lead.tsx`), without the status dot; the agent avatar until the list's card lands. Every repository picture goes through `session-row-lead.tsx`: `RepoLeadAvatar` (the repo with the agent that would run there: 新会话's header, the creating row, the creation page, 我的 › 仓库's rows) and `RepoIcon` (the repo alone, under 28 px one short line: the repository pickers); agent pickers keep agent icons. Looks come from the `sessions` reply and, for repos with no session on screen, the `repos` reply's `look`. 我的 › 仓库: the row's avatar (a button, Enter opens it) edits the look — choose the icon — the repo's own, an uploaded image (PNG / JPEG / SVG / WebP, kept in `~/.config/wezdeck/repo-icons/`), or text only (`"icon": "none"`: the name even where the repo ships an icon) — two-line text (≤ 8), colour — via `repo.look.set`, which writes `repos.json`. 交互调试 › 仓库头像 shows the old agent lead beside it.
   `session-stable.ts` keeps a row shown under the current filter until the
   filter changes; re-tapping 会话 re-reads membership. 运行中 holds every session the host calls
   running — background tasks included (a dev server is not finished) — and
   keeps one 3 min after its turn ends (`inRunning`, the card's newest-turn
   `ts`), so a finished one no
   longer vanishes the moment it stops. Wide, j / k walk the rows the list
   shows (its filter, its fixed order) and read the current item from the
   URL at the keypress — the page re-renders only after the switch's view
   transition, and a quick j used the previous item and went nowhere. The
   open row is an accent tint + bar (`.row-selected`); the bar is a
   `::before`, not a box-shadow — `.key-press` eases box-shadow, and a click
   eased from the press veil (999 px spread) into the bar through frames of
   a huge accent spread: the whole row flashed solid blue (~70 ms, found
   with a CDP screencast). Pressing the open row adds no veil. In a
   session, wezdeck's session keys carry over (`session-switcher.tsx`):
   **Session list** (`session-views.ts`, one list since 2026-12-10; the 收件箱 / 进行中 / 全部 tabs, their counts and the sideways swipe are gone; the 待处理 / 进行中 headings went the same day — replying to a 待处理 row moved it down into 进行中): the list, no heading, holds 需要你 (waiting on a permission / question or a failed turn), 已完成 (finished turns), running sessions and 待跟进 (starred sessions and idle ones with a follow-up note or a tag switched to 显示在收件箱 in the tag panel — not walked by `Alt+j`), all by time alone, newest first: the newer of `inbox.event_at` (when it last wanted you) and `order_at` (when its turn started — not the last output tick), so a row you reply to stays on top; the avatar's dot says which state. Under it **已处理** (everything else — handled, snoozed, never wanting you — by `inbox.handled_at`, when you put it away; folded by default, the fold remembered per browser, `handled-toggle`, traced `session-list-section` `section`, `open`; a folded section still shows the open session's row). A row (single session or group) is in the list when any of its sessions is, by the newest of their times. **拖动排序** (`session-placement.ts`, since 2026-12-24): a row without a running turn can be put elsewhere in its own part of the list — mouse drag, a touch hold that then moves (the hold opens the row menu; moving closes it and drags), or `Alt+↑` / `Alt+↓` on the focused row; a line shows the drop place and the list scrolls at its edges. The place is a sort time between its new neighbours, saved on every session of the row (`session.inbox` `place`, `inbox.sort_at` / `sort_base`), so every device shows it; it holds only while the row's own time is still `sort_base`, so a new event, a turn you start, 处理完 or 稍后 put the row back in time order with no write (the host also clears it on a new event). A placed row shows ↕ beside its time (`row-placed`, `li[data-placed]`); 恢复自动排序 in its menu clears it (`unplace`). No drag into or out of 已处理 — that is 处理完. Traced `session-list-place` (`op` = `place` \| `unplace` \| `noop` \| `cancel`, `input`, `from`, `to`, `error`) and `session-list-place-drag` when a drag starts. The membership works like mail (since 2026-12-09): the host records it per session (`session_inbox.go`, the card's `inbox`), so every device and a reload see the same list. A waiting, done or failed turn puts a session in the list; it stays — read or not — until you mark it **处理完**. Opening a session for 1.5 s in the foreground marks it read (`useInboxRead` in `session-inbox.ts`; the row turns dimmed, `li[data-handled]`, and is no longer a stop for `Alt+j` / `Alt+k`); it no longer clears the agent's state at the terminal. The row menu has 处理完, **稍后** (三小时后 / 一天后 / 三天后 / 一周后 / 自定义; the row moves to 已处理 and comes back unread at that time marked 到期, or earlier when a new turn ends) and **标星** (stays under 待跟进 until unstarred or handled; a star leads the row's bottom line); 会话信息 has 处理完 and 标星 buttons. A snoozed row shows `稍后 · <time>` on its bottom line. Rows carry no unread number badge (bold titles and dimming say it). 处理完 also recycles a finished checkout: when the session's Web-generated `session-*` worktree is clean and already on the main branch, the host closes the agent and removes the worktree 10 s later (a toast offers 保留 to cancel; the timer is the host's, so closing the page does not lose it); the branch and transcript stay, so 会话搜索 finds it and can restore it. Uncommitted or undelivered work, workstations and shared worktrees are left alone (the toast says why for the first two). There is no batch 处理完. Writes are optimistic on the list cache (`writeInbox`) and traced `session-inbox` (`op`, `n`, `error`). A row handled or snoozed moves to 已处理 at once (its old copy closes while the new one opens). Every row state renders in 交互调试 › 会话行状态 (`console-interactions-session-rows.tsx`); check a row change there first. `Alt+j` walks 需要你 rows then 已完成 (each in list order), `Alt+k` its 已完成 alone, `Alt+l` / `Alt+Shift+l` 进行中 — the next stop after the open session, wrapping, across all sessions regardless of the tag filter. Traced `session-follow` `action=queue-jump` (`kind`, `from`, `to`); wide `j` / `k` walk the rows as painted. The phone list also keeps the session last opened marked with the desk's selected bar (`session-recent.ts`, `data-recent`; the desk's split reopens it instead), and a list painted without it on screen (a cold launch) scrolls it to the middle once. Traced `action=recent-mark` (`id`, `in_view`, `why`). When the list is on screen beside the open session (wide split), a selection change scrolls that row smoothly into the list's view, and the selected row appearing is placed there before its first paint (`session-list-reveal.tsx`; instant under reduced motion, never on a mere poll); browsing it off screen shows a 28 px edge bar on the side it went (`SplitColumn` `overlay` slot, hidden while a reveal scrolls) showing the session's title exactly as its row does, whose click scrolls back. Both trace `session-follow` `action=list-reveal` (`id`, `via` = `select` \| `appear` \| `edge-bar`, `delta`). The list's search entry and `/` / `Alt+/` open global session search: a full-screen phone sheet or wide desktop dialog with indexed results across existing worktrees, historical task previews and an explicit resume action ([`session-search.md`](./session-search.md)). Tapping the conversation title opens 会话信息 directly (Telegram style; the separate switcher sheet was retired).
   Switching replaces the history entry, so back returns to
   the list. Returning from a session detail has no View Transition snapshot: even a fresh list scroller can inherit the detail's offset through a snapshot. The shell restores the saved list position, or starts at the top after a detail reload, and
   suppresses scroll anchoring during return; touch ends the correction. On phone entry, the outgoing list snapshot keeps its captured size at the top-left: hiding the bottom tab bar makes the detail page taller, and stretching the snapshot made rows dip before the push.
   Icon-prefixed row menu (right-click / long-press / `Shift+F10`): 复制引用 / 新一轮 / 处理完 / 稍后 / 标星;
   the same menu and 会话信息 manage host-synced user tags (up to eight per session; first two visible below the preview). Every session row stays 72 px high with an 18 px tag line; its two text lines center vertically without tags and shift within the row when tags appear, so neighboring rows do not move. 会话信息 also stores a follow-up note, and the list top bar filters by tag. Tags do not affect pin order.
   rows have no swipe actions, and the 会话 list has no sideways swipe since its view tabs went (2026-12-10; 工单 keeps its own, `view-swipe.tsx`). The + beside the
   filter (`c` / `Alt+N`) enters `/console/sessions/new` (centered `max-w-2xl` workbench: side-by-side repo & agent above a unified prompt box; searchable picker sheet on phones, trigger-width selects when wide);
   sending starts the async job and replaces the URL with `/console/sessions/job-<id>`
   at once. The job page is the session page's frame (`session-new-job.tsx`): the first message at the top as a normal bubble, one status line under it, optional trust confirmation,
   and retry/edit recovery; it then replaces into the real session id, where the message keeps its place (an empty transcript shows it until written, `session-handoff-prompt.ts`; threads start at the top) (while
   `creating_jobs` keeps in-flight creations reachable from the list). Switching away during creation keeps the chosen session; the job stays reachable in the list. The
   agent avatar and name follow the selected profile; new-session Enter follows
   我的 › 外观 (Ctrl/⌘+Enter always sends), and agent defaults live in 我的 › 智能体 / 仓库 ([details](./workspaces.md#managing-defaults)). Repository / session-info requests open this flow once: remounting the session list does not replay an already handled request and reopen 新会话.
   Managed worktrees are pre-trusted (`session.new.trust` fallback), and 我的 › Agents lists every managed model. 工单 has the same + (`n`): 新工单 — from / to
   repository, title, observations, assumptions, and optional immediate run.
   The agent's own name (`agent_name`, usually Claude's derived peer address
   such as `wezterm-config-93`) is only a 会话信息 metadata row, not a header
   or list tag. Rename (`/rename`) is in 会话信息 (ⓘ). What waits on you badges
   its own tab: 会话 counts sessions waiting on you,
   工单 the tickets (`waiting_human`). `/console/now` stays as a redirect
   to 会话 for installed apps whose manifest still starts there. 工单
   links 工单动态 (dots as in the ticket list: the waiting dot only for 等你, opening a
   ticket or waiting on the other side a hollow ring): cross-repo ticket events as sentences — one card per
   ticket run of events under its title and from → to repo, day headings,
   a clock time per line; tool calls, checkouts, session init and worktree
   moves left out; sessions are not in it. 会话 left rail is an IM chat list (one titled row for a single session,
   multi-session ones — a worktree with several panes, or a session group: checkouts sharing a branch description, one agent each — a foldable header with per-session sub-rows (renaming the group rewrites every member's description); no repo section heads — each row's bottom line names `repo[/workstation] · group`, a generated `session-<hex>` checkout showing only the repo; unread = needs-you badge; no status Segmented);
   opening resolves the focus session (sub-rows open their own). Grok Ask shows tappable options
   from `elicitation`) · 主机 (`/console/host`: 资源 / 控制 / 定时任务 / 本机状态 are pushed details) · 我的 (an icon-led index of groups, each row showing
   how it stands — 连接 / 写入权限 / 用量 / 外观 / 应用 — each group a pushed
   page `/console/me/$page` with a back bar; the tab bar stays, re-tapping
   我的 returns to the index; write access is per device: phone, tablet or
   another browser each get their own key. The diagnostic row is local-only;
   remote devices do not render an empty menu group in its place). Filters with counts never wrap:
   the count is a smaller figure and segments size by their text, so four
   statuses fit a 320 px mobile screen; 工单 shares 会话's full-bleed flat list
   (`bg-brand-surface`, inset hairlines `.ticket-list`), with a 2-row sticky
   phone bar (row 1: always-visible search + metrics sheet icon + 工单动态 icon
   + 新建; row 2: dense status `Segmented`). 进行中 sorts by last activity and
   folds tickets quiet for over a week (not running, not waiting on you) into
   一周以上没动静 (`splitQuiet`); the waiting dot marks only 等你, waiting on the other side is
   a hollow ring; rows are real links with context-menu 复制引用 (plus desktop
   hover shortcut; no row swipes: a sideways swipe on the phone list walks the status keys 待处理 → 调研 → 已结束 → 全部 like 会话's views, no wrap, off on the fixed 待处理 page, `ticket-view-swipe.tsx`, traced `ticket-filter` `action=switch via=swipe`) and hover/focus/`j`/`k` neighbor prefetch. Ticket detail
   aligns with 会话: sticky `TicketHeader` (mobile back + LED + tappable title
   + `ⓘ`), 3-tier Telegram-profile `TicketInfo` sheet (copyable title, quick
   action tiles for 复制引用 & 接管到 tmux, Overview `FieldList`, collapsed
   Technical details with ticket ID & full run metrics), body focused on
   proposals/reply + 摘要/讨论 (`lib/ticket-thread.ts`) + compact run rows
   opening `RunDetail` in a sheet (`ticket-runs.tsx`).
   诊断 (local Runtime) uses the same fixed-head split (console-diagnostics.tsx):
   levels with counts, search, a category select; an entry's facts as Field
   rows, copy raw line, only this trace; entry ids are stable, so the 5 s
   refresh does not move the selection; mobile opens an entry in a sheet.
   On a phone 会话 / 工单 use a full-bleed `StickyBar` at the top of the page
   scroll. Wide, both lists are a `SplitColumn`
   (`components/deck/split-column.tsx`): the title, status filter and search
   sit in a fixed head above a divider and only the list below scrolls via
   OverlayScrollbars on fine-pointer desktops (`overlay-scroll.tsx`; touch
   keeps native overflow; a desktop hides the native bar until the overlay
   loads, so a reload does not jump the rows); the pane beside is flat with the column divider as its left edge (no card).
   工单's run / cache / cost band opens from the head in a dialog. Session
   groups carry icons: repo `FolderGit2` (tap or Enter opens its `vscode-links` external links sheet via `repo.links`; right-click or Shift+F10 opens a menu for a new session in that repository or its links; the links are also reachable from 会话信息 and key `l` on a session page), worktree `GitFork`.
   On a wide screen 工单 is the same split as 会话 (tickets-view.tsx): zero outer padding, equal head padding, flat status notices, and session bars within pane edges. 工单
   remembers its status filter; 会话 has none (IM list). With no item in
   the URL, reopen the last opened item if it still exists, else the top
   (`lib/last-opened.tsx` `pickLast`). The list sticky on the left, the
   ticket beside it in the
   page scroll, j / k move through the list and y copies the open ticket's
   reference (not while typing or a sheet is open), rows replace instead of
   push. The ticket list syncs on change (`lib/ticket-sync.ts`: collab health
   3 s running / 15 s idle → list refetch on head/count change), and
   `ticket-autosync.ts` (traced `ticket-autosync`, concurrency ≤ 2) pre-pulls
   `collab show` for `waiting_initiator` and running tickets into the persisted
   IndexedDB cache so opening them is instant. A run opens in a bottom
   sheet (transcript, prompt). Connection status lives in 我的 › 连接;
   `<main data-remote-mode>` exposes the mode to CDP.
   Re-tap active tab = scroll top + refresh; bottom sheets swipe down /
   Android back closes; full-window sheets never swipe, one header button
   leaves (‹ on a step, × at the top). Tool-run file chips open the file.
   No pull-to-refresh (neither reference has it).
5. **Wide screens (≥ 768 px, 2026-11-23; Telegram rail 2026-11-27)**: no mobile layout blown up.
   Left nav is a 72 px Telegram Desktop icon rail (multiple of 8 so 2.625×
   HiDPI lands on integer device pixels; WezDeck mark top, 会话 / 工单
   primary, 主机 beside them, 诊断(local) / 我的 / `?` Shortcuts bottom; 工单动态 lives in `CollabTopBar`
   on both phone and desktop, keeping `g a`), while the local-runtime
   diagnostics strip sits in a slim 32 px bottom strip so splits start flush at
   the top edge. Connection status remains in 我的 › 连接.
   会话 and 工单 share the sticky split (`session-split.tsx`, full remaining width,
   no 900 px cap, j / k + y, replace history, no back button). 主机 and 我的 use
   `SplitColumn` with flat `.me-list` groups and full-width band borders (phone: compact
   `StickyBar` + full-bleed surface groups; inner interaction/agent lists split at
   ≥1280 px). 工单动态 and 诊断 align to flat surface, sticky `SectionHeading` /
   `StickyBar` + `BackButton` on phones; `/` focuses the global search sheet. Sheets:
   centred dialog (fade + scale, no grab handle). 工单 metrics open in a dialog.
   A list beside its detail (Git 状态: files + diff) is `Sheet` `fullscreen` `panes`: the whole
   window with no side slide, the body unscrolled so the content lays out its own scrolling panes.
6. **Desktop keyboard**: `j`/`k` move, `Esc` closes a sheet and, with none
   open, lets go of a focused button / link (closing a sheet hands focus
   back to its trigger, which kept Space pressing it), `/` filter,
   `g`+letter section jump; on a session page `Space` puts the caret in the composer
   (`composer-keys.ts`; not while typing, on a button, or with a sheet
   open — a focused link such as a session row does take it, Space would
   only page-scroll the list), `Ctrl/⌘+N` starts `/new` in the current agent. The Web has
   no restart keys or buttons: the host resumes an idle session whose agent
   is behind the installed version ([`session-identity.md`](./session-identity.md),
   7b); browser `F5` refreshes the page (terminal `F5` restarts the pane).
   `c` opens the full 新会话 flow for creating or reusing a worktree,
   and the header's 会话操作 Sheet exposes both same-pane actions on touch
   screens: 新对话 (`/new`, current agent process) and 切换会话 (open a running session or resume archived history; a just-cleared Codex conversation reuses its blank pane); action rows are contiguous, full-width and divider-free, with hover and keyboard focus states. The history view excludes Codex subagents, while a separate task-timeline view shows the current conversation's title changes.
   `Alt+J/K/L` navigate attention in Web; `Alt+G` / `Alt+X` / `Alt+/` open
   Web search. Every Web key is listed in `console-keys.tsx`, shown by `?`
   or the sidebar's 快捷键 entry. `Alt+N` (`isNewKey`; also in the composer) runs
   /new on a session page and opens 新会话 elsewhere — Chrome keeps `Ctrl+N`
   for a new window, so `Ctrl/⌘+N` is only an alias where the page gets it;
   `c` opens 新会话 too. 命令 › /new starts a new conversation in the agent.
7. **Writes**: ticket reply (and reply-and-continue) plus session send /
   keys, signed by an approved device key; close / re-run / new ticket still
   deferred.
8. **Notifications: unified Web Push** (sessions + collab tickets) via
   `push_watcher.go` → `HostRelay` DO (`host-push.ts`, `web-push.ts`, `/relay/push/*`)
   → `sw.js` (`push` + `setAppBadge` + `badge=0` cross-device auto-dismiss); only approved devices get pushes, and
   subscribing signs with the device key ([remote-access](./remote-access.md#hardening-2026-12-01-audit));
   configured under `/console/me/notifications` with cross-device foreground quiet, FCM troubleshooting, clipped titles.

## PWA plumbing (phase 1)

- `public/manifest.webmanifest`: standalone, theme colors per scheme, icons
  192 / 512 / maskable generated from `brand-icon.svg`.
- `public/sw.js` (`/sw.js?v=<build>`, prod only): navigations network-first
  (cached `/console` SSR shell fallback); hashed `/assets/*` (incl. bundled
  agent avatars) cache-first + `Cache-Control: immutable` via `public/_headers`;
  `/relay/*`, `/api/*`, non-GET and `no-store` bypass.
- Update: compare build id on `visibilitychange` (≤ every 10 min) → toast
  "有新版本 · 刷新"; one reload on chunk preload error.
- Query cache persisted to IndexedDB, one record per query (`lib/query-persister.ts`: a flush rewrites only queries whose data changed; a conversation keeps its newest `DISK_BUDGET` = 128 KB on disk, `lib/session-cache.ts`; an unreadable record is dropped alone, a hidden page flushes at once; signals `query-cache` in [`web-observability.md`](./web-observability.md#offline-cache)) (7 d; dropped only when `CACHE_VERSION` in `lib/cache-version.ts` changes — `tests/cache-version.unit.test.ts` asks on every edit to the session shapes; the browser is asked to keep it, `lib/durable-storage.ts`): collab
  reads plus the remote session list and conversations, so a session opens
  from cache at once and new messages stream in after the refresh. Failed
  background reads keep the last loaded list and conversation on disk. A session
  shows 「暂时拿不到最新内容，显示的是 HH:MM 的内容」 above the composer only
  after 3 polls in a row failed (`useFailedPolls`; one flaky poll on a phone
  link stays quiet) or at once when the device is offline.
- Foreground return refreshes active data; a transient mobile layout viewport dip while visualViewport stays stable holds the shell height for at most 800 ms (`console-viewport-return.ts`, `viewport-return-hold` trace). While an editable field keeps focus, a phone keyboard that drops and returns within 250 ms does not move the shell either (`console-keyboard-hold.ts`, `keyboard-hold` trace; [`diagnostics.md`](diagnostics.md#open-questions) #58). Session list and detail show a
  short sync hint under their own headers; the detail hint overlays the thread without changing its height. During device approval checks, sending stays disabled without a premature "not approved" notice; confirmed denials and lasting errors remain visible.
- `viewport-fit=cover`, safe-area padding, and 44 px touch targets. Installed PWAs allow single-finger panning and pinch zoom; `pwa-zoom.cdp.test.ts` drives both gestures and checks the fixed navigation at 200% zoom.

## Visual language (2026-11-22, revised)

Use neutral surfaces to organize reading areas. Reserve accents for status, actions and message ownership. Page-level patterns (list header, selection, detail header, settings rows, counts, cache, skeletons) live in [`web-ux.md`](web-ux.md).
Define new design colors as semantic CSS variables in `web/src/styles/deck.css`, with defaults for both themes, and use the variables in component styles. A theme-dependent value is always a token, never an `html[data-theme='dark'] .x` rule, so a box can take the other theme: `ThemeScope` (`components/deck/theme-scope.tsx`, `[data-deck][data-deck-theme]`, whose token blocks outrank the page's) — 交互调试 › 界面规范组件 renders the kit in light and dark side by side (stacked when the stage is under 672 px); compare a palette change there first. Portalled overlays leave the box and take the page's theme. `tokens.css` owns the type scale and Tailwind mappings, not a second root-level color palette. Status fills (`--brand-*`) and small status text (`--status-*-ink`) are separate; solid fills use `--on-*` foregrounds. `theme-contrast.unit.test.ts` requires 4.5:1 on plain and selected surfaces in both themes.
Register tunable console colors in `web/src/lib/theme-debug.ts`. The host diagnostics `theme-colors` step applies surface, text, status, agent, segmented, row, chat, toast and control colors to the active light or dark theme immediately; the diagnostic protocol remains limited to known `#RRGGBB` values. An empty map restores that theme’s defaults in place.
Use a compact status pill for foreground sync, an inline notice for recoverable page or composer errors, and a persistent bar for host alerts. Pair a tone icon with plain text and a keyboard-accessible action when one is available. The Sync and alerts interaction demo shows these states using the live components.

- Icon: a **WD monogram** in round-capped strokes on an ink tile
  (`web/public/brand-icon.svg`; the favicon uses heavier strokes for 16 px).
  Repo brand assets (`assets/brand/`, README banner) still use the old deck
  icon.
- Type (2026-11-23): one font stack everywhere — **Inter** (Latin),
  **Noto Sans SC** (CJK, full-width punctuation), **JetBrains Mono** (code),
  self-hosted from `@fontsource-variable/*` (OFL), not the Google Fonts CDN
  (unreliable from mainland China, unusable offline). `--font-sans` /
  `--font-mono` in `web/src/styles/tokens.css` feed Tailwind's preflight and
  `font-mono`; before, each OS rendered its own system pair (Segoe UI + 微软雅黑,
  Roboto + Noto CJK…) with mismatched weights and x-heights. Noto Sans SC is
  ~100 unicode-range slices: a first visit across the 我的 pages fetched 13–16
  slices, 0.7–0.9 MB; the service worker keeps fonts in `wezdeck-fonts`, a
  cache that outlives builds, so later visits fetch none. `text-spacing-trim`
  + `text-autospace` tighten full-width punctuation and space Chinese from
  Latin; tabular digits only where numbers line up (`tabular-nums`), no longer
  page-wide. Loading follows `next/font`: the Latin Inter file (~48 KB, on
  every page) is `<link rel=preload>`ed from `__root.tsx` (same hashed asset
  the `@font-face` uses), and `Inter Fallback` — local Arial with next/font's
  `size-adjust` / ascent / descent overrides for Inter — stands in until it
  loads, so the swap does not shift the layout. CJK slices are not preloaded
  (which ones depends on the page) and need no metric fallback.
- Sticky context (2026-11-23, interaction convention): in long scrolling
  content the reader always sees what the part under the top edge belongs
  to. A conversation pins the user's message that owns it (`chat-sticky.tsx`,
  the user bubble folded to one line); sectioned content — 会话信息, 本机,
  交互调试 (tagged Claude / Grok / 通用, sorted by tag — `TAGS`), any new page of titled groups — pins the nearest section heading
  with `components/ui/section-heading.tsx` (`position: sticky` inside its section, so the next heading pushes it off) — except where a bar above its scroller hosts a `SectionStrip` (`PageBar` on 主机 / 我的 subpages, `StickyBar` on phone list pages (会话, 工单动态), `Sheet` over its body (会话信息, 工单信息, 运行记录…), `SplitColumn` over a wide list column (会话)): there the headings stay in the flow and the `SectionStrip` (`components/deck/section-strip.tsx`, Telegram's floating date) pins the section the page is in, hung under the bar's hairline in the title's own place, rendering what the title registered (`useSectionTitle`: look and content, controls included — 会话's repository title keeps its ＋ and long-press menu when pinned), rolling to the next title (150 ms, `motion.css`) when that heading meets the bar, traced as `section-strip` (2026-12-04: a heading stuck on its own first hid behind the bar, then drifted from it for a frame on a fling and showed the rows between; between two headings nothing was pinned). It moves with its bar (the bar's sticky layer, or a bar that does not scroll), so it cannot drift. Taps and menus: [`web-ux.md`](web-ux.md) §10.
  A heading lies on its ground, the full width of its scroller, its rows a card below it (iOS / Telegram grouped lists), never inside a card with gutters beside it; `className` carries that ground's fill, which `.section-cover` (`styles/deck.css`) repeats above the box only — 8 px in place, 32 px once stuck via `@container scroll-state(stuck: top)` — on its own layer (its old 12 px side reach poked out of 交互调试's card as bumps). A tap on either brings what it names into view:
  the user's message, or the heading's section — `scrollBy` on the heading's
  own scroller (not `scrollIntoView`, which may move an outer ancestor such
  as the sheet's), traced as `section-jump` (scroller, offset before / after).
  Use `SectionHeading` (or `useSectionTitle` for a title of its own) in scrolling groups; a title's own sticky is only the fallback for a scroller with no strip, and intervening `overflow: hidden` stops it.
  会话's repository titles (2026-12-01 → 12-04): sections sit edge to edge, so they carry no `.section-cover` (its reach painted over the previous section's last row) and draw only a bottom border (a top one stacked under the head's line as a 2 px seam); the first rests 1 px up on a phone (`-mt-px`). Their old 1 px tuck under a published `--session-list-head` went with the strip, which hangs inside the head and cannot leave a rounding gap.
  Host headings have opaque fill and aligned text; the timer refresh row sticks with its heading.
- Scale (2026-11-23): six named sizes with their line heights in
  `web/src/styles/tokens.css` — `text-meta` 12 · `caption` 13 · `body` 15 ·
  `title` 17 · `heading` 20 · `display` 26 — replaced ~20 pixel sizes
  (12 / 12.5 / 13 / 13.5…: neighbours that read as misalignment, not
  hierarchy); 14 px went to caption when muted, else body; 16 px to title
  when semibold, else body. Weights normal / medium / semibold (no bold);
  radii by role (shape scale, 2026-12-01): `rounded-control` 8 · `card` 12 · `panel` 16 · `sheet` 24 · `full`.
  `cn()` registers the names with tailwind-merge, which otherwise took
  `text-meta` for a colour and dropped it beside `text-brand-*`.
  `web/tests/type-scale.unit.test.ts` rejects `text-[Npx]`, directional or undirected `rounded-[Npx]`, and `font-bold` outside the landing / architecture pages.
  Phone Sheets use `rounded-t-sheet`; desktop dialogs `rounded-panel`; the composer field `rounded-sheet`. Docks — tab bar, composer dock, global banner (`components/deck/dock.tsx`, `global-banner.tsx`) — are square and full width with a hairline (Telegram / Discord; a rounded tab bar left the shell's plate showing in its corners). Flat fills are `Surface`, grouped lists `ListGroup` / `ListRow` (`components/ui`). `web/tests/shape-scale.unit.test.ts` keeps base components on role names and ratchets feature-code size steps (`rounded-xl`…) down, never up.
- Tokens: `[data-deck]` in `web/src/styles/deck.css` owns every console color (light `#f6f7f9` paper / `#ffffff` surface / `#11151c` ink; dark `#14181f` / `#1e232c` / `#f1f3f6`). `tokens.css` owns type and Tailwind mappings only.
  `web/src/styles.css` imports `web/src/styles/*.css` (tokens, base, deck, chat, motion, scrollbar, architecture, code) in cascade order; add a rule to the file of its domain.
  Glass changes floating material only, never action identity. Tabular numbers only where figures align.
- Reading width: `.markdown-prose` caps paragraphs, headings, lists and quotes at `76ch`; code fences, diffs, tables and tool output keep the full pane width and their own horizontal scrolling.
  User bubbles and chat layout do not gain a second width constraint.
- **Controls come from `web/src/components/ui`, never a native element**
  (2026-11-23). Business code may not write `<button>`, `<input>`,
  `<select>`, `<textarea>`, `<details>` / `<summary>` — an eslint
  `no-restricted-syntax` rule in `web/eslint.config.js` fails the
  pre-commit check; `components/` is where the natives live. The set (Base
  UI underneath): `Button` (variants `solid` / `submit` — and the unnamed `default`, a settings page's own 保存 — the call to action in the theme's one primary colour — `--submit-button-*`, the selected row's family; disabled is the neutral track with label ink, not a faded fill (2026-12-04: black 保存 beside indigo 完成 read as two systems) — `key`
  surface key, `link` quiet text action, `ghost`, `outline`, `plain` for
  rows that lay themselves out; sizes `lg` / `md` touch targets, `round`
  icon), `Input` (`field` mobile form field, `bare` inside a styled box,
  `default` dense desktop), `Textarea` (`field` / `bare`), `Select` (`size="lg"`, `alignItemWithTrigger={false}`, `data-deck` popup at `--anchor-width`, above z-50 sheets), `Checkbox` (unchecked outline `--control-edge`, ≥ 3:1 on page and card),
  `Disclosure` (a folding section: title + turning ›, `chevron={false}` for
  a custom row), `Sheet` (the mobile bottom sheet on Base UI Drawer — swipe
  down to dismiss (a short drag springs back; inside scrolled content the
  drag scrolls first), focus trap, Esc, backdrop tap, scroll lock; the swipe
  moves it through `--drawer-swipe-movement-y`; paper colour kept, set apart from the
  page by a 50 % backdrop, a top edge with a shadow and a grab handle: the
  old sheet had no visible edge on the dark theme; only the body under the
  title scrolls), `Field` / `FieldList` (label / value rows to read and copy,
  the Telegram profile way: tap or click copies the value, long-press or
  right-click opens copy value / copy "label: value"; on mobile a short
  value (≤ 16 chars) sits on the label's line like a 我的 row — name in ink,
  value secondary, as `Row` in `me-app.tsx` — and a longer one (URL, path,
  id) stacks over a small label, a wide screen keeps two columns sharing one
  label width via subgrid and lights the row on hover), plus `Segmented`,
  `Popover` (ink card, tokens carried into its portal; its menus are click-only), `Tooltip`. A
  missing control is added there first, then used. Tests address them by
  role: a Select is `combobox` + `option` (the popup is portalled to body),
  a Checkbox is `checkbox`.
- Mobile patterns: large title that scrolls with the page, grouped inset
  lists, a three-way segmented control on 工单 (进行中 / 等你 / 已结束),
  settings as segmented rows instead of popovers, a translucent bottom bar
  with four tabs (hidden on detail pages, which are full screen).
- Screen stays on while the 会话 page is open — the list as well as a
  conversation (`lib/wake-lock.ts`, Screen Wake Lock, held by
  `session-split.tsx` so list ↔ conversation keeps one lock): taken on entry and again when the page comes back to the
  front (browsers drop it while hidden), released on leaving; unsupported
  browsers just don't get it, and every outcome is a `wake-lock` client
  trace event, so a diagnostics snapshot tells which happened.
- Session header (`session-header.tsx`), 56 px tall on desktop to align with the list:
  back, agent avatar + session title (tapping opens 会话信息; `/rename` lives there), and **ⓘ 会话信息** before repo tickets — no status/waiting chip in
  the header, since running, done, and waiting prompts are already visible in
  the thread itself (while the session list and tab badges surface waiting
  sessions before entry). The composer agent row shows context used
  and the available 5 h and 7 d limits after the model and background tasks.
  Tags that do not fit are available in the upward `+N` panel. Branch and worktree identity stay in 会话信息的 Technical details instead of repeating under the composer. A metric at
  or above 75% appears in the header when it is folded out of the bottom
  row. Expired limit snapshots are skipped. Tags open token counts or
  reset times, and the conversation info keeps the full usage details.
  The header height is
  `--session-head`, which the sticky prompt sits under.
- Back, one convention (2026-12-03): (1) list → detail is a route — 我的 ›
  交互调试 / 智能体 keep the open item in the URL hash (`me-selection.ts`; a phone
  pick pushes, a wide-split pick replaces), never an in-page 「返回 X」 button;
  (2) every overlay — each `Sheet`, the image viewer, the full-width editor —
  owns one same-URL history entry (`lib/back-layer.ts`, chain `__wdLayers`), so
  device Back closes the top one and × / Esc pops its entry; (3) a step sheet
  (`Sheet` `onBack`) steps back first. Popovers and menus stay Esc-only. Pushed
  pages back out with `back-button.tsx` (‹ + page name), going to the declared
  parent with `replace` (`lib/go-back.ts`): sessions → 会话, tickets → list,
  我的 → 我的 (an open item first pops its pick); 架构解析 from 我的 returns
  there. Traces: `nav-parent`, `back-layer`.
- First-level pages (the bottom tabs; on a wide screen also the sidebar's
  工单动态 / 待处理 / 诊断 — on a phone those are pages pushed from a tab, and
  collapsing them dropped the tab page so back left the PWA,
  `isFirstLevel`) only ever hold the first history entry, forge's rule (`lib/go-to-tab.ts`, Android
  Navigation's `popUpTo(start)`): back on one leaves the app. Tabs, sidebar
  links and `g`+letter go back to entry 0 in one step, then replace it;
  `keepTabsFirst` collapses any first-level page found at index > 0 (entries
  an older build pushed survive in the tab's history; in-page links such as
  the header badge). A language switch replaces. The `#pair=` cleanup keeps
  the router's entry state — `replaceState(null)` had wiped `__TSR_index`.
- The chosen language survives a cold start: the manifest `start_url` is
  `/console/sessions` (no locale prefix), so a language switch stores the
  `wezdeck-locale` cookie (`lib/locale-pref.ts`) and the Worker
  (`src/locale-redirect.ts`, from `server.ts`) 302s a prefix-less `/console`
  request to `/zh/…` when it says zh — or, with no cookie yet, when
  `Accept-Language` prefers zh. The hash (a `#pair=` token) survives the
  redirect; the service worker caches `/zh/console` pages too.
- Motion (`styles/motion.css` "Motion tokens"): every transition takes its timing
  from `--motion-exit` 90 ms / `--motion-short` 150 / `--motion-medium` 240 /
  `--motion-long` 340 and `--ease-enter` / `--ease-exit` / `--ease-standard`
  (Material 3 emphasized curves): enter slower and decelerating, leave faster
  and accelerating, one thing moving at a time, never two whole pages
  half-transparent on top of each other; reduced motion keeps short fades
  only. Overlays: `Sheet` slides up (mobile) or fades and scales in (desktop) —
  its enter states are `@starting-style` (Tailwind `starting:`), because the
  popup loses `data-starting-style` before its first style resolution, and
  callers keep it mounted with `open` (a `{open ? <Sheet/> : null}` or an
  early `return null` skipped the exit); menus / popovers grow from the
  trigger (`motion-pop`), tooltips fade (`motion-fade`), `Disclosure` panels
  animate their height (`motion-collapse`); `Select` animates in only — Base
  UI keeps a closed select popup mounted and an exit transition left it in
  the DOM, unhidden.
- Page transitions (`lib/view-transition.ts`, `styles/motion.css`): View Transitions
  through the router's `defaultViewTransition`, in layers. The shell — status
  band (`vt-band`), sidebar (`vt-sidebar`), tab bar — never moves; the root
  snapshot keeps only the background. A switch to another section (sidebar,
  tabs, palette) has no transition at all — a view transition snapshots the
  page first and only delays the switch (measured on a phone: about 300 ms
  with the old cross-fade, 7–35 ms without); the section is ready instead:
  the shell keeps the ticket list and the session list warm, both persist to
  IndexedDB, and every section's route code is preloaded once idle
  (`useWarmSections`). Within a section (`within`) mobile pushes like iOS —
  the new page slides in whole and opaque with a shadow, the old one steps
  back 28 %; back reverses it with the leaving page on top. A wide screen
  has no transition within a section (2026-11-24): the split (会话, 工单,
  诊断, 我的) swaps its pane at once — the pane's fade-through blanked it
  for ~100 ms on every switch, a flash with j / k and every click, and the
  snapshot held the re-render back (what else a switch must do, measured
  frame by frame: [`web-motion.md`](web-motion.md#split-switches)). The content column (`vt-page`) has its own
  background and the snapshots no plus-lighter blend: a transparent snapshot
  of two pages blended together was the ghost on push. The shell reads the
  resolved location, so on back its title does not switch before the page
  (it used to end up in the leaving page's snapshot). Toasts sit in a
   `toast-layer` that never moves. Toasts, the banner and page status follow [`web-ux.md`](web-ux.md#11-notifications--banner-toast-page-status) §11 (交互调试 › 消息提示); the `/new` transition status is the session header's subtitle while the host accepts the command.
- 会话信息 (`session-info.tsx`), a 3-tier Telegram-profile bottom sheet portalled to `<body>` (the
  header's backdrop blur would otherwise trap a fixed sheet): profile header with agent identity avatar (no turn-status dot), full tap-to-copy session title and tags; compact quick-action icon tiles (复制引用, 重命名, 仓库外链, local 终端 / VS Code) + 标为已读 when unread; first-screen 概览 (status · mode, model, cwd) & 用量 (context, output · rate · cache, 5h/7d limits); group management (在此组新建会话 + red-isolated 归档会话); and a default-collapsed 技术详情 `Disclosure` keeping all host `meta` groups, rate breakdown and `capabilities` tap-to-copy. Confirming archive closes both sheets immediately, hides the pending session row and shows a status toast. A dirty or undelivered generated checkout restores its row and opens the second choice when the host responds; the Agent stays open until that choice. Errors restore the first sheet. Esc, the backdrop or × closes it.
- Session chat (`chat-thread.tsx`, `chat-markdown.tsx`; copying blocks and runs → [`keybindings.md`](keybindings.md#web-session-controls)): replies rendered
  with Vercel's Streamdown (react-markdown replacement that renders
  half-written Markdown); a bare URL ends at Chinese punctuation and shows a short text (`repo #123`, `host/…/last`), its full address kept for copying (`lib/autolink.ts`); new messages are revealed one at a time and a new
  reply writes itself in phrase-sized batches every 120 ms at reading pace —
  ~60 chars/s with no time cap (it used to squeeze any reply into 3 s, so a
  long one flashed past), ~180 chars/s while two or more messages wait behind
  it, still jumping once 8 behind (`web/src/features/chat-stream.ts`; a Claude reply the agent is still streaming — host `streaming`, [`remote-sessions.md`](remote-sessions.md#session-rpcs) — is the next bubble already, the reveal waiting on it until its transcript line lands) — each batch ending at punctuation or a space and inking in —
  each character pale (25% of its colour) darkening over 600 ms, staggered
  left to right across the 120 ms batch interval (`useInk`, Web Animations
  started at each character's birth time; Streamdown only wraps the
  characters — its own fade marked all earlier text shown whenever the text
  grew, so fades never showed) — kept streaming 750 ms after the last batch; a backlog
  over 8 jumps to the newest; the page stays pinned to the bottom while a reply grows
  (`chat-scroll.ts`: growth glides a fifth of what is left per frame, a
  keyboard resize jumps, a live thread eases its items' box on a critically damped spring, its clip
  rounded like the bubbles, its edge a veil fading into the bubble (solid for the 10 px padding, fades out on catching up) (`chat-grow.tsx`, `data-growing`; not in the first 1.5 s, only while following the bottom; an item growing above the last one, or anything pushing a queued bubble down, snaps, so rows, cards and the bubble under it never bob; its height is whole pixels, as the held end is, or the turn line shimmered 0–1 px through every ease) while the end is held so the turn
  line stays put — 交互调试 › 长回复 / 工具调用, `chat-stream.cdp`; only a
  finger, wheel or key can unpin it, never the
  page's own scrolling; a finger dragging the history down unpins at once
  and nothing auto-scrolls while a finger is down; back near the bottom
  re-pins; while unpinned a "回到最新 / N 条新消息" button jumps back;
  tapping a tool run open or closed is reading — it unpins and holds the
  tapped row on screen through the animation (`panelToggled`: the browser's
  scroll anchoring off meanwhile; closing first lends the end sentinel the
  room the panel gives up, so the thread is never pulled down to a shorter
  end, and "the bottom" means the real end, not that borrowed room, which
  goes once off screen; a run scrolled past closes onto its row at the top).
  Each toggle traces `panel-toggle` (row drift, scrollTop, `lost`: the row unmounted, the hold stops — its box read 0 and dragged the thread up; `frames` / `moved` / `worst`: hold frames, frames the row was painted off its place before the hold put it back and the worst offset — drift is only where it ended, and a running session's 抖动 on toggle (2026-12-08) ended at drift 0; `growHeld`: the live grow box held a height at the tap / after) — headless touch
  emulation moved the row 24 px on close where mouse and scripted clicks
  moved it 0, so the phone's numbers decide); only thread toggles count (交互调试 › 子 agent 面板); growth is watched on the scroller's children; a close keeps at most half a screen of lent room and stays pinned (no 回到最新), more glides away with the row on screen, and growth fills that room first (`fitSpacer`, 交互调试 › 展开收起工具调用, `chat-toggle.cdp`))
  (tables and code scroll in their own box); messages run full width and
  are told apart by background alone (user: ink `brand-text` with deck text,
  reply: `brand-surface`); runs of tool calls collapse into one line (`chat-tools.tsx`), each call
  expands to its diff / preview / command and result — in the list
  every call is one truncated line — the tool name (quiet) and its target
  (text colour) split by a hairline, from the host's "<name> <target>"
  summary; opening a call shows its whole
  description, and bodies wrap instead of scrolling sideways; only the newest run with an unanswered call opens while the agent works,
  showing its last 3 calls ("N earlier calls" above, a button that opens / hides the rest; a run seen live keeps it once it ends, so nothing appears above an open call)
  with a breathing light on the call in flight (host `pending`: sent, no
  result yet) and a check on finished ones, and collapses once the run is
  over (a tap still opens it in full; tapped while live — its header or a call in it — it stays open: collapsing unmounted the opened call under the reader's finger, 2026-12-04, `chat-toggle.cdp`); initial `full` window extends back past the 60-message tail when needed so a tool-heavy turn never hides the latest user message (up to +400 messages; `trimForDisk` keeps the same invariant, and stale caches without a user prompt backfill automatically); scrolling up near the top automatically preloads earlier messages while anchoring the visible `[data-msg]` right before merge (stopping at compaction boundaries and on error, traced as `chat-preload`), with "N messages, showing M" and manual `加载更早` kept as fallback; a message sent from the web console shows at once at the end of the
  thread as the user bubble faded (like Claude Code's queued input) and
  becomes a normal user bubble only when the transcript shows it — in
  place, solidifying from the faded opacity (`chat-settle`), never a
  second slide-in — the agent may take queued ones in any order; each transcript
  line after the send settles one bubble (`settle`, `chat-thread.tsx`), and
  one never shown a minute after the send, agent idle, stays as **未确认** with a two-step 重发 / 移除 action: tmux may have pasted the text into the Agent input even without a transcript line, so the user checks it before another paste
  (`chat-pending.tsx`, trace `send-lost`, no
  text) — a later line still settles it; motion only for what just arrived (slide-in, a new
  reply unfolds at reading pace, ~60 chars/s, tripled while two or more
  wait; more than two replies behind — the page was hidden, the phone
  locked — everything before the newest reply shows at once and a reader
  at the bottom stops at the first unseen message with the jump button
  counting the rest (`chat-catchup.ts`, trace `chat-catch-up`), one working line (running light + 运行中… elapsed · tokens) while the agent works, the same shape whether or not a tool call is out, smooth
  follow at the bottom), all off under reduced motion; polling 1 s while the
  agent works, at once on a host push (`session-push.ts`). Keyboard: `interactive-widget=resizes-content` keeps the
  composer above it, and a pinned thread follows the shrinking scroller
  (ResizeObserver on the scroller + `visualViewport` resize) so the newest
  message stays in view; composer focus / blur and viewport resizes also
  hold a pinned thread at the bottom every frame for up to 1 s, and a tap's
  wobble (< 8 px) never counts as scrolling away; a finger dragging the
  history down keeps it unpinned until it lifts (re-pinning from scroll
  events mid-drag flapped the state every frame). The follow observes the
  whole page content, so a growing composer (thumbnails, a long
  draft) keeps a pinned thread at the bottom too. The reveal cursor never
  stays inside a run of tool calls that grew after it was shown
  (`settleCursor`, `npm run test:unit`), which had stalled the thread until
  the page reopened. The composer keeps a single input row (`message-composer.tsx` + `session-composer.tsx`): `＋` opens a portalled Sheet for images, data files (zip / csv …), commands, skills, sent messages (`sent-history.tsx`, `h` on desktop; `↑` in an empty composer recalls the latest) and clearing the draft; its 40 px touch target stays put while text starts after 44 px of left inset. Desktop actions show shortcuts in hover hints or trailing key labels (send, `/new`, fresh process, `h`); picked thumbnails sit above the input and support local picks plus reused host-uploaded images (`ComposerImage`, zero re-upload). The header's repo-tickets counter (`t`, `session-tickets.tsx`) opens a repository-scoped Sheet listing open `agent-collab` tickets (put-in-input with attachments, open, copy ref) plus `QuickTicketForm` (defaults to current repo, 1-tap switch to any target repo, 0-wait AI background enrichment or preview-and-run); `SentHistorySheet` holds a fixed-height scroll body (`keepPreviousData`, `←`/`→` tab switch) with 1-tap `To ticket`, and typing in the session composer surfaces inline suggestions (`composer-suggest.ts`, `/` commands > `#` open repo tickets > recent sent history with `active=-1` so `Enter` still sends while `Tab` or `↑`/`↓` accepts with zero-reupload images); `⋯` opens session actions with the running interrupt visible and terminal keys / agent switching under expandable rows. These Sheets overlay the thread instead of growing the composer (`session-controls` trace). Terminal keys include `Enter` confirm, `Esc` cancel and `Ctrl+C` interrupt (host `key` RPC; `C-c` stops Grok). Choices (digits, arrows, `Tab`) are not keys: questions, plans and permission prompts get tap targets; inline bodies clip so swipes scroll the thread; full text opens in a Sheet (`session-permission.tsx`). The composer is set off by a full-width straight hairline and upward shadow, and the chat page uses 10 px side gutters (other pages 16 px). Reading back, the user's message that owns the content at the top pins there once scrolled out (`chat-sticky.tsx`, zero-height sticky box); tapping it glides back with a short highlight (`chat-jump-prompt` trace). Unsent composer text stays per session in `localStorage` (`wezdeck.draft.<id>`, picks in IndexedDB) — cleared on send, restored on failed upload / send, synced across copies (`use-draft.ts`); × clears with undo (`composer-clear`); Esc blurs the compact input. When a session draft reaches three lines (two fit beside Send, so the field stays at its text's height), a compact button sits 8 px above Send and opens a full-width editor with Back, Undo and Redo at the top and message actions and Send at the bottom. The draft and selection carry across both layouts. Enter adds a line, Ctrl/⌘+Enter sends, and Esc returns to the compact composer. Errors have one-tap copy; desk-activity refusals count down and resend (`session-send.ts`, [`remote-attachments.md`](remote-attachments.md)). The sticky composer rests flush with the scroller bottom (`-mb-4`), and a failed sync on returning from background takes the header's subtitle for 3 s (`useForegroundSyncNotice`, `ForegroundSyncStatus`; [`web-ux.md`](web-ux.md#11-notifications--banner-toast-page-status) §11). A confirmed interrupt clears the working line even when Codex omits its Stop hook and the last user prompt has no reply.

### Edges (2026-11-24, flat)

Flat: cards and text fields draw no lines of their own; the page tone and
the surface fill tell them apart. Lines stay only between functional
regions: the split pages' list / detail divider (sized in `cqh` of the page
column, a size container — `100dvh` ran taller in the installed app and cut
the list's foot; 会话: the pane's left edge,
top band to window bottom, the composer resting on the bottom), the sidebar,
the composer's top edge. Dense and phone `Input` / `Select` fields share the same borderless treatment. A focused or open text field (`data-text-field`:
`Input` non-bare variants, `Select`, `Textarea` field variants, the composer,
the ticket search) shows the accent and a soft halo — a state, not a frame;
outline and shadow only, so focus never changes a size (`base.css` "Edges").
The selected row is a fill, not a frame ([`web-ux.md`](web-ux.md), replacing the accent bar; a light tint that slides since 2026-12-10). Tried and dropped the same day: a hairline on
every rounded surface — it read as wireframes, a scroll container clipped
it (sidebar items, the 转到后台 pill), and `data-field` collided with the
Field row's own attribute.

### Text caret (2026-11-24)

Every text box draws its caret in the accent colour and in the shape picked
in 我的 › 外观 › 输入光标 — bar (the browser's, default), block or
underscore — via CSS `caret-shape` (Chrome 144+; Firefox and
Safari keep their thin bar). Per device like the theme: `lib/caret-pref.ts`,
`localStorage` `wezdeck-caret`, set on `<html data-caret>` before first
paint by the theme bootstrap script.

### Motion (2026-11-24)

The motion spec (tokens, what animates how, rules, how to verify) lives in
[`web-motion.md`](web-motion.md).

### Layout stability (2026-11-24)

The page must not move under the reader by itself. The shell re-renders on
every poll (1–2.5 s), so anything that changes on render must not change
the layout:

- **Relative times** read 现在 / now under a minute, then minutes, hours,
  days (`formatAgo` in `tickets-view.tsx`); never a seconds count, which
  rewrote its line on each render and shifted the words after it.
- **Live values** (a turn timer, request counts) sit at the end of their
  line, in `tabular-nums`, with the smaller unit zero-padded (`4m 09s`,
  `formatElapsed`), inside `[data-live]`.
- **List order** never follows a value that changes on each poll (last
  seen, request count): sort by something fixed (first seen, name, visit).
- Guards: `tests/session-first-paint.cdp.test.ts` checks toolbar geometry
  and surface through hydration; `tests/ago.unit.test.ts` checks the first minute;
  `tests/layout-stable.cdp.test.ts` checks poll stability outside `[data-live]`.

## Supported browser (2026-11-23)

Install the mobile app from **Chrome** (Android). Firefox for Android 162 as
an installed PWA mishandles the back gesture on the app's first history
entry: the page is unloaded (`visibilitychange → hidden`, `pagehide`, **no**
`popstate`) and the window stays open on a blank gray shell; only a second
back closes it, and nothing in the page can intercept the first one. Measured
with host-pulled diagnostics (boot `length:1 index:0`, then `previous`
ending in `pagehide` only), so the app's own history is correct — first-level
pages hold entry 0. Same symptom as Mozilla
[bug 1967825](https://bugzilla.mozilla.org/show_bug.cgi?id=1967825) (fixed
in 140; back on 162). Chrome closes the app on that back press like any
Android app. Re-test after a Firefox update: installed as a PWA, one back
press from 现在 must leave the app with no blank window; until then Chrome
is the supported install.

## As built (2026-11-22)

| Piece | Code |
| --- | --- |
| Manifest, icons (rendered from `brand-icon.svg`) | `web/public/manifest.webmanifest`, `web/public/icons/` |
| Service worker | `web/public/sw.js` (shell `/console`, `/console/inbox`; per-path navigation cache) |
| Build id, precache list | `pwaBuildInfo` in `web/vite.config.ts` → `dist/client/build.json`, `precache.json` |
| Registration, update toast, install state | `web/src/lib/pwa.ts`, `web/src/features/pwa-boot.tsx` |
| Persisted query cache (collab reads only) | `web/src/lib/query-provider.tsx`; keep-last-good reads `web/src/lib/collab-query.ts` |
| Shell: sidebar / mobile top bar + tabs, `g`+letter, `/` | `web/src/features/console-shell.tsx`; mode `console-mode.ts` |
| Inbox / tickets (split vs pushed detail) | `web/src/features/tickets-view.tsx`, `console-collab.tsx` |
| Activity, Settings | `console-activity.tsx`, `console-me.tsx` |
| Acceptance | `web/tests/pwa.cdp.test.ts` (`WEZDECK_PWA_PROD=1` adds worker + offline) |

Deviations from the plan: the run detail stays inline on the pushed ticket
page (no sheet yet); jump keys are `g s/c/h/a/x/m` (`g h` opens 主机; `/console/me/host` redirects to `/console/host/resources`; `/console` opens 会话; 开发 and `g d` are gone — 会话's worktree tree covers it, 在 VS Code 中打开 and 在终端中打开 (`o`, [remote-sessions](./remote-sessions.md#local-reads-and-writes)) live in 会话信息 on this computer, `/console/development` redirects to 会话); `?remote=1` is sticky
per tab (sessionStorage) so in-app navigation keeps the remote path.

## Web Push (sessions, tickets, host health)

The console shell shows a global resource banner as its top row on every page for warnings, critical alerts, stale monitor data, and host outages (`GlobalBanner`, `components/deck/global-banner.tsx`; Discord's notice bar). As a row it never covers the composer, the tab bar or a header (2026-12-01: the earlier fixed layer above the bottom navigation sat on the composer of full-screen pages and the last rows of lists). It takes the notch itself (pages read `--safe-top`, fixed layers `--overlay-top`, `tokens.css`), and it slides: its height opens from the notch over 240 ms with the text sliding down from under its top edge, and closes over 90 ms keeping its last text (`data-sliding` while it moves; at once under reduced motion; [`web-motion.md`](web-motion.md#spec)). Showing or clearing it holds the reader's place every frame: the element at the middle of the page scroller stays where it was (a `banner` trace row with `held` px); at a page's top the page moves down under it, and a pinned chat re-pins. Its action keeps a 40 px hit area around a compact visible pill and opens 主机 › 资源 scrolled to the alerting tile (`#resource-cpu` / `-memory` / `-system-disk` / `-wsl-disk`; swap lands on memory, a stale monitor on the page top). It reads existing disk/memory guard snapshots and ages them against the time the page fetched them, not the current clock (2026-12-02: a page back from the background still held its earlier copy and flashed 资源监测已中断 for ~2.5 s on every open, until the refetch landed); critical resource and two-minute host-offline pushes have separate opt-in switches under 我的 › 通知. The same row warns before the Claude login ends ([agent login expiry](workspaces.md#agent-login-expiry)). In 我的 › 交互调试, the resource alert controls drive this same shell banner and restore live resource state when the demo closes.

- **Pipeline**: `wezdeck-host` (`push_watcher.go`) watches `attention.json` and
  `~/.agent/tickets/events.jsonl` on state edges → sends `push.emit` to
  `HostRelay` DO (`host-push.ts`, `web-push.ts`, zero-dependency WebCrypto
  RFC 8291/8292) → browser push service → `sw.js` (`push`, `setAppBadge`,
  `notificationclick` deep-link). Payloads only carry clipped titles and status
  phrases (never prompts, code, or diffs).
- **Multi-device policy** (industry standard):
  - **Any foreground device silences session/ticket popups**: while WezTerm is active on the
    host (`< 15s`) *or* any connected Web/PWA client reports `visible: true`
    via WS `focus`, popups are suppressed across all devices (silent badge sync
    only). Critical host alerts reach background devices; a visible Web page uses the global alert instead of another popup.
  - **All backgrounded → fan-out**: when every device is backgrounded or locked,
    all subscribed devices receive the alert (avoids missed approvals when
    switching from tablet/desktop to phone).
  - **Cross-device read dismiss**: when pending count drops to `0`, `sw.js`
    clears the app badge and closes stale WezDeck notifications across devices.
- **Browser / Android caveats (why standard Web Push only)**:
  - Chrome `Registration failed - push service error` means the browser cannot
    reach Google FCM (`mtalk.google.com:5228`, `fcm.googleapis.com`, plus
    Google Play Services on Android). Verify via `chrome://gcm-internals` and
    route FCM/GMS through your proxy; `push-client.ts` auto-unsubscribes stale
    VAPID subscriptions and surfaces this guidance in `/console/me/notifications`.
  - Chrome Android installs a real WebAPK (`share_target`, app drawer, file
    sharing), whereas Firefox Android uses shortcuts only (no `share_target`
    and limited file sharing). We intentionally do **not** keep a WS-keepalive
    notification fallback because Android Doze suspends background sockets and
    creates false expectations; use native Web Push (FCM/APNs/Autopush) instead.

## Observability

- Remote link reports mode changes (`mode`, `path`, `rtt`, `same_public`) as a
  frame the host logs (`category=relay event=client_mode`).
- Worker logs `sw_update_offered`, `install`, `push_subscribed`,
  `push_sent` rows.
- Client trace: `boot` (load URL without hash, navigation type, history
  length / router index), `popstate` (landing path, router index, whether the
  app wrote that entry) and `after-back` (what `#console-main` shows 0.5 s
  later); the last 60 events are saved to localStorage on hide / back and
  come back as `previous` in the next snapshot, even after the app was
  closed.
- Client trace (pulled with `wezdeck-host diag`) keeps a `nav` row per navigation (`path`, history
  `index`, `length`) and `nav-collapse` when a first-level page is folded
  back to the first entry.
- List-flicker signals (`client-trace.ts`, `split-column.tsx`, `session-list-trace.ts`):
  `layout-shift` (PerformanceObserver CLS ≥ 0.001), `split-list-scroll` (unprompted
  scrollTop jumps ≥ 4 px), `session-list-diff` (order/membership/status churn or ≥ 6
  renders/s bursts), one `session-list-return` summary, `listScroller` rect, and
  read-only `sample-list` (per-rAF geometry and phone scroll; [`web-observability.md`](web-observability.md#session-return-flicker)).
- Optimistic UI transitions (`optimistic-state.ts`, `optimistic-state-project.ts`, `optimistic-tickets.ts`, `serial-queue.ts`):
  message sends (including deferred local-preview image uploads and outbox dismiss), interactive prompt cards (Ask, permission, plan review, generic keys), mark-read, interrupts, and ticket replies / split proposals / manager sessions / delivery actions project state across detail, list, and tab badges at 0 ms via fingerprinted read-time overlays while serializing TUI writes, reconciling only post-commit across both detail and list caches (no stale-card or statusbar flash on settlement), never swallowing a newer prompt fingerprint, and rolling back on error or settling TTL (policy: [`web-motion.md#optimistic-writes`](web-motion.md#optimistic-writes)). Client trace records `optimistic` (`scope`, `id`, `op_id`, `action`, `event: apply | settle | rollback | timeout`, `latency_ms`). Single-cache settings writes (terminal client, push prefs, auto-title configure / unlock, device approve / revoke, session tags, confirmed session archive, WARP connect) apply the same policy through `onMutate` snapshot + `setQueryData`, rolling back on error instead of disabling the control group. Creation flows join them: guided session creation renders a local job view at submit (the real job id swaps in later, a failure restores the draft), quick-ticket sheets close at 0 ms with one in-place creation toast, and schedule toggles project before the host confirms.

## Phases and verification

| Phase | Scope | Verified by |
| --- | --- | --- |
| 1 PWA shell | manifest + icons, SW, update toast, safe area, install entry, persisted cache, capability-aware nav, breakpoint fix | installability check in Chrome; offline reopen shows "as of" in headless CDP; real phone install |
| 2 Mobile shell | bottom tabs, inbox, pushed detail, run sheet, connection sheet | CDP at 390×844 with touch emulation |
| 3 Desktop keyboard | list keys, command palette, hints | keyboard-only CDP flows |
| 4 Writes | deferred (decision 6) | — |
| 5 Push | Web Push + app badge | real phone notification opens the ticket |
