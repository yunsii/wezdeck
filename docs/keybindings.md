# Keybindings

The Web console owns session, worktree, Agent, and repository actions. Press
`?` there for its current keyboard shortcuts. WezTerm and Windows Terminal use
their native key handling; tmux installs no custom business shortcuts.

## Selection And Clipboard

- tmux copy-mode uses its native prefix (`Ctrl+b [`). `Enter` copies through
  OSC 52 and leaves copy-mode; `Ctrl+c` copies a selection without leaving it.
- `Shift+drag` selects inside a normal tmux pane. Alternate-screen apps
  receive the drag themselves. Plain drag does not start tmux selection.
- Terminal-wide text selection and paste use the selected emulator's native
  controls.

## Scrollback

- `PageUp`, `Shift+Up`, and wheel-up enter tmux copy-mode from a normal pane.
  Alternate-screen apps receive their own scroll inputs.
- At the live bottom, `PageDown`, `Shift+Down`, or wheel-down exits copy-mode.
- Copy-mode `r` refreshes its backing grid while preserving the scroll position.
  The automatic refresh pauses during an active selection or popup.

## Panes

- tmux's native `Ctrl+b` prefix remains available: `%` splits left/right,
  `"` splits top/bottom, `o` changes pane, and `x` closes one pane after
  confirmation.
- `scripts/runtime/tmux-fix-layout.sh` is an operator recovery command for
  stale terminal sizes. It does not restart Agents or change their sessions.

## Project Navigation

Use Web's session list, worktree manager, repository links, and session actions.
Opening a terminal from Web attaches the selected terminal emulator to the
target tmux pane. The tmux process and pane lifecycle remain available when
the Web page is closed.

## Web Session Controls

- On an open session detail, `Esc` interrupts a foreground turn by sending
  `Ctrl+C` through the session action. Grok requires `Ctrl+C`; Codex and Agy
  use the same confirmed path. The shortcut applies only while the turn is
  running and the device can write.
- An open sheet or expanded editor handles `Esc` first. During a running turn,
  `Esc` closes input suggestions and interrupts the Agent in one press. With no
  running turn, `Esc` keeps its existing close or blur behavior.
- Background shell tasks are separate from the Agent turn. An unconfirmed
  interrupt leaves the running state intact; background work may continue and
  needs the Agent's own task controls to stop it.
- Copying from a reply (`chat-copy.tsx`): each paragraph, list, quote,
  heading and table has a copy button (pointer: on hover; touch: tap the
  block; keyboard: `Tab` to it). Pointing at or focusing the button fills the
  block it copies. To copy several at once, build a run of top-level blocks
  and list items: `Shift+click` (or tap one, then another) extends it, and
  `Shift+↑` / `Shift+↓` on a focused copy button grows or shrinks it. Its one
  button reads 复制 N 项 and copies list items as numbered lines. `Esc`, a
  press outside the reply or the copy clears it. While a block is lit or a run
  is up, `Esc` clears that first and the next `Esc` interrupts the turn
  (`session-interrupt-key.ts` skips with reason `copy-selection`).
- The 会话 list is one list (newest first, then 已处理 folded), with no view
  tabs; `Tab` reaches the 已处理 heading, `Enter` folds or opens it.
  `Alt+↑` / `Alt+↓` on a focused row moves it one place (拖动排序, the
  keyboard path of dragging a row; a row with a running turn does not move).
  The place holds until the row's next event; 恢复自动排序 in the row menu
  undoes it. See [`web-pwa.md`](./web-pwa.md).
- Session search (`/` or `Alt+/` on the list): `Ctrl+Enter` (`⌘+Enter`) in
  its box asks an agent to find the conversation from your words instead of
  matching keywords (让 agent 找, [`session-search.md`](./session-search.md));
  it keeps running after `Esc`. With an empty box, `Tab` reaches 最近搜索.
- The same row menu (`Shift+F10` / ContextMenu key on a focused row) holds the
  收件箱 actions: 处理完, 稍后 (a submenu: `→` opens it) and 标星, plus 仓库外链
  (the repository's links; the list has no repository headings); arrow keys
  and `Enter` pick. 会话信息 has 处理完 and 标星 buttons.
