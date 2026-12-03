#!/bin/sh
# Claude Code MessageDisplay hook: the reply's lines as they stream
# (docs/remote-sessions.md, the `session` row of "Session RPCs").
#
# Claude Code writes a reply's text to the transcript only when the message
# is complete; this hook fires about every 100 ms while it streams, with the
# newly completed lines (`delta`). Each call's JSON line goes to
# ~/.local/state/wezdeck/claude-stream/<session_id>.jsonl — the first batch
# of a message (index 0) starts the file over — and wezdeck-host shows the
# text the transcript does not hold yet (claude_stream.go).
#
# The hook runs synchronously in the display path, so it is plain sh with
# builtins only: no jq, no subshell, no repo libs. It never fails the hook.

dir="${WEZDECK_CLAUDE_STREAM_DIR:-$HOME/.local/state/wezdeck/claude-stream}"
IFS= read -r line || [ -n "$line" ] || exit 0

id=${line#*\"session_id\":\"}
id=${id%%\"*}
case "$id" in
  '' | *[!A-Za-z0-9-]*) exit 0 ;;
esac

[ -d "$dir" ] || mkdir -p "$dir" 2>/dev/null || exit 0
case "$line" in
  *'"index":0,'*) printf '%s\n' "$line" >"$dir/$id.jsonl" ;;
  *) printf '%s\n' "$line" >>"$dir/$id.jsonl" ;;
esac
exit 0
