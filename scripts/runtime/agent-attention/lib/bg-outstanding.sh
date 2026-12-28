#!/usr/bin/env bash
# Background-task outstanding set for agent-attention.
#
# Sidecar (Claude / provisional): <attention-dir>/bg-sidecar/<session_id>.json
#   { "tasks": { "<id>": { "type":"shell", "summary":"…", "ts": <ms> } } }
#
# Collect merges provider Stop payloads (Grok backgroundTasks) with the
# sidecar, then filters by WEZTERM_ATTENTION_BG_TYPES (default: shell).
#
# Sourced by emit.sh. Requires attention-state-lib.sh already loaded
# (for attention_state_path / attention_state_now_ms).

set -u

# bg_bump_alive_entries refreshes a still-outstanding entry's ts so the 30-min
# TTL prune keeps it. It runs on every hook fire of every session, so only
# re-stamp when something else changed or the ts is older than this (ms);
# otherwise each tool call rewrote the 9p state file just to move ts.
# Finished-or-running verdict for task output files (marker, else whether a
# process still holds the file): see the script's header.
BG_TASK_OUTPUTS_PY="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)/bg_task_outputs.py"

BG_BUMP_MIN_MS="${WEZTERM_ATTENTION_BG_BUMP_MIN_MS:-60000}"
[[ "$BG_BUMP_MIN_MS" =~ ^[0-9]+$ ]] || BG_BUMP_MIN_MS=60000

bg_attention_dir() {
  local state_path
  state_path="$(attention_state_path)"
  printf '%s' "${state_path%/*}"
}

bg_sidecar_dir() {
  printf '%s/bg-sidecar' "$(bg_attention_dir)"
}

