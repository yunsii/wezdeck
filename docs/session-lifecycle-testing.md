# Agent session lifecycle testing

Use this for Web session creation, first reply, switching, restart, send,
pinning, and deletion. A simulated test proves the UI and host contract;
it does not prove a real CLI can authenticate or answer. Report those two
results separately.

## Isolated gate

Run `scripts/dev/session-lifecycle-check.sh --out /tmp/wezdeck-lifecycle`.
It gives new session, fresh process, group switch, deletion, stable navigation,
pin/redirect, send settlement, and optimistic settlement separate test stacks,
then runs the painted-frame switch probe. `summary.json` links each result to
its log; failed stacks remain for diagnosis. The browser tests sample after
paint and reject blank or mismatched detail frames. New session also requires
the target list row to be selected on its first detail frame. Fresh-process
tests sample through the pending ID and require the real conversation to have
its matching header and selected row on the first detail frame. While the URL
is still pending, the list retains that row until the real route takes over.
The initiating Web write stays pending until the replacement detail is ready
and navigation finishes, so a transient old-detail 404 cannot pick another chat.
An empty pending process gets a 30 s grace for transient detail 404s. The host
does not let an incomplete archived stub claim a pane before a valid entry.

`--quick --no-visual` runs the first four scenarios. The release smoke stage
runs that subset before deployment when lifecycle source files change. The
stand-in agents and private tmux sockets in these tests are not live-driver
acceptance.

## Real drivers

For every enabled, configured profile, use a paired Web device and the
dedicated `Web 调试验收` group:

1. Record the original group members and confirm its worktree is clean.
2. Select the profile explicitly and create a grouped session with a short
   marker prompt that forbids tools and file edits. Sample route, job stage,
   detail header, target row and selected row from submit through handoff.
3. Confirm a real reply and the same profile, worktree, pane process and
   session pin through Runtime and tmux. Switch to a sibling and back.
4. Delete the temporary session through Web. Verify its ID and pane disappear,
   the original group members remain and the worktree stays clean.

`scripts/dev/session-lifecycle-live-check.sh --worktree /absolute/path`
checks the registered six-driver group and pane mapping without writing to
agents. It does not replace steps 2–4. Disabled profiles are checked for the
unavailable label and debug entry; do not count them as successful live runs.
Do not claim real-driver acceptance from the isolated gate alone.

## Observed 2026-11-29

| Profile | Live creation and first reply | Follow-up / cleanup |
| --- | --- | --- |
| Codex | Passed; first detail frame had matching header and selected row | Web deletion removed its pane |
| Agy | Passed; first detail frame matched | Sibling switch and Web deletion passed |
| Claude Kimi | Initially failed `Not logged in`; passed in a fresh process after API-key approval | Web retry, switch and deletion passed |
| Grok | Passed; first detail frame matched | Follow-up and deletion passed after hook mitigation |
| Claude, Claude sub2api | Marked unavailable | No live prompt sent |

Claude Code v2.1.332 requires interactive approval before it uses an
`ANTHROPIC_API_KEY`; a key's presence alone does not make Kimi ready. Approve
`Use custom API key` once in the isolated Kimi `/config`. The approval is
stored under `~/.config/claude-profiles/kimi-home/`, separate from native
Claude. Do not print the key. See the [Claude Code environment reference](https://code.claude.com/docs/en/env-vars).

Grok's imported `claude-code-wakatime` `UserPromptSubmit` hook timed out at
30 s; WezDeck and settings hooks each finished in under 0.5 s. Grok treats
prompt-submit hooks as blocking by default ([Grok hook guide](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/10-hooks.md)).
The plugin is disabled only in Grok's user plugin config, not in Claude Code.
This removes Grok's WakaTime plugin events; a new Grok session's follow-up
TUI time fell from 34 s to 4.6 s, with both remaining hooks under 0.5 s.
Reenable it in Grok `/plugins` after the hook is fixed, then repeat the live
follow-up test ([Grok plugin guide](https://github.com/xai-org/grok-build/blob/main/crates/codegen/xai-grok-pager/docs/user-guide/09-plugins.md)).
