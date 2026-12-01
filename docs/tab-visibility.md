# Tab Visibility (Retired)

The terminal tab-visibility and overflow pipeline was retired after the Web
console became the owner of session and worktree navigation. The old Lua
ranking modules, tab-stats writers, overflow picker, and terminal hotkeys are
no longer part of the runtime.

Current navigation ownership is documented in
[`architecture.md#interaction-layers`](./architecture.md#interaction-layers),
[`workspaces.md`](./workspaces.md), and the Web console's session list.

The worktree session-name helper remains because agent-collab uses it for host
attachment; that helper is not a tab-visibility implementation.