bg_sidecar_path() {
  local session_id="$1"
  # Sanitize path segment: session ids are UUIDs / pane:N; reject slashes.
  case "$session_id" in
    ''|*/*|*..*) printf ''; return 1 ;;
  esac
  printf '%s/%s.json' "$(bg_sidecar_dir)" "$session_id"
}

bg_types_allow() {
  # Comma/space separated. Default shell only. The trailing newline matters:
  # `read` drops an unterminated last line, which kept every type (so the
  # whole sidecar) disallowed until 2026-12-11.
  local raw="${WEZTERM_ATTENTION_BG_TYPES:-shell}"
  printf '%s\n' "$raw" | tr ', ' '\n\n' | tr '[:upper:]' '[:lower:]' \
    | sed '/^$/d'
}

bg_type_allowed() {
  local t="$1" allowed
  t="$(printf '%s' "$t" | tr '[:upper:]' '[:lower:]')"
  [[ -z "$t" ]] && t="shell"
  while IFS= read -r allowed; do
    [[ "$allowed" == "$t" ]] && return 0
  done < <(bg_types_allow)
  return 1
}

bg_sidecar_read() {
  local session_id="$1" path
  path="$(bg_sidecar_path "$session_id")" || { printf '%s' '{"tasks":{}}'; return 0; }
  if [[ -f "$path" ]] && command -v jq >/dev/null 2>&1; then
    if jq -e . "$path" >/dev/null 2>&1; then
      jq -c '{tasks:(.tasks // {})}' "$path" 2>/dev/null || printf '%s' '{"tasks":{}}'
      return 0
    fi
  fi
  printf '%s' '{"tasks":{}}'
}

bg_sidecar_write() {
  local session_id="$1" payload="$2" path dir tmp
  path="$(bg_sidecar_path "$session_id")" || return 1
  [[ -n "$payload" ]] || return 1
  dir="$(dirname "$path")"
  mkdir -p "$dir"
  tmp="${path}.tmp.$$"
  printf '%s\n' "$payload" >"$tmp"
  mv "$tmp" "$path"
}

# bg_sidecar_add <session_id> <task_id> [type] [summary]
bg_sidecar_add() {
  local session_id="$1" task_id="$2" typ="${3:-shell}" summary="${4:-}"
  local now current next
  # Non-zero when nothing was recorded, so callers do not log an open.
  [[ -n "$session_id" && -n "$task_id" ]] || return 1
  command -v jq >/dev/null 2>&1 || return 1
  bg_type_allowed "$typ" || return 1
  now="$(attention_state_now_ms)"
  current="$(bg_sidecar_read "$session_id")"
  next="$(jq -c --arg id "$task_id" --arg typ "$typ" --arg sum "$summary" \
    --argjson ts "$now" '
      .tasks[$id] = {
        type: $typ,
        summary: $sum,
        ts: $ts
      }
    ' <<<"$current")" || return 1
  bg_sidecar_write "$session_id" "$next"
}

bg_sidecar_remove_ids() {
  local session_id="$1"
  shift
  local current next id
  [[ -n "$session_id" ]] || return 0
  command -v jq >/dev/null 2>&1 || return 0
  current="$(bg_sidecar_read "$session_id")"
  next="$current"
  for id in "$@"; do
    [[ -n "$id" ]] || continue
    next="$(jq -c --arg id "$id" 'del(.tasks[$id])' <<<"$next")" || return 0
  done
  bg_sidecar_write "$session_id" "$next" || true
}

bg_sidecar_clear() {
  local session_id="$1" path
  path="$(bg_sidecar_path "$session_id")" || return 0
  rm -f "$path" 2>/dev/null || true
}

# Find Claude tasks dir for a session. Claude lays these out as
# <root>/claude-<uid>/<project-slug>/<session_id>/tasks, so glob that exact
# shape: cost scales with project count. The old `find /tmp -maxdepth 6`
# walked every entry under /tmp (~66k on a busy box, 20-100 ms) and ran up
# to 3x per hook fire on the synchronous PreToolUse/PostToolUse path.
# WEZTERM_ATTENTION_CLAUDE_TASKS_ROOT overrides <root> (test hook).
bg_claude_tasks_dir() {
  local session_id="$1" root d
  [[ -n "$session_id" ]] || return 1
  # Session ids are uuids; refuse path separators / glob metacharacters.
  [[ "$session_id" == */* || "$session_id" == *[*?[]* ]] && return 1
  root="${WEZTERM_ATTENTION_CLAUDE_TASKS_ROOT:-/tmp}"
  for d in "$root"/claude-*/*/"$session_id"/tasks; do
    [[ -d "$d" ]] || continue
    printf '%s' "$d"
    return 0
  done
  return 1
}

# Session ids one Claude process has held: <session_id> first, then the
# ids it had before (~/.claude/sessions/<pid>.json formerNames[].sessionId).
# /clear rotates the id, but the process keeps writing task output under the
# id it started with — reconcile looking only at the current id found no
# output, kept every finished task, and a session showed 后台 41 个仍在运行
# with none running (2026-12-11).
# formerNames is there only when the name changed too; without it the filter
# finds an output by task id (bg_task_outputs.py).
# WEZTERM_ATTENTION_CLAUDE_SESSIONS_DIR overrides the sessions dir (tests).
bg_claude_session_ids() {
  local session_id="$1" dir f
  [[ -n "$session_id" ]] || return 1
  printf '%s\n' "$session_id"
  command -v jq >/dev/null 2>&1 || return 0
  dir="${WEZTERM_ATTENTION_CLAUDE_SESSIONS_DIR:-$HOME/.claude/sessions}"
  [[ -d "$dir" ]] || return 0
  while IFS= read -r f; do
    [[ -n "$f" ]] || continue
    # only the process whose current id this is: another that merely lists
    # it as former has moved on to its own tasks
    jq -r --arg sid "$session_id" '
      select((.sessionId // .session_id) == $sid)
      | (.formerNames // [])[] | .sessionId // empty
    ' "$f" 2>/dev/null || true
  done < <(grep -lF -- "\"$session_id\"" "$dir"/*.json 2>/dev/null || true)
}

# Every tasks dir of the session's process (bg_claude_session_ids), one per
# line, the current id's first; non-zero when there is none.
bg_claude_tasks_dirs() {
  local session_id="$1" sid d found=1
  [[ -n "$session_id" ]] || return 1
  while IFS= read -r sid; do
    [[ -n "$sid" ]] || continue
    d="$(bg_claude_tasks_dir "$sid" 2>/dev/null)" || continue
    printf '%s\n' "$d"
    found=0
  done < <(bg_claude_session_ids "$session_id" | awk '!seen[$0]++')
  return "$found"
}

# bg_tasks_dirs_into <session_id>: fill the caller's tasks_dirs array
# (bash 3.2 has no mapfile).
bg_tasks_dirs_into() {
  local d
  tasks_dirs=()
  while IFS= read -r d; do
    [[ -n "$d" ]] && tasks_dirs+=("$d")
  done < <(bg_claude_tasks_dirs "$1" 2>/dev/null || true)
}

# True when Claude task output text shows a terminal harness marker.
# Claude uses both "[exited with code N]" and "[killed]" (Ctrl+C / TaskStop).
bg_task_output_is_finished() {
  local data="$1"
  [[ "$data" == *"[exited with code"* ]] && return 0
  # Match a line that is exactly [killed] (allow trailing whitespace).
  printf '%s\n' "$data" | grep -qE '^\[killed\][[:space:]]*$' && return 0
  return 1
}

# Drop sidecar tasks whose Claude output is finished (exit/killed marker, or
# nobody holds it) or is a subagent symlink. Keeps missing outputs (not
# created yet). Returns remaining tasks JSON array.
bg_reconcile_claude_sidecar() {
  local session_id="$1"
  local listed kept
  local -a removed=() tasks_dirs=()
  command -v jq >/dev/null 2>&1 || { bg_sidecar_list_json "$session_id"; return 0; }
  listed="$(bg_sidecar_list_json "$session_id")"
  [[ "$listed" != '[]' ]] || { printf '%s' '[]'; return 0; }
  bg_tasks_dirs_into "$session_id"
  kept="$(ENTRY_JSON="$listed" python3 "$BG_TASK_OUTPUTS_PY" filter ${tasks_dirs[@]+"${tasks_dirs[@]}"} 2>/dev/null)" \
    || kept="$listed"
  local id
  while IFS= read -r id; do
    [[ -n "$id" ]] && removed+=("$id")
  done < <(jq -rn --argjson a "$listed" --argjson k "$kept" \
    '($k | map(.id)) as $keep | $a[] | .id | select(. as $id | $keep | index($id) | not)' \
    2>/dev/null || true)
  if [[ ${#removed[@]} -gt 0 ]]; then
    bg_sidecar_remove_ids "$session_id" "${removed[@]}"
  fi
  bg_sidecar_list_json "$session_id"
}

bg_sidecar_list_json() {
  local session_id="$1"
  command -v jq >/dev/null 2>&1 || { printf '%s' '[]'; return 0; }
  bg_sidecar_read "$session_id" | jq -c '
    [(.tasks // {}) | to_entries[] | {
      id: .key,
      type: (.value.type // "shell"),
      summary: (.value.summary // "")
    }]
  ' 2>/dev/null || printf '%s' '[]'
}

# Parse Grok/Claude-compat Stop backgroundTasks into normalized array JSON.
bg_parse_stop_tasks_json() {
  local stdin_json="${1:-}"
  if [[ -z "$stdin_json" ]] || ! command -v jq >/dev/null 2>&1; then
    printf '%s' '[]'
    return 0
  fi
  printf '%s' "$stdin_json" | jq -c '
    def arr: if . == null then [] elif type == "array" then . else [] end;
    [((.backgroundTasks // .background_tasks // null) | arr)[]
      | {
          id: (.id // .taskId // .task_id // ""),
          type: ((.type // .taskType // "shell") | ascii_downcase),
          summary: (
            .command // .description // .summary // ""
            | tostring | .[0:120]
          )
        }
      | select(.id != "")
    ]
  ' 2>/dev/null || printf '%s' '[]'
}

# Merge sidecar + stop payload, filter by allowed types → JSON array.
# Usage: bg_collect_outstanding <session_id> [stdin_json]
bg_collect_outstanding() {
  local session_id="$1" stdin_json="${2:-}"
  local from_side from_stop
  command -v jq >/dev/null 2>&1 || { printf '%s' '[]'; return 0; }

  # Reconcile Claude outputs before merge.
  from_side="$(bg_reconcile_claude_sidecar "$session_id")"
  from_stop="$(bg_parse_stop_tasks_json "$stdin_json")"

  local allow_json
  allow_json="$(bg_types_allow | jq -R . | jq -s -c .)"

  jq -c -n --argjson side "$from_side" --argjson stop "$from_stop" \
    --argjson allow "$allow_json" '
      def ok($t):
        (($t // "shell") | ascii_downcase) as $x
        | ($allow | index($x)) != null;
      ([ $side[] | select(ok(.type)) ]
       + [ $stop[] | select(ok(.type)) ])
      | unique_by(.id)
    ' 2>/dev/null || printf '%s' '[]'
}

# Try to open a bg account from a Pre/PostToolUse payload (Bash).
# Returns 0 if an id was added.
bg_track_from_tool_payload() {
  local session_id="$1" stdin_json="${2:-}"
  [[ -n "$session_id" && -n "$stdin_json" ]] || return 1
  command -v jq >/dev/null 2>&1 || return 1

  local meta
  meta="$(printf '%s' "$stdin_json" | jq -c '
    def tool:
      (.tool_name // .toolName // .tool.name // "");
    def input:
      (.tool_input // .toolInput // .input // {});
    def result:
      (.tool_result // .toolResult // .tool_response // {});
    (tool | ascii_downcase) as $tn
    | (input) as $in
    | (result) as $res
    | {
        is_bash: ($tn == "bash" or $tn == "run_terminal_command"),
        task_id: (
          $res.backgroundTaskId // $res.background_task_id
          // $res.taskId // $res.task_id
          // $in.backgroundTaskId // ""
          | tostring
        ),
        summary: (
          $in.command // $in.description // ""
          | tostring | .[0:120]
        )
      }
  ' 2>/dev/null || true)"

  [[ -n "$meta" ]] || return 1

  local is_bash task_id summary
  is_bash="$(jq -r '.is_bash' <<<"$meta")"
  task_id="$(jq -r '.task_id // empty' <<<"$meta")"
  summary="$(jq -r '.summary // empty' <<<"$meta")"

  [[ "$is_bash" == "true" ]] || return 1
  # Only the real id (PostToolUse: run_in_background, or backgrounded by the
  # user) is recorded. PreToolUse knows run_in_background but no id; the
  # provisional id it used to get had no output file to reconcile against,
  # and nothing ever removed it.
  [[ -n "$task_id" ]] || return 1
  bg_sidecar_add "$session_id" "$task_id" "shell" "$summary"
}

# Build a short reason line from outstanding JSON array.
bg_reason_from_outstanding() {
  local outstanding_json="${1:-[]}"
  command -v jq >/dev/null 2>&1 || { printf '%s' 'bg·shell'; return 0; }
  jq -r '
    if (type != "array") or (length == 0) then "bg·shell"
    else
      (.[0].type // "shell") as $t
      | (.[0].summary // .[0].id // "") as $s
      | if $s == "" then "bg·\($t)"
        else "bg·\($t): \($s)"
        end
      | .[0:120]
    end
  ' <<<"$outstanding_json" 2>/dev/null || printf '%s' 'bg·shell'
}

# Claude session harness status for a session_id: shell|busy|idle|waiting|…
# Empty when no alive ~/.claude/sessions/*.json matches.
bg_claude_session_status() {
  local session_id="$1"
  [[ -n "$session_id" ]] || { printf ''; return 0; }
  python3 - "$session_id" <<'PY' 2>/dev/null || true
import json, glob, os, sys
sid = sys.argv[1]
for path in glob.glob(os.path.expanduser("~/.claude/sessions/*.json")):
    try:
        d = json.load(open(path))
    except Exception:
        continue
    if (d.get("sessionId") or d.get("session_id")) != sid:
        continue
    pid = d.get("pid")
    if not pid:
        continue
    try:
        os.kill(int(pid), 0)  # portable liveness check (no /proc on macOS)
    except PermissionError:
        pass
    except Exception:
        continue
    print(d.get("status") or "")
    break
PY
}

# Scan Claude tasks dir for still-open shell outputs → outstanding JSON array.
bg_live_task_outputs_json() {
  local session_id="$1"
  local -a tasks_dirs=()
  command -v jq >/dev/null 2>&1 || { printf '%s' '[]'; return 0; }
  bg_tasks_dirs_into "$session_id"
  if [[ ${#tasks_dirs[@]} -eq 0 ]]; then
    printf '%s' '[]'
    return 0
  fi
  python3 "$BG_TASK_OUTPUTS_PY" live "${tasks_dirs[@]}" 2>/dev/null || printf '%s' '[]'
}

# Merge sidecar collect + still-live entry.bg.tasks + live task outputs.
# Usage: bg_collect_outstanding_rich <session_id> [stdin_json] [entry_bg_tasks_json]
bg_collect_outstanding_rich() {
  local session_id="$1" stdin_json="${2:-}" entry_tasks="${3:-[]}"
  local from_side from_live
  local -a tasks_dirs=()
  command -v jq >/dev/null 2>&1 || { printf '%s' '[]'; return 0; }
  from_side="$(bg_collect_outstanding "$session_id" "$stdin_json")"
  from_live="$(bg_live_task_outputs_json "$session_id")"
  if [[ -z "$entry_tasks" ]] || ! printf '%s' "$entry_tasks" | jq -e . >/dev/null 2>&1; then
    entry_tasks='[]'
  fi
  bg_tasks_dirs_into "$session_id"
  # Drop entry tasks whose output already finished (exited/killed).
  entry_tasks="$(ENTRY_JSON="$entry_tasks" python3 "$BG_TASK_OUTPUTS_PY" filter ${tasks_dirs[@]+"${tasks_dirs[@]}"} 2>/dev/null \
    || printf '%s' '[]')"
  jq -c -n --argjson side "$from_side" --argjson live "$from_live" \
    --argjson entry "$entry_tasks" '
      ($side + $live + $entry)
      | map({id:(.id//""), type:(.type//"shell"), summary:(.summary//"")})
      | map(select(.id != ""))
      | unique_by(.id)
    ' 2>/dev/null || printf '%s' '[]'
}

# Recover outstanding when sidecar was cleared but Claude still in shell /
# task outputs are still open. Used by Stop gate and bump demote guard.
bg_recover_if_shell_alive() {
  local session_id="$1" entry_tasks="${2:-[]}"
  local st live
  st="$(bg_claude_session_status "$session_id")"
  live="$(bg_live_task_outputs_json "$session_id")"
  if [[ "$st" == "shell" ]]; then
    if [[ "$(jq -r 'length // 0' <<<"$live" 2>/dev/null || echo 0)" -eq 0 ]]; then
      # status=shell but no task files yet — keep a placeholder so Stop
      # does not drop to done while harness says shell.
      live="$(jq -cn --arg sid "$session_id" \
        '[{id:("shell-"+($sid|.[0:8])), type:"shell", summary:"claude status=shell"}]')"
    fi
    # Re-seed sidecar from recovered list so later bumps see them.
    if command -v jq >/dev/null 2>&1; then
      while IFS= read -r row; do
        [[ -n "$row" ]] || continue
        local id typ sum
        id="$(jq -r '.id // empty' <<<"$row")"
        typ="$(jq -r '.type // "shell"' <<<"$row")"
        sum="$(jq -r '.summary // empty' <<<"$row")"
        # the placeholder has no output file to reconcile, so it stays out
        [[ -n "$id" && "$id" != shell-* ]] && bg_sidecar_add "$session_id" "$id" "$typ" "$sum"
      done < <(jq -c '.[]' <<<"$live" 2>/dev/null || true)
    fi
    printf '%s' "$live"
    return 0
  fi
  # Not shell: still return live non-exited outputs if any.
  if [[ "$(jq -r 'length // 0' <<<"$live" 2>/dev/null || echo 0)" -gt 0 ]]; then
    printf '%s' "$live"
    return 0
  fi
  printf '%s' '[]'
}

# Bump ts for bg-running entries. Demote to done only when outstanding is
# empty AND Claude is not status=shell AND no live task outputs remain.
#
# Cross-session forensics: every emit (including foreign panes) may call
# this. Meaningful outcomes (demote / recover / hold_shell) journal with
#   op_detail=bg_bump_*
#   trigger_session_id=<emit session>
#   touched_session_ids=[…]
#   bg_bump_actions=["demote:<sid>",…]
# Pure keep (TTL ts refresh only) still writes state but sets
# AGENT_ATTENTION_AUDIT_SKIP=1 so the journal is not flooded.
bg_bump_alive_entries() {
  local path lock current next now
  local trigger actions_json touched_json detail
  local -a actions=() touched=()
  local n_demote=0 n_recover=0 n_hold=0
  command -v jq >/dev/null 2>&1 || return 0
  path="$(attention_state_path)"
  [[ -f "$path" ]] || return 0
  now="$(attention_state_now_ms)"
  lock="$(attention_state_lock_path)"
  trigger="${AGENT_ATTENTION_TRIGGER_SESSION_ID:-}"
  (
    flock -x 9
    current="$(attention_state_read)"
    next="$current"
    while IFS= read -r sid; do
      [[ -n "$sid" ]] || continue
      entry_tasks="$(jq -c --arg sid "$sid" '
        (.entries[$sid].bg.tasks // [])
      ' <<<"$current" 2>/dev/null || printf '%s' '[]')"
      outstanding="$(bg_collect_outstanding_rich "$sid" "" "$entry_tasks")"
      n="$(jq -r 'length // 0' <<<"${outstanding:-[]}" 2>/dev/null || echo 0)"
      if [[ "${n:-0}" -eq 0 ]]; then
        recovered="$(bg_recover_if_shell_alive "$sid" "$entry_tasks")"
        n="$(jq -r 'length // 0' <<<"${recovered:-[]}" 2>/dev/null || echo 0)"
        if [[ "${n:-0}" -gt 0 ]]; then
          outstanding="$recovered"
          actions+=("recover:${sid}")
          touched+=("$sid")
          n_recover=$((n_recover + 1))
          if declare -F runtime_log_info >/dev/null 2>&1; then
            runtime_log_info attention "bg bump recover shell/live" \
              "session_id=$sid" "bg_count=$n" \
              "trigger_session_id=${trigger:-}" \
              "claude_status=$(bg_claude_session_status "$sid")" 2>/dev/null || true
          fi
        fi
      fi
      if [[ "${n:-0}" -gt 0 ]]; then
        next="$(jq -c --arg sid "$sid" --argjson ts "$now" --argjson tasks "$outstanding" \
          --argjson min "$BG_BUMP_MIN_MS" \
          --arg reason "$(bg_reason_from_outstanding "$outstanding")" '
            if (.entries[$sid] // null) == null then .
            else
              .entries[$sid] as $e
              | ($e
                 | .running_kind = "background"
                 | .status = "running"
                 | .bg = {tasks: $tasks}
                 | .reason = $reason
                 | del(.done_kind)) as $u
              | if $u == $e and ($ts - ($e.ts // 0)) < $min then .
                else .entries[$sid] = ($u | .ts = $ts) end
            end
          ' <<<"$next")" || true
        # Routine keep is silent in runtime.log — foreign Stop was flooding.
        # Journal skip for keep-only is decided after the loop.
        :
      else
        claude_st="$(bg_claude_session_status "$sid")"
        # Hard hold: never demote while Claude still reports shell.
        if [[ "$claude_st" == "shell" ]]; then
          next="$(jq -c --arg sid "$sid" --argjson ts "$now" --argjson min "$BG_BUMP_MIN_MS" '
            if (.entries[$sid] // null) == null then .
            else
              .entries[$sid] as $e
              | ($e
                 | .running_kind = "background"
                 | .status = "running"
                 | .reason = "bg·shell (claude status=shell)"
                 | del(.done_kind)) as $u
              | if $u == $e and ($ts - ($e.ts // 0)) < $min then .
                else .entries[$sid] = ($u | .ts = $ts) end
            end
          ' <<<"$next")" || true
          actions+=("hold_shell:${sid}")
          touched+=("$sid")
          n_hold=$((n_hold + 1))
          if declare -F runtime_log_warn >/dev/null 2>&1; then
            runtime_log_warn attention "bg bump demote skipped" \
              "session_id=$sid" "reason=claude_status_shell" \
              "trigger_session_id=${trigger:-}" \
              "claude_status=$claude_st" 2>/dev/null || true
          fi
          continue
        fi
        next="$(jq -c --arg sid "$sid" --argjson ts "$now" '
            if (.entries[$sid] // null) == null then .
            else
              .entries[$sid].status = "done"
              | .entries[$sid].reason = "bg finished"
              | .entries[$sid].done_kind = "bg_finished"
              | .entries[$sid].ts = $ts
              | del(.entries[$sid].running_kind, .entries[$sid].bg)
            end
          ' <<<"$next")" || true
        bg_sidecar_clear "$sid"
        actions+=("demote:${sid}")
        touched+=("$sid")
        n_demote=$((n_demote + 1))
        if declare -F runtime_log_info >/dev/null 2>&1; then
          runtime_log_info attention "bg bump demoted" \
            "session_id=$sid" "claude_status=${claude_st:-}" \
            "trigger_session_id=${trigger:-}" \
            "done_kind=bg_finished" 2>/dev/null || true
        fi
      fi
    done < <(jq -r '
      (.entries // {}) | to_entries[]
      | select(.value.status == "running" and (.value.running_kind // "") == "background")
      # agy wakes itself when a task ends, and its own Stop settles the entry
      | select((.value.agent_name // "") != "agy")
      | .key
    ' <<<"$current" 2>/dev/null || true)

    # No bg-running rows → nothing to do (avoid rev churn / journal noise).
    if [[ "$next" == "$current" ]]; then
      exit 0
    fi

    actions_json='[]'
    touched_json='[]'
    if [[ ${#actions[@]} -gt 0 ]]; then
      actions_json="$(printf '%s\n' "${actions[@]}" | jq -R . | jq -s -c .)"
    fi
    if [[ ${#touched[@]} -gt 0 ]]; then
      touched_json="$(printf '%s\n' "${touched[@]}" | jq -R . | jq -s -c 'unique')"
    fi

    if [[ "$n_demote" -gt 0 || "$n_recover" -gt 0 || "$n_hold" -gt 0 ]]; then
      if [[ "$n_demote" -gt 0 && "$n_recover" -eq 0 && "$n_hold" -eq 0 ]]; then
        detail="bg_bump_demote"
      elif [[ "$n_recover" -gt 0 && "$n_demote" -eq 0 && "$n_hold" -eq 0 ]]; then
        detail="bg_bump_recover"
      elif [[ "$n_hold" -gt 0 && "$n_demote" -eq 0 && "$n_recover" -eq 0 ]]; then
        detail="bg_bump_hold_shell"
      else
        detail="bg_bump_mixed"
      fi
      export AGENT_ATTENTION_AUDIT_OP=write
      export AGENT_ATTENTION_AUDIT_OP_DETAIL="$detail"
      export AGENT_ATTENTION_AUDIT_TRIGGER_SESSION_ID="${trigger:-}"
      export AGENT_ATTENTION_AUDIT_TOUCHED_SESSION_IDS="$touched_json"
      export AGENT_ATTENTION_AUDIT_BG_BUMP_ACTIONS="$actions_json"
      # Primary session_id: first touched (forensics column); full list in touched_session_ids.
      export AGENT_ATTENTION_AUDIT_SESSION_ID="${touched[0]:-}"
      export AGENT_ATTENTION_AUDIT_PREV_STATUS=running
      if [[ "$n_demote" -gt 0 && "$n_recover" -eq 0 && "$n_hold" -eq 0 ]]; then
        export AGENT_ATTENTION_AUDIT_STATUS=done
        unset AGENT_ATTENTION_RUNNING_KIND || true
      else
        export AGENT_ATTENTION_AUDIT_STATUS=running
        export AGENT_ATTENTION_RUNNING_KIND=background
      fi
      unset AGENT_ATTENTION_AUDIT_SKIP || true
    else
      # Keep-only TTL refresh: write state, skip journal flood.
      export AGENT_ATTENTION_AUDIT_SKIP=1
    fi

    attention_state_write "$next"
    unset AGENT_ATTENTION_AUDIT_SKIP \
      AGENT_ATTENTION_AUDIT_TRIGGER_SESSION_ID \
      AGENT_ATTENTION_AUDIT_TOUCHED_SESSION_IDS \
      AGENT_ATTENTION_AUDIT_BG_BUMP_ACTIONS || true
  ) 9>"$lock"
}

