#!/usr/bin/env bash
# Read-only check of the six-driver debug group against the local entry
# (wezdeck-host local) and tmux. A group is its sessions' shared worktree
# description (session_group_checkout.go); one session per worktree, so the
# six drivers sit in six checkouts.
set -euo pipefail

group=''
repo=''
runtime="${WEZDECK_LOCAL_URL:-http://127.0.0.1:35793}"
socket="${WEZDECK_TMUX_SOCKET:-${TMUX:-}}"
socket="${socket%%,*}"
socket="${socket:-/tmp/tmux-$(id -u)/default}"
while (($#)); do
  case "$1" in
    --group) group="$2"; shift 2 ;;
    --repo) repo="$2"; shift 2 ;;
    --runtime) runtime="$2"; shift 2 ;;
    --socket) socket="$2"; shift 2 ;;
    *) printf 'usage: %s --group NAME [--repo PATH] [--runtime URL] [--socket PATH]\n' "$0" >&2; exit 2 ;;
  esac
done
[[ -n "$group" ]] || {
  printf 'the group name (--group, as shown in the list) is required\n' >&2; exit 2;
}
[[ "$runtime" == http://127.0.0.1:* || "$runtime" == http://localhost:* ]] || {
  printf 'the local entry must be a loopback URL\n' >&2; exit 2;
}

tmp="$(mktemp -d /tmp/wdlive.XXXXXX)"
trap 'rm -rf -- "$tmp"' EXIT
curl -fsS --max-time 8 "$runtime/api/v1/remote/agent.profiles" > "$tmp/profiles.json"
curl -fsS --max-time 8 "$runtime/api/v1/remote/sessions" > "$tmp/sessions.json"
jq -e '.ok == true and (.profiles | type == "array")' "$tmp/profiles.json" >/dev/null
jq -e '.ok == true and (.sessions | type == "array")' "$tmp/sessions.json" >/dev/null
in_group='.worktree_description == $g and ($r == "" or .repo_root == $r)'
members="$(jq -c --arg g "$group" --arg r "$repo" "[.sessions[] | select($in_group)]" "$tmp/sessions.json")"
group_count="$(jq length <<< "$members")"
group_name="$group"
# six members, each in its own checkout
group_consistent="$(jq 'length == 6 and ([.[].worktree] | unique | length) == 6' <<< "$members")"

profiles=(agy claude claude_kimi claude_sub2api codex grok)
for profile in "${profiles[@]}"; do
  rows="$(jq -c --arg p "$profile" '[.[] | select(.agent_profile == $p)]' <<< "$members")"
  worktree="$(jq -r '.[0].worktree // ""' <<< "$rows")"
  registered="$(jq --arg p "$profile" '[.profiles[] | select(.id == $p)] | length' "$tmp/profiles.json")"
  count="$(jq length <<< "$rows")"
  id="$(jq -r '.[0].id // ""' <<< "$rows")"
  pane="$(jq -r '.[0].tmux_pane // ""' <<< "$rows")"
  command=''
  path=''
  if [[ "$pane" =~ ^%[0-9]+$ ]]; then
    actual="$(tmux -S "$socket" display-message -p -t "$pane" \
      '#{pane_current_command}|#{pane_current_path}' 2>/dev/null || true)"
    command="${actual%%|*}"
    path="${actual#*|}"
  fi
  case "$profile" in
    agy) expected=agy ;;
    codex) expected=codex ;;
    grok) expected='grok|python3' ;;
    *) expected=claude ;;
  esac
  ok=false
  if ((registered == 1 && count == 1)) && [[ -n "$id" && -n "$worktree" && "$path" == "$worktree" ]] &&
    [[ "$command" =~ ^($expected)$ ]]; then
    ok=true
  fi
  jq -nc --arg profile "$profile" --arg id "$id" --arg pane "$pane" \
    --arg command "$command" --arg path "$path" --arg worktree "$worktree" --argjson registered "$registered" \
    --argjson count "$count" --argjson ok "$ok" \
    '{profile:$profile,ok:$ok,registered:$registered,session_count:$count,id:$id,pane:$pane,command:$command,worktree:$worktree,path:$path}' \
    >> "$tmp/rows.ndjson"
done
jq -s --arg group_name "$group_name" \
  --argjson group_count "$group_count" --argjson group_consistent "$group_consistent" '
  {group_name:$group_name,group_count:$group_count,
   group_consistent:$group_consistent,checks:.,unique_ids:([.[].id]|unique|length),
   unique_panes:([.[].pane]|unique|length)}
  | .ok = (all(.checks[];.ok) and .group_consistent and .unique_ids == 6 and .unique_panes == 6)
' "$tmp/rows.ndjson"
jq -se --argjson group_consistent "$group_consistent" '
  $group_consistent and all(.[];.ok) and ([.[].id]|unique|length) == 6 and ([.[].pane]|unique|length) == 6
' \
  "$tmp/rows.ndjson" >/dev/null
