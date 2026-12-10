#!/usr/bin/env bash
# Turn start, context compaction and /clear in attention.json
# (docs/remote-sessions.md "Turn progress"): the phone shows "运行中… 4m 39s" and "正在压缩上下文… 36s"
# from these fields instead of reading the TUI's screen. Sourced by
# attention-state-lib.sh (the jq defs) and emit.sh (the shell functions);
# kept out of those two, which are over their line budget.
#
# Fields on an entry:
#   turn_started    ms, while running / waiting: when this turn began
#   running_kind    "compacting" while a compaction runs (or "background")
#   compact_started ms, while compacting
#   compact_from    status before the compaction (where `compacted` returns)
#   compact_done    {ts, reason} of the done it started from: going back
#                   restores them, so the 收件箱 does not see a new finish
#                   (its done event time is ts) and no 已完成 push goes out
#   compact_bg      the background tasks ({tasks}) a bg-running entry had when
#                   it started compacting: an idle compaction while a shell
#                   runs must come back to bg-running, not to a plain turn

# jq, appended to the upsert's entry object:
#   + turn_fields($prev; $st; $rk; $ts; $sid; $interrupt)
# A compaction keeps when it started and where it came from while it lasts.
# turn_started is kept through running / waiting of the same turn (queued
# prompts, permission prompts); a turn after done, after a background-only
# stretch or with no entry starts now; done drops it. A user prompt after a
# confirmed interrupt starts a new turn even when the Stop hook was missed.
# turn_on_running($ts): the waiting / done → running flip
# (transition_to_running): a waiting turn goes on, a done one starts again.
# shellcheck disable=SC2034 # read by attention-state-lib.sh
__ATTENTION_TURN_DEF='
def turn_fields($prev; $st; $rk; $ts; $sid; $interrupt):
  (if ($st == "running") and ($rk == "compacting")
   then (if ($prev.running_kind // "") == "compacting"
         then {running_kind: "compacting",
               compact_started: $prev.compact_started,
               compact_from: ($prev.compact_from // "")}
              + (if $prev.compact_bg != null then {compact_bg: $prev.compact_bg} else {} end)
              + (if $prev.compact_done != null then {compact_done: $prev.compact_done} else {} end)
         else {running_kind: "compacting",
               compact_started: $ts,
               compact_from: ($prev.status // "")}
              + (if ($prev.running_kind // "") == "background"
                 then {compact_bg: ($prev.bg // {tasks: []})} else {} end)
              + (if ($prev.status // "") == "done"
                 then {compact_done: {ts: $prev.ts, reason: ($prev.reason // "")}} else {} end)
         end)
   elif ($st == "done") and (($prev.running_kind // "") == "compacting")
        and ($prev.compact_done != null)
   then {ts: $prev.compact_done.ts, reason: $prev.compact_done.reason}
   else {} end)
  + (if ($st == "running" or $st == "waiting") and ($rk != "background")
     then {turn_started:
            (if (($prev.status // "") == "running" or ($prev.status // "") == "waiting")
                and (($prev.running_kind // "") != "background")
                and ($prev.turn_started != null)
                and ($interrupt != ($sid + "/" + ($prev.turn_started | tostring)))
             then $prev.turn_started else $ts end)}
     else {} end);
def turn_on_running($ts):
  .turn_started = (if .status == "waiting" then (.turn_started // $ts) else $ts end);
'

# emit.sh: only a submitted prompt can supersede a confirmed interruption.
# Agy has no UserPromptSubmit; its PreInvocation is the first hook of the
# next prompt (an interrupted turn makes no more model calls), so it counts.
attention_prompt_interrupt_marker() {
  if [[ "$status" == "running" &&
        ( "$raw_event" == "UserPromptSubmit" || "$raw_event" == "PreInvocation" ) &&
        -n "$tmux_socket" && -n "$tmux_pane" ]]; then
    tmux -S "$tmux_socket" display-message -p -t "$tmux_pane" \
      -F '#{@wezdeck_interrupted_turn}' 2>/dev/null || true
  fi
}

# emit.sh: Claude PreCompact → `compacting`, SessionStart source=compact →
# `compacted`. compacting = running with running_kind=compacting (the upsert
# records compact_started / compact_from). compacted goes back by
# compact_from: an auto compaction mid-turn stays running (the turn goes
# on), a manual /compact after a finished turn returns to done, one with no
# entry before clears again; without a matching compacting it is a no-op.
# One that began bg-running (compact_bg: an idle compaction while a shell
# runs, no turn and so no Stop to follow) goes back through the Stop gate
# as `done`: still-open tasks keep it bg-running, finished ones end it.
# Reads / sets emit.sh's globals: status, session_id, entry_ts_ms.
attention_compaction_translate() {
  [[ "$status" == "compacting" || "$status" == "compacted" ]] || return 0
  local rk="" from="" from_bg="" cur_status="" trigger=""
  if [[ -f "$(attention_state_path)" ]]; then
    IFS=$'\x1f' read -r rk from from_bg cur_status < <(jq -r --arg sid "$session_id" \
      '.entries[$sid] // {} | [.running_kind, .compact_from, (if .compact_bg != null then "1" else "" end), .status]
       | map(. // "" | tostring) | join("\u001f")' \
      "$(attention_state_path)" 2>/dev/null || true) || true
  fi
  if [[ "$status" == "compacting" && "$cur_status" == "done" ]]; then
    trigger="$(printf '%s' "${stdin_payload:-}" | jq -r '.trigger // empty' 2>/dev/null || true)"
    # Claude compacting a finished session on its own while idle: it is not
    # working again, so no 进行中 row. A manual /compact still shows (the
    # user asked for it) and goes back to the same done via compact_done.
    if [[ "$trigger" == "auto" ]]; then
      runtime_log_info attention "compaction skipped" \
        "session_id=${session_id:-}" "from=done" "trigger=auto" \
        "entry_ts_ms=${entry_ts_ms:-}" 2>/dev/null || true
      exit 0
    fi
  fi
  if [[ "$status" == "compacting" ]]; then
    status="running"
    export AGENT_ATTENTION_RUNNING_KIND=compacting
  else
    [[ "$rk" == "compacting" ]] || exit 0
    unset AGENT_ATTENTION_RUNNING_KIND || true
    case "$from" in
      running) [[ -n "$from_bg" ]] && status="done" || status="running" ;;
      waiting) status="running" ;;
      done) status="done" ;;
      *) status="cleared" ;;
    esac
  fi
  runtime_log_info attention "compaction ${status}" \
    "session_id=${session_id:-}" "from=${from:-}" "from_bg=${from_bg:-0}" \
    "running_kind=${AGENT_ATTENTION_RUNNING_KIND:-}" \
    "entry_ts_ms=${entry_ts_ms:-}" 2>/dev/null || true
}

# emit.sh resolved (a tool call) while running_kind is background or
# compacting: background → turn-running is a new turn (it starts now); after
# an auto compaction the compaction is over and the turn goes on
# (SessionStart compact may come later). Returns 0 when it promoted.
attention_promote_to_turn() {
  local session_id="$1" rk="$2" raw_event="${3:-}"
  [[ "$rk" == "background" || "$rk" == "compacting" ]] || return 1
  local ts cur next
  ts="$(attention_state_now_ms)"
  (
    flock -x 9
    cur="$(attention_state_read)"
    next="$(jq -c --arg sid "$session_id" --argjson ts "$ts" '
      if (.entries[$sid] // null) == null then .
      else
        (if (.entries[$sid].running_kind // "") == "background"
         then .entries[$sid].turn_started = $ts else . end)
        | .entries[$sid].status = "running"
        | .entries[$sid].ts = $ts
        | .entries[$sid].reason = "running…"
        | del(.entries[$sid].running_kind, .entries[$sid].bg,
              .entries[$sid].compact_started, .entries[$sid].compact_from,
              .entries[$sid].compact_bg, .entries[$sid].compact_done)
      end
    ' <<<"$cur")"
    attention_audit_prepare "upsert" "running" "running" "bg_promote" 0
    attention_state_write "$next"
  ) 9>"$(attention_state_lock_path)"
  if [[ "$rk" == "background" ]]; then
    runtime_log_info attention "bg-running promoted to turn-running" \
      "session_id=$session_id" "raw_event=$raw_event" \
      "entry_ts_ms=${entry_ts_ms:-}" 2>/dev/null || true
  else
    runtime_log_info attention "compaction ended by a tool call" \
      "session_id=$session_id" "raw_event=$raw_event" \
      "entry_ts_ms=${entry_ts_ms:-}" 2>/dev/null || true
  fi
  return 0
}

# emit.sh pane-evict (SessionStart: /clear, /new, /resume): the prior
# tenant of this pane was just archived into recent[]; mark it cleared_to
# the current id so the relay lists that session before its first prompt
# makes an entry, and answers the previous id with replaced_by. A pane pin
# alone cannot say this: it is also set at launch and goes stale after
# /resume.
#
# Resume/load must overwrite an earlier cleared_to (e.g. A→B from /new,
# then /resume A): keep pointing every other row on the pane at the
# current id, drop cleared_to on the current id itself, and leave a
# stub for any phantom id that only existed as someone's cleared_to so
# a web page still on that URL gets replaced_by.
attention_mark_cleared() {
  local socket="$1" pane="$2" new_sid="$3" fallback_from="${4:-}" fallback_session="${5:-}"
  [[ -n "$pane" && -n "$new_sid" ]] || return 0
  (
    flock -x 9
    local cur next now
    cur="$(attention_state_read)"
    now="$(attention_state_now_ms)"
    next="$(jq -c --arg tsk "$socket" --arg tp "$pane" --arg sid "$new_sid" \
      --arg from "$fallback_from" --arg tses "$fallback_session" --argjson now "$now" '
      (.recent // []) as $recent
      | ($recent
          | map(select(
              (.tmux_pane // "") == $tp and (.tmux_socket // "") == $tsk
              and (.cleared_to // "") != "" and (.cleared_to // "") != $sid
            ) | .cleared_to)
          | unique) as $phantoms
      | ($recent | map(.session_id // "") | unique) as $known
      | ($recent | any((.tmux_pane // "") == $tp and (.tmux_socket // "") == $tsk)) as $has_pane
      | if (.entries[$sid] | type) == "object" then .entries[$sid] |= del(.restart_pending) else . end
      | .recent = (
          ($recent | map(
            if (.tmux_pane // "") != $tp or (.tmux_socket // "") != $tsk then .
            elif (.session_id // "") == $sid then del(.cleared_to)
            else . + {cleared_to: $sid}
            end
          ))
          + (if ($has_pane | not) and $from != "" and $from != $sid then [{
                session_id: $from,
                tmux_socket: $tsk,
                tmux_session: $tses,
                tmux_pane: $tp,
                last_status: "idle",
                archived_ts: $now,
                cleared_to: $sid
              }] else [] end)
          + ($phantoms
              | map(select(. as $p | ($known | index($p) | not)))
              | map({
                  session_id: .,
                  tmux_socket: $tsk,
                  tmux_pane: $tp,
                  last_status: "idle",
                  archived_ts: $now,
                  cleared_to: $sid
                }))
        )
    ' <<<"$cur")" || return 0
    attention_state_write "$next"
  ) 9>"$(attention_state_lock_path)"
}

# Restart markers live outside the large attention state library.
# shellcheck disable=SC1091
. "$__ATTENTION_STATE_LIB_DIR/attention-restart-lib.sh"
