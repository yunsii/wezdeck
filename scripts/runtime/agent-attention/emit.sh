#!/usr/bin/env bash
# Provider-agnostic agent attention emitter. Writes the current agent's state
# into the shared attention state file consumed by Web and relay.
#
# Usage:
#   emit.sh --provider codex --session-id <id> --reason <text> running
#   emit.sh running                  # backwards-compatible shorthand
#
# Adapters normalize provider hook payloads before invoking this script. For
# backwards compatibility, this script still accepts a raw Claude-like JSON
# payload on stdin and extracts .session_id / .message / .stop_reason / .prompt.
#
# Fails open (two layers):
#   1) Agent CLI ignores non-zero hook exit (Claude/Grok: "hook failed,
#      ignored") — the turn continues even if we abort.
#   2) This script itself must not nounset-abort on optional sticky fields
#      (`prompt_summary`, etc.): initialize every variable used under
#      `set -u`, and soft-fail state steps with `|| true` so a status
#      miss never becomes a hard exit. Product gates (waiting whitelist,
#      tmux race, AGENT_ATTENTION_SKIP) are intentional early exits 0.

set -u

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
repo_root="$(cd "$script_dir/../../.." && pwd)"

# shellcheck disable=SC1091
. "$repo_root/scripts/runtime/attention-state-lib.sh"
# shellcheck disable=SC1091
. "$repo_root/scripts/runtime/agent-attention/lib/bg-outstanding.sh"
# shellcheck disable=SC1091
. "$repo_root/scripts/runtime/agent-attention/lib/tmux-coords.sh"
# shellcheck disable=SC1091
. "$repo_root/scripts/runtime/agent-attention/lib/claude-api-error.sh"
# shellcheck disable=SC1091
. "$repo_root/scripts/runtime/runtime-log-lib.sh"
WEZTERM_RUNTIME_LOG_SOURCE="agent-attention-emit.sh"

provider="${AGENT_ATTENTION_PROVIDER:-unknown}"
session_id="${AGENT_ATTENTION_SESSION_ID:-}"
reason_override="${AGENT_ATTENTION_REASON:-}"
notification_type="${AGENT_ATTENTION_NOTIFICATION_TYPE:-}"
raw_event="${AGENT_ATTENTION_RAW_EVENT:-}"
# Sticky Alt+/ body (UserPromptSubmit first line). Separate from `reason`,
# which Stop/waiting overwrite. Always initialized — emit runs under `set -u`.
prompt_summary="${AGENT_ATTENTION_PROMPT_SUMMARY:-}"
status=""

# Leave a runtime.log breadcrumb when the hook exits non-zero (nounset under
# `set -u`, explicit abort, etc.). Claude/Grok only show "hook failed,
# ignored" — without this, badge misses are invisible in runtime.log.
# Use EXIT (not ERR): this script is fail-open without `set -e`; an ERR
# trap that exits would turn soft `cmd || true` neighbors into hard kills.
# Trap body must use ${…:-} so a second nounset cannot recurse.
_attention_abort_logged=0
_attention_emit_on_exit() {
  local rc=$?
  (( rc == 0 )) && return 0
  (( _attention_abort_logged )) && return 0
  _attention_abort_logged=1
  runtime_log_error attention "hook aborted" \
    "exit_code=${rc}" \
    "status=${status:-}" \
    "provider=${provider:-}" \
    "session_id=${session_id:-}" \
    "raw_event=${raw_event:-}" \
    "wezterm_pane=${WEZTERM_PANE:-}" \
    "tmux_pane=${TMUX_PANE:-}" \
    2>/dev/null || true
}
trap '_attention_emit_on_exit' EXIT

# Unit-test hook: force a logged abort after init (see test_agent_attention_adapters).
if [[ "${AGENT_ATTENTION_FORCE_ABORT:-0}" == "1" ]]; then
  exit 1
fi

while [[ $# -gt 0 ]]; do
  case "$1" in
    --provider)
      provider="${2:-unknown}"; shift 2 ;;
    --provider=*)
      provider="${1#*=}"; shift ;;
    --session-id)
      session_id="${2:-}"; shift 2 ;;
    --session-id=*)
      session_id="${1#*=}"; shift ;;
    --reason)
      reason_override="${2:-}"; shift 2 ;;
    --reason=*)
      reason_override="${1#*=}"; shift ;;
    --notification-type|--wait-kind)
      notification_type="${2:-}"; shift 2 ;;
    --notification-type=*|--wait-kind=*)
      notification_type="${1#*=}"; shift ;;
    --raw-event)
      raw_event="${2:-}"; shift 2 ;;
    --raw-event=*)
      raw_event="${1#*=}"; shift ;;
    --)
      shift; break ;;
    -*)
      exit 0 ;;
    *)
      break ;;
  esac
done

status="${1:-}"
if [[ -z "$status" ]]; then
  exit 0
fi

# Delegated / non-interactive agents must not inflate the human attention
# badge (Alt+/ · right-status ●/▲). Covers: tickets workers,
# OpenClaw C3 ACP backends, adversarial-review / brainstorm headless, CI.
#
# Spawner should set AGENT_ATTENTION_SKIP=1 (preferred). Also honor aliases
# and OpenClaw ACP markers so a regenerated wrapper that only sets OPENCLAW_ACP
# still skips.
_attention_skip_val="${AGENT_ATTENTION_SKIP:-${WEZTERM_ATTENTION_SKIP:-${TICKET_HEADLESS:-${OPENCLAW_ACP:-0}}}}"
case "${_attention_skip_val}" in
  1|true|TRUE|yes|YES)
    runtime_log_info attention "hook skipped: AGENT_ATTENTION_SKIP" \
      "status=$status" \
      "provider=${AGENT_ATTENTION_PROVIDER:-}" \
      "session_id=${AGENT_ATTENTION_SESSION_ID:-}" \
      "openclaw_acp=${OPENCLAW_ACP:-}" \
      "openclaw_lease=${OPENCLAW_ACPX_LEASE_ID:-}" 2>/dev/null || true
    exit 0
    ;;
esac
# Lease id alone (wrapper may export it without OPENCLAW_ACP=1)
if [[ -n "${OPENCLAW_ACPX_LEASE_ID:-}" ]]; then
  runtime_log_info attention "hook skipped: OPENCLAW_ACPX_LEASE_ID" \
    "status=$status" \
    "session_id=${AGENT_ATTENTION_SESSION_ID:-}" 2>/dev/null || true
  exit 0
fi
unset _attention_skip_val

# Earliest possible timestamp inside the hook. Pairs with emit-side
# `elapsed_ms` and the wezterm-side `tick received` log to attribute the
# wallclock gap between visible UI and rendered status counter.
entry_ts_ms="$(date +%s%3N 2>/dev/null || printf '')"

case "$status" in
  running)    default_reason="running…" ;;
  waiting)    default_reason="input required" ;;
  done)       default_reason="task done" ;;
  cleared)    default_reason="" ;;
  resolved)   default_reason="" ;;
  pane-evict) default_reason="" ;;
  compacting) default_reason="compacting…" ;;
  compacted)  default_reason="" ;;
  *)          exit 0 ;;
esac

reason="$default_reason"
if [[ ! -t 0 ]] && command -v jq >/dev/null 2>&1; then
  stdin_payload="$(cat || true)"
  if [[ -n "$stdin_payload" ]]; then
    if [[ -z "$session_id" ]]; then
      # Claude: session_id; Codex: thread_id/threadId; Grok compat: sessionId.
      session_id="$(printf '%s' "$stdin_payload" \
        | jq -r '.session_id // .sessionId // .thread_id // .threadId // empty' \
          2>/dev/null || true)"
    fi
    # .prompt carries the user's new prompt on UserPromptSubmit. Take the
    # first line and cap it so the Alt+/ overlay label stays readable.
    if [[ -z "$prompt_summary" ]]; then
      prompt_summary="$(printf '%s' "$stdin_payload" \
        | jq -r '(.prompt | if . == null then empty else (split("\n")[0] | .[0:80]) end) // empty' \
          2>/dev/null || true)"
    fi
    if [[ -z "$reason_override" ]]; then
      extracted="$(printf '%s' "$stdin_payload" \
        | jq -r '.message // .stop_reason // .stopReason // .reason // (.prompt | if . == null then empty else (split("\n")[0] | .[0:80]) end) // empty' \
        2>/dev/null || true)"
      if [[ -n "$extracted" ]]; then
        reason="$extracted"
      fi
    fi
    if [[ -z "$notification_type" ]]; then
      notification_type="$(printf '%s' "$stdin_payload" \
        | jq -r '.notification_type // .notificationType // .type // empty' \
          2>/dev/null || true)"
    fi
    if [[ -z "$raw_event" ]]; then
      raw_event="$(printf '%s' "$stdin_payload" \
        | jq -r '.hook_event_name // .hookEventName // .event // empty' \
          2>/dev/null || true)"
    fi
  fi
fi
if [[ -n "$reason_override" ]]; then
  reason="$reason_override"
fi
# Adapter path often puts the UserPromptSubmit first line in --reason and
# does not set prompt_summary; reuse it only while status is running.
if [[ -z "$prompt_summary" && "$status" == "running" \
      && -n "$reason" && "$reason" != "running…" && "$reason" != "running" ]]; then
  prompt_summary="$reason"
fi

# ---------------------------------------------------------------------------
# Waiting gate (Notification path is a strict whitelist)
# ---------------------------------------------------------------------------
# Only permission / elicitation / approval signals may raise ⚠ waiting.
#
# Why whitelist (not blacklist): Grok loads Claude's Notification → waiting
# hook via compat, then fires Notification on *turn_complete* with message
# "Turn complete". Payload is often camelCase and/or leaves notification_type
# empty — the old "ignore only when type ∈ {idle_prompt,auth_success}" logic
# fell through on empty type and overwrote a correct Stop→done with waiting.
#
# Non-Notification waiting paths still work:
#   - Codex PermissionRequest (raw_event=PermissionRequest, type empty)
#   - scripts/dev/test-agent-attention.sh direct `waiting` (no Notification)
#   - manual emit.sh waiting for diagnosis
#
# Grok always-approve: still emits permission_prompt Notifications for every
# tool, then PostToolUse clears them in ~300–900 ms → right-status ▲ flashes.
# Under always-approve there is no human permission UI, so ignore that type
# only. elicitation_dialog / approval_required still raise ⚠ (Ask / real
# approval). Override: WEZTERM_ATTENTION_GROK_ALWAYS_APPROVE=0|1|on|off.
# ---------------------------------------------------------------------------
grok_always_approve_enabled() {
  case "${WEZTERM_ATTENTION_GROK_ALWAYS_APPROVE:-auto}" in
    0|false|no|off) return 1 ;;
    1|true|yes|on) return 0 ;;
  esac
  local file="${HOME:-}/.grok/config.toml"
  [[ -r "$file" ]] || return 1
  local value=""
  value="$(awk '
    /^[[:space:]]*#/ { next }
    /^[[:space:]]*permission_mode[[:space:]]*=/ {
      sub(/^[^=]*=/, "", $0)
      sub(/[[:space:]]+#.*$/, "", $0)
      gsub(/^[[:space:]]+|[[:space:]]+$/, "", $0)
      gsub(/^["'\''"]|["'\''"]$/, "", $0)
      print $0
    }
  ' "$file" 2>/dev/null | tail -n 1)"
  [[ "$value" == "always-approve" ]]
}

if [[ "$status" == "waiting" ]]; then
  # Normalize separators so approval-required / approval_required match.
  ntype="$(printf '%s' "$notification_type" \
    | tr '[:upper:]' '[:lower:]' \
    | tr '-' '_')"
  rev="$(printf '%s' "$raw_event" | tr '[:upper:]' '[:lower:]')"
  reason_lc="$(printf '%s' "$reason" | tr '[:upper:]' '[:lower:]')"

  is_notification_path=0
  case "$rev" in
    notification|notification_*) is_notification_path=1 ;;
  esac
  # Any explicit notification_type means we are on the Notification path
  # (Claude always sets it; Grok may set turn_complete / approval_required).
  [[ -n "$ntype" ]] && is_notification_path=1

  allow_waiting=0
  ignore_gate=""
  if (( is_notification_path == 1 )); then
    case "$ntype" in
      permission_prompt|elicitation_dialog|approval_required)
        allow_waiting=1
        ;;
    esac
    # Grok + always-approve: permission_prompt is noise (no human gate).
    # Keep elicitation_dialog / approval_required — those still need the user.
    if [[ "$allow_waiting" -eq 1 && "$ntype" == "permission_prompt" \
          && "$provider" == "grok" ]] && grok_always_approve_enabled; then
      allow_waiting=0
      ignore_gate="grok_always_approve_permission"
    fi
  else
    # Direct / Codex / diagnostic waiting: allow unless reason is clearly a
    # completion toast (Grok turn_complete with unparsed empty raw_event).
    allow_waiting=1
    case "$reason_lc" in
      *'turn complete'*|*'task complete'*|*'session ready'*)
        allow_waiting=0
        ;;
    esac
  fi

  # Grok task_complete: bg-outstanding side path (not waiting). Handled
  # after session_id is finalized below — mark and fall through.
  if [[ "$ntype" == "task_complete" ]]; then
    status="bg-complete"
  elif (( allow_waiting == 0 )); then
    # idle_prompt + Claude API Error → done; else ignore (lib/claude-api-error.sh).
    if [[ "$ntype" != "idle_prompt" || -z "$session_id" ]] || ! claude_api_error_end_turn_from_idle "$session_id"; then
      runtime_log_info attention "notification ignored" \
        "provider=$provider" "raw_event=$raw_event" "status=$status" \
        "notification_type=${notification_type:-}" "reason=${reason:-}" \
        "gate=${ignore_gate:-}" "session_id=${session_id:-}" \
        "wezterm_pane=${WEZTERM_PANE:-}" "tmux_pane=${TMUX_PANE:-}" \
        "entry_ts_ms=$entry_ts_ms" 2>/dev/null || true
      exit 0
    fi
  fi
fi

# Fallback key when hooks run without a stable provider session id (e.g. test
# script) — scope the entry to the WezTerm pane so repeated fires from the
# same pane reuse the same slot instead of accumulating.
if [[ -z "$session_id" ]]; then
  session_id="pane:${WEZTERM_PANE:-unknown}"
fi

# Best-effort tmux coordinates. Outside tmux these stay empty and the
# jump script will only have a WezTerm pane id to work with — unless the
# pane-session reverse map can recover a hosting session (Claude
# fork-session / bg-pty hooks inherit WEZTERM_PANE but strip TMUX).
tmux_socket=""
tmux_session=""
tmux_window=""
tmux_pane=""
tmux_window_name=""
tmux_coords_recovered=0
if [[ -n "${TMUX-}" ]] && command -v tmux >/dev/null 2>&1; then
  # Target our own pane explicitly. Without -t, tmux returns the client's
  # currently active pane regardless of which hook fired, so every entry
  # would collapse onto whichever pane the user is looking at.
  target_pane="${TMUX_PANE:-}"
  if [[ -n "$target_pane" ]]; then
    tmux_meta="$(tmux display-message -p -t "$target_pane" -F '#{socket_path}|#{session_name}|#{window_id}|#{pane_id}|#{window_name}' 2>/dev/null || true)"
  else
    tmux_meta="$(tmux display-message -p -F '#{socket_path}|#{session_name}|#{window_id}|#{pane_id}|#{window_name}' 2>/dev/null || true)"
  fi
  if [[ -n "${tmux_meta:-}" ]]; then
    IFS='|' read -r tmux_socket tmux_session tmux_window tmux_pane tmux_window_name <<<"$tmux_meta"
  fi
fi

# No TMUX in env (or display-message failed) but WEZTERM_PANE is set —
# try pane-session/<id>.txt + cwd-matched pane. Fixes Alt+/ `?/?/?/…`
# labels from Claude fork/bg hooks that still belong to a managed tab.
if [[ -z "$tmux_pane" && -n "${WEZTERM_PANE:-}" ]]; then
  _recover_cwd="${CLAUDE_PROJECT_DIR:-${CODEX_PROJECT_DIR:-${PWD:-}}}"
  tmux_meta="$(attention_recover_tmux_coords "${WEZTERM_PANE}" "${_recover_cwd}" 2>/dev/null || true)"
  if [[ -n "${tmux_meta:-}" ]]; then
    IFS='|' read -r tmux_socket tmux_session tmux_window tmux_pane tmux_window_name <<<"$tmux_meta"
    tmux_coords_recovered=1
    runtime_log_info attention "tmux coords recovered from pane-session" \
      "status=$status" \
      "session_id=${session_id:-}" \
      "wezterm_pane=${WEZTERM_PANE:-}" \
      "tmux_session=${tmux_session:-}" \
      "tmux_pane=${tmux_pane:-}" \
      "tmux_window_name=${tmux_window_name:-}" \
      "cwd=${_recover_cwd:-}" \
      "entry_ts_ms=$entry_ts_ms" 2>/dev/null || true
  fi
  unset _recover_cwd
fi

# PreCompact / SessionStart compact → running(compacting) / back (turn-lib.sh)
attention_compaction_translate

# Race guard: inside tmux but display-message returned an empty pane id
# means the tmux server has not yet finished binding this pane (typical
# during respawn-pane after `session.refresh-current-session`). Writing a
# state entry now would persist `tmux_window=""`/`tmux_pane=""`, which
# the picker renders as `?` in the tmux_seg slot. The status mutation
# this hook would publish is recoverable: the next hook from this pane
# (within seconds) sees a fully-bound tmux pane and writes a clean
# entry. Skip the upsert for write-status calls; resolved/cleared/
# pane-evict are housekeeping that should still run.
case "$status" in
  running|waiting|done)
    if [[ -n "${TMUX-}" && -z "$tmux_pane" ]]; then
      runtime_log_info attention "hook skipped on tmux race" \
        "status=$status" \
        "session_id=${session_id:-}" \
        "wezterm_pane=${WEZTERM_PANE:-}" \
        "tmux_socket=${tmux_socket:-}" \
        "tmux_pane_env=${TMUX_PANE:-}" \
        "entry_ts_ms=$entry_ts_ms" 2>/dev/null || true
      exit 0
    fi
    # Claude fork-session / bg-pty: WEZTERM_PANE set, TMUX stripped, and
    # pane-session recovery failed. Persisting would recreate the
    # `done ?/?/?/branch` Alt+/ row. Treat as non-interactive for the
    # human badge (same spirit as AGENT_ATTENTION_SKIP).
    if [[ -z "$tmux_pane" && -n "${WEZTERM_PANE:-}" ]] \
        && attention_is_claude_fork_bg; then
      runtime_log_info attention "hook skipped: claude fork/bg without tmux coords" \
        "status=$status" \
        "provider=${provider:-}" \
        "session_id=${session_id:-}" \
        "wezterm_pane=${WEZTERM_PANE:-}" \
        "tmux_coords_recovered=${tmux_coords_recovered:-0}" \
        "entry_ts_ms=$entry_ts_ms" 2>/dev/null || true
      exit 0
    fi
    # No jumpable target anywhere: neither a WezTerm pane id nor a tmux
    # pane. Happens when an agent hook fires outside any managed
    # WezTerm/tmux pane (e.g. an OpenClaw-spawned agent). Such an entry
    # can never be jumped (Alt+.) or focus-acked, so it would linger as
    # an orphan that inflates the right-status counter while staying
    # invisible in the Alt+/ picker (which filters unreachable rows via
    # entry_reachable). Persisting it is the write-side half of the
    # badge/picker desync; drop it here. The "WezTerm pane but no tmux"
    # case (WEZTERM_PANE set, tmux_pane empty) remains a supported
    # non-tmux jump target when the process is *not* a Claude fork/bg.
    # Housekeeping statuses (resolved/cleared/pane-evict) are not in
    # this case arm and still run.
    if [[ -z "${WEZTERM_PANE:-}" && -z "$tmux_pane" ]]; then
      runtime_log_info attention "hook skipped: no wezterm/tmux pane" \
        "status=$status" \
        "provider=${provider:-}" \
        "session_id=${session_id:-}" \
        "entry_ts_ms=$entry_ts_ms" 2>/dev/null || true
      exit 0
    fi
    ;;
esac

# Resolve the git branch from the best available cwd. Some providers expose a
# project dir to hook subprocesses; fall back to the tmux pane's current_path,
# then the hook's own $PWD.
git_branch=""
if command -v git >/dev/null 2>&1; then
  git_dir="${CLAUDE_PROJECT_DIR:-${CODEX_PROJECT_DIR:-}}"
  if [[ -z "$git_dir" && -n "${TMUX-}" && -n "${TMUX_PANE:-}" ]] \
      && command -v tmux >/dev/null 2>&1; then
    git_dir="$(tmux display-message -p -t "$TMUX_PANE" -F '#{pane_current_path}' 2>/dev/null || true)"
  fi
  if [[ -z "$git_dir" ]]; then
    git_dir="$PWD"
  fi
  if [[ -d "$git_dir" ]]; then
    git_branch="$(git -C "$git_dir" branch --show-current 2>/dev/null || true)"
  fi
fi

# Reconcile bg-running entries (demote to done once background shells exit,
# refresh ts while alive). Active entries persist without TTL expiration;
# dead-pane cleanup is owned by periodic `attention-jump.sh --prune`.
export AGENT_ATTENTION_TRIGGER_SESSION_ID="${session_id:-}"
bg_bump_alive_entries 2>/dev/null || true
unset AGENT_ATTENTION_TRIGGER_SESSION_ID || true

# New turn: do NOT wipe sidecar. Reconcile exited tasks; keep outstanding
# so a later Stop can still land on running_kind=background. Turn display
# stays plain running (running_kind cleared) while the agent is mid-turn.
# Agy's adapter names the kind and tasks itself (adapters/agy.sh).
if [[ "$status" == "running" && "${AGENT_ATTENTION_RUNNING_KIND:-}" != "compacting" \
      && "$provider:$raw_event:${AGENT_ATTENTION_RUNNING_KIND:-}" != "agy:Stop:background" ]]; then
  unset AGENT_ATTENTION_RUNNING_KIND AGENT_ATTENTION_BG_JSON || true
  _bg_before="$(bg_sidecar_list_json "$session_id" 2>/dev/null || printf '%s' '[]')"
  _bg_reconciled="$(bg_reconcile_claude_sidecar "$session_id" 2>/dev/null || printf '%s' '[]')"
  _bg_n="$(jq -r 'length // 0' <<<"${_bg_reconciled:-[]}" 2>/dev/null || printf '0')"
  _bg_before_n="$(jq -r 'length // 0' <<<"${_bg_before:-[]}" 2>/dev/null || printf '0')"
  if [[ "${_bg_before_n:-0}" -gt 0 || "${_bg_n:-0}" -gt 0 ]]; then
    runtime_log_info attention "bg sidecar reconciled on prompt" \
      "session_id=$session_id" \
      "before_count=${_bg_before_n:-0}" \
      "after_count=${_bg_n:-0}" \
      "raw_event=${raw_event:-}" \
      "entry_ts_ms=$entry_ts_ms" 2>/dev/null || true
  fi
fi

# Stop: if harness still has outstanding shell bg, stay on ● running
# with running_kind=background instead of done. An agy `done` is already final.
if [[ "$status" == "done" && "$provider" != "agy" ]]; then
  _bg_entry_tasks="$(jq -r --arg sid "$session_id" \
    '.entries[$sid] | .bg.tasks // .compact_bg.tasks // []' "$(attention_state_path)" 2>/dev/null || printf '%s' '[]')"
  _bg_outstanding="$(bg_collect_outstanding_rich "$session_id" "${stdin_payload:-}" \
    "${_bg_entry_tasks:-[]}" 2>/dev/null || printf '%s' '[]')"
  _bg_n="$(jq -r 'length // 0' <<<"${_bg_outstanding:-[]}" 2>/dev/null || printf '0')"
  _bg_recover=0
  if [[ "${_bg_n:-0}" -eq 0 ]]; then
    _bg_outstanding="$(bg_recover_if_shell_alive "$session_id" "${_bg_entry_tasks:-[]}" \
      2>/dev/null || printf '%s' '[]')"
    _bg_n="$(jq -r 'length // 0' <<<"${_bg_outstanding:-[]}" 2>/dev/null || printf '0')"
    if [[ "${_bg_n:-0}" -gt 0 ]]; then
      _bg_recover=1
    fi
  fi
  if [[ "${_bg_n:-0}" -gt 0 ]]; then
    status="running"
    export AGENT_ATTENTION_RUNNING_KIND=background
    export AGENT_ATTENTION_BG_JSON="$_bg_outstanding"
    reason="$(bg_reason_from_outstanding "$_bg_outstanding")"
    runtime_log_info attention "stop deferred to bg-running" \
      "provider=$provider" \
      "session_id=$session_id" \
      "bg_count=$_bg_n" \
      "bg_recover=$_bg_recover" \
      "claude_status=$(bg_claude_session_status "$session_id" 2>/dev/null || true)" \
      "reason=$reason" \
      "wezterm_pane=${WEZTERM_PANE:-}" \
      "tmux_pane=${tmux_pane:-}" \
      "entry_ts_ms=$entry_ts_ms" 2>/dev/null || true
  else
    unset AGENT_ATTENTION_RUNNING_KIND AGENT_ATTENTION_BG_JSON || true
    runtime_log_info attention "stop cleared; no outstanding bg" \
      "provider=$provider" \
      "session_id=$session_id" \
      "claude_status=$(bg_claude_session_status "$session_id" 2>/dev/null || true)" \
      "entry_ts_ms=$entry_ts_ms" 2>/dev/null || true
  fi
fi

# Grok Notification task_complete → reconcile; done if empty else refresh bg.
if [[ "$status" == "bg-complete" ]]; then
  # Prefer explicit task id from payload when present.
  _bg_done_id=""
  if [[ -n "${stdin_payload:-}" ]] && command -v jq >/dev/null 2>&1; then
    _bg_done_id="$(printf '%s' "$stdin_payload" | jq -r '
      .task_id // .taskId // .id // .backgroundTaskId // .background_task_id // empty
    ' 2>/dev/null || true)"
  fi
  if [[ -n "$_bg_done_id" ]]; then
    bg_sidecar_remove_ids "$session_id" "$_bg_done_id" 2>/dev/null || true
  fi
  _bg_outstanding="$(bg_collect_outstanding "$session_id" "" 2>/dev/null || printf '%s' '[]')"
  _bg_n="$(jq -r 'length // 0' <<<"${_bg_outstanding:-[]}" 2>/dev/null || printf '0')"
  if [[ "${_bg_n:-0}" -gt 0 ]]; then
    status="running"
    export AGENT_ATTENTION_RUNNING_KIND=background
    export AGENT_ATTENTION_BG_JSON="$_bg_outstanding"
    reason="$(bg_reason_from_outstanding "$_bg_outstanding")"
    runtime_log_info attention "bg task_complete; still outstanding" \
      "session_id=$session_id" "bg_count=$_bg_n" "done_id=${_bg_done_id:-}" \
      "entry_ts_ms=$entry_ts_ms" 2>/dev/null || true
  else
    status="done"
    reason="bg finished"
    unset AGENT_ATTENTION_RUNNING_KIND AGENT_ATTENTION_BG_JSON || true
    bg_sidecar_clear "$session_id" 2>/dev/null || true
    # Mark so Lua focus-ack skips (same as bump demote).
    export AGENT_ATTENTION_DONE_KIND=bg_finished
    runtime_log_info attention "bg task_complete; cleared" \
      "session_id=$session_id" "done_id=${_bg_done_id:-}" \
      "done_kind=bg_finished" \
      "entry_ts_ms=$entry_ts_ms" 2>/dev/null || true
  fi
fi

# Shared audit context for attention-state-lib journal rows (best-effort).
attention_audit_prepare() {
  local op="$1" st="${2:-}" prev="${3:-}" detail="${4:-}" focus_skipped="${5:-0}"
  export AGENT_ATTENTION_AUDIT_OP="$op" AGENT_ATTENTION_AUDIT_SESSION_ID="${session_id:-}"
  export AGENT_ATTENTION_AUDIT_STATUS="$st" AGENT_ATTENTION_AUDIT_PREV_STATUS="$prev"
  export AGENT_ATTENTION_AUDIT_OP_DETAIL="$detail" AGENT_ATTENTION_AUDIT_FOCUS_SKIPPED="$focus_skipped"
  export AGENT_ATTENTION_AUDIT_TMUX_PANE="${tmux_pane:-}" AGENT_ATTENTION_AUDIT_WEZTERM_PANE="${WEZTERM_PANE:-}"
  export AGENT_ATTENTION_PROVIDER="${provider:-}" AGENT_ATTENTION_RAW_EVENT="${raw_event:-}"
}

if [[ "$status" == "cleared" ]]; then
  bg_sidecar_clear "$session_id" 2>/dev/null || true
  _prev_st="$(jq -r --arg sid "$session_id" '.entries[$sid].status // ""' \
    "$(attention_state_path)" 2>/dev/null || printf '')"
  attention_audit_prepare "remove" "" "$_prev_st" "cleared" 0
  attention_state_remove "$session_id" 2>/dev/null || true
elif [[ "$status" == "pane-evict" ]]; then
  # SessionStart clear/new/resume/load: the session_id in stdin is the
  # conversation that now owns this pane; any entry still parked on
  # this tmux PANE belongs to the previous conversation and will never
  # get its own Stop. Evict it, but preserve the current session_id
  # defensively in case a race re-creates it before we hold the lock.
  #
  # Eviction key is (tmux_socket, tmux_session, tmux_pane): /clear
  # stays in the same tmux pane, and tmux pane ids (`%N`) are
  # server-internal monotonic identifiers that survive split-window /
  # swap-pane / break-pane (only true pane destruction recycles them,
  # which already invalidates the row). Earlier code keyed on (socket,
  # session) without pane on the rationale "pane id changes on
  # splits/rearranges" — but split-window allocates a *new* pane id
  # for the new pane, leaving the original's id untouched, so the
  # reasoning was wrong. Without pane in the key, /clear in pane B
  # silently archived pane A's still-live entry on the same tmux
  # session, leaving A invisible in both the picker and the counter.
  attention_audit_prepare "evict" "" "" "pane_evict" 0
  attention_state_evict_session "$tmux_socket" "$tmux_session" "$session_id" \
    "$tmux_pane" 2>/dev/null || true
  # /clear discards the old conversation; pin the *new* session_id from the
  # SessionStart payload so F5 stays on the post-clear conversation.
  # The pin still names the previous tenant: a chat resumed from dormancy
  # has no entry to archive, and without this fallback /clear there left no
  # cleared_to, so the web kept sending to the old id ("the session's tmux
  # pane is gone", 2026-12-25). Read it before re-pinning.
  _evicted_pin=""
  if [[ -n "$tmux_pane" ]]; then
    _evicted_pin="$(tmux display-message -p -t "$tmux_pane" -F '#{@wezterm_agent_session_id}' 2>/dev/null || true)"
  fi
  if [[ -n "$tmux_pane" ]]; then
    # shellcheck disable=SC1091
    . "$script_dir/../agent-session-resolve.sh" 2>/dev/null || true
    if declare -F agent_session_unpin_pane >/dev/null 2>&1; then
      agent_session_unpin_pane "$tmux_pane" "${git_dir:-}" 2>/dev/null || true
    fi
    if declare -F agent_session_pin_pane >/dev/null 2>&1 \
      && declare -F agent_session_id_usable >/dev/null 2>&1 \
      && agent_session_id_usable "${session_id:-}"; then
      _pin_agent="$provider"
      case "$_pin_agent" in
        claude|codex|grok|agy) ;;
        *) _pin_agent="" ;;
      esac
      agent_session_pin_pane "$tmux_pane" "$session_id" "${_pin_agent:-}" "${git_dir:-}" \
        2>/dev/null || true
      unset _pin_agent
    fi
  fi
  attention_mark_cleared "$tmux_socket" "$tmux_pane" "$session_id" "$_evicted_pin" "$tmux_session" 2>/dev/null || true # turn-lib.sh
  unset _evicted_pin
  # drop the post-clear sidecar; pre-clear orphans age out (reconcile / Stop)
  bg_sidecar_clear "$session_id" 2>/dev/null || true
elif [[ "$status" == "resolved" ]]; then
  # Wired to BOTH PreToolUse and PostToolUse. The two hooks fire at
  # different lifecycle points and cover different transitions; they
  # share this branch only because the helper handles every case.
  #
  #   PreToolUse  fires once when the agent decides to call a tool —
  #     BEFORE any permission prompt and BEFORE the tool starts. Providers do
  #     not necessarily fire it again when the user approves the prompt.
  #     Useful transition here is `done → running` for the Monitor
  #     wake-up case (a streamed event resumed the agent after a prior
  #     `Stop`). For the common path it lands on `running` and the
  #     transition helper short-circuits via the fast path.
  #
  #   PostToolUse fires AFTER the tool completes. This is the only
  #     signal we have that an approved permission prompt has actually
  #     been answered (the tool would not have completed otherwise).
  #     Useful transitions: `waiting → running` (the approve+execute
  #     window has finished — entire window is invisible to us), and
  #     `done → running` as belt-and-suspenders for the Monitor
  #     wake-up case.
  #
  # Missing entry: upsert a fresh `running` (covers focus-ack having
  # forgot the waiting row before the hook fired). `running` is a
  # no-op so we do not nudge wezterm or log on every auto-allowed
  # tool call. A single `resolved no-op` log line lets the diagnostics
  # trail still show the hook was invoked.
  #
  # See docs/agent-attention.md "Limitation: no signal for permission
  # approval" for why we cannot flip `waiting → running` at approval
  # time and why this branch never tries to.
  # Grok Ask / elicitation_dialog: PostToolUse often fires ~200 ms after
  # Notification while the dialog is still on screen. transition_to_running
  # refuses that flip unless force=1 (watcher). Log it distinctly so the
  # latency probe does not look like a plain auto-allowed no-op.
  _resolved_status="" _resolved_waiting_kind="" _rk="" _resolved_turn=""
  if [[ -f "$(attention_state_path)" ]]; then
    # Use a non-whitespace separator so empty fields keep their positions.
    IFS=$'\x1f' read -r _resolved_status _resolved_waiting_kind _rk _resolved_turn < <(jq -r --arg sid "$session_id" \
      '.entries[$sid] // {} | [.status, .waiting_kind, .running_kind, (.turn_started // .ts)] | map(. // "" | tostring) | join("\u001f")' \
      "$(attention_state_path)" 2>/dev/null || true) || true
  fi
  if [[ "$_resolved_status" == idle && -n "$_resolved_turn" && -n "$tmux_socket" && -n "$tmux_pane" ]] &&
    [[ "$(tmux -S "$tmux_socket" display-message -p -t "$tmux_pane" -F '#{@wezdeck_interrupted_turn}' 2>/dev/null)" == "$session_id/$_resolved_turn" ]]; then
    exit 0
  fi
  if [[ "$_resolved_status" == "waiting" \
        && "$_resolved_waiting_kind" =~ ^(elicitation_dialog|monkey_human)$ ]]; then
    runtime_log_info attention "resolved skipped elicitation waiting" \
      "provider=$provider" \
      "raw_event=$raw_event" \
      "session_id=$session_id" \
      "wezterm_pane=${WEZTERM_PANE:-}" \
      "tmux_pane=$tmux_pane" \
      "waiting_kind=$_resolved_waiting_kind" \
      "entry_ts_ms=$entry_ts_ms" 2>/dev/null || true
    exit 0
  fi
  # Claude subagents fire tool hooks under the parent session_id plus
  # agent_id. A background one kept working while the main thread waited on
  # AskUserQuestion, and its PreToolUse flipped waiting → running, so the
  # Web console dropped the question card. A subagent's own prompt that the
  # user approves is still cleared by attention-prompt-watcher.sh.
  if [[ "$_resolved_status" == "waiting" && -n "${stdin_payload:-}" ]]; then
    _sub_agent_id="$(printf '%s' "$stdin_payload" | jq -r '.agent_id // empty' 2>/dev/null || true)"
    if [[ -n "$_sub_agent_id" ]]; then
      runtime_log_info attention "resolved skipped subagent hook" \
        "provider=$provider" \
        "raw_event=$raw_event" \
        "session_id=$session_id" \
        "agent_id=$_sub_agent_id" \
        "tmux_pane=$tmux_pane" \
        "waiting_kind=$_resolved_waiting_kind" \
        "entry_ts_ms=$entry_ts_ms" 2>/dev/null || true
      exit 0
    fi
  fi

  # Bash run_in_background / backgroundTaskId → sidecar (even on no-op
  # transition). Stop later reads this to keep ● running.
  if bg_track_from_tool_payload "$session_id" "${stdin_payload:-}" 2>/dev/null; then
    runtime_log_info attention "bg sidecar opened from tool" \
      "provider=$provider" \
      "session_id=$session_id" \
      "raw_event=$raw_event" \
      "entry_ts_ms=$entry_ts_ms" 2>/dev/null || true
  fi

  # Auto-wake while badge shows bg-running (or a compaction just ended):
  # promote to turn-running (turn-lib.sh). transition_to_running no-ops
  # when status is already running.
  _promoted_bg=0
  if [[ "$_resolved_status" == "running" ]] \
      && attention_promote_to_turn "$session_id" "$_rk" "$raw_event"; then
    _promoted_bg=1
  fi

  _prev_st="$_resolved_status"   # bg promote keeps status=running
  attention_audit_prepare "transition" "running" "$_prev_st" "resolved" 0
  # Plain running = transition_to_running's own early return, minus re-reads.
  if [[ "$_resolved_status" == "running" && "$_promoted_bg" -eq 0 ]] \
     || ! attention_state_transition_to_running \
      "$session_id" \
      "${WEZTERM_PANE:-}" \
      "$tmux_socket" \
      "$tmux_session" \
      "$tmux_window" \
      "$tmux_pane" \
      "$git_branch" \
      2>/dev/null; then
    if [[ "$_promoted_bg" -eq 1 ]]; then
      : # fall through to record the updated running kind
    else
      noop_emit_ts_ms="$(date +%s%3N 2>/dev/null || printf '')"
      noop_elapsed_ms=''
      if [[ -n "$entry_ts_ms" && -n "$noop_emit_ts_ms" ]]; then
        noop_elapsed_ms=$(( noop_emit_ts_ms - entry_ts_ms ))
      fi
      runtime_log_info attention "hook resolved no-op" \
        "status=$status" \
        "session_id=$session_id" \
        "wezterm_pane=${WEZTERM_PANE:-}" \
        "tmux_pane=$tmux_pane" \
        "entry_ts_ms=$entry_ts_ms" \
        "elapsed_ms=$noop_elapsed_ms" 2>/dev/null || true
      exit 0
    fi
  fi
else
  # Normalize waiting_kind the same way the waiting whitelist does so
  # stored values match transition_to_running's elicitation check.
  waiting_kind=""
  if [[ "$status" == "waiting" && -n "$notification_type" ]]; then
    waiting_kind="$(printf '%s' "$notification_type" \
      | tr '[:upper:]' '[:lower:]' \
      | tr '-' '_')"
  fi

  # Sticky display fields for Alt+/ : last real user prompt + provider
  # session name. Stop/waiting overwrite `reason` with end_turn / permission
  # copy; these two must survive so recent rows stay readable.
  # `${…:-}` keeps `set -u` from aborting if a future caller forgets init
  # (regression: b411eab referenced prompt_summary before it was assigned).
  last_user_prompt=""
  if [[ -n "${prompt_summary:-}" ]]; then
    last_user_prompt="$prompt_summary"
  fi
  agent_name=""
  if [[ -n "$session_id" && "$session_id" != pane:* ]]; then
    existing_agent_name="$(jq -r --arg sid "$session_id" \
      '.entries[$sid].agent_name // empty' \
      "$(attention_state_path)" 2>/dev/null || true)"
    if [[ -n "$existing_agent_name" ]]; then
      agent_name="$existing_agent_name"
    else
      agent_name="$(attention_resolve_agent_name "$session_id" 2>/dev/null || true)"
    fi
  fi
  if [[ -z "$agent_name" && -n "$provider" && "$provider" != "unknown" ]]; then
    agent_name="$provider"
  fi

  _prev_st="$(jq -r --arg sid "$session_id" '.entries[$sid].status // ""' \
    "$(attention_state_path)" 2>/dev/null || printf '')"
  _audit_detail=""
  if [[ "${AGENT_ATTENTION_RUNNING_KIND:-}" == "background" ]]; then
    _audit_detail="bg_defer"
  fi
  attention_audit_prepare "upsert" "$status" "$_prev_st" "$_audit_detail" 0

  attention_state_upsert \
    "$session_id" \
    "${WEZTERM_PANE:-}" \
    "$tmux_socket" \
    "$tmux_session" \
    "$tmux_window" \
    "$tmux_pane" \
    "$status" \
    "$reason" \
    "$git_branch" \
    "$waiting_kind" \
    "$last_user_prompt" \
    "$agent_name" \
    "$tmux_window_name" "$(attention_prompt_interrupt_marker)" \
    2>/dev/null || true

  # Durable + pane pin so primary/secondary F5 and kill-server reopen can
  # typed-resume this conversation (not cwd --continue/--last).
  if [[ -n "$tmux_pane" && -n "$session_id" && "$session_id" != pane:* ]]; then
    # shellcheck disable=SC1091
    . "$script_dir/../agent-session-resolve.sh" 2>/dev/null || true
    if declare -F agent_session_pin_pane >/dev/null 2>&1; then
      _pin_cwd="${git_dir:-}"
      if [[ -z "$_pin_cwd" && -n "${TMUX_PANE:-}" ]]; then
        _pin_cwd="$(tmux display-message -p -t "${TMUX_PANE}" -F '#{pane_current_path}' 2>/dev/null || true)"
      fi
      _pin_agent="$provider"
      case "$_pin_agent" in
        claude|codex|grok|agy) ;;
        *) _pin_agent="" ;;
      esac
      agent_session_pin_pane "$tmux_pane" "$session_id" "${_pin_agent:-}" "${_pin_cwd:-}" \
        2>/dev/null || true
      unset _pin_cwd _pin_agent
    fi
  fi

  # Spawn the prompt-watcher when a user-action waiting lands.
  # Covers:
  #   - Claude permission_prompt: no hook on Yes/No; without the watcher
  #     the badge sits on ⚠ for the whole tool-execution window.
  #   - Grok/Claude elicitation_dialog: PostToolUse fires while the Ask
  #     dialog is still up, so resolved must NOT clear waiting — the
  #     watcher is the path that flips waiting → running once the dialog
  #     leaves the pane.
  #   - Grok approval_required: same watcher anchors as permission.
  # See docs/agent-attention.md "Limitation: no signal for permission
  # approval" and "Grok elicitation vs PostToolUse".
  #
  # Sticky waiting (a second prompt while we're already waiting) is fine:
  # the watcher's per-pane flock makes the second spawn a no-op.
  _watcher_kind="$waiting_kind"
  if [[ "$status" == "waiting" \
        && -n "$tmux_socket" \
        && -n "$tmux_pane" \
        && "${WEZTERM_ATTENTION_WATCHER_DISABLED:-0}" != "1" ]]; then
    case "$_watcher_kind" in
      permission_prompt|elicitation_dialog|approval_required)
        watcher="$repo_root/scripts/runtime/attention-prompt-watcher.sh"
        if [[ -x "$watcher" ]] && command -v setsid >/dev/null 2>&1; then
          # safe key: stable per-pane identifier for the watcher's lockfile.
          watcher_safe="$(printf '%s|%s' "$tmux_socket" "$tmux_pane" \
                           | sha1sum 2>/dev/null \
                           | cut -c1-16)"
          if [[ -n "$watcher_safe" ]]; then
            setsid bash "$watcher" \
              "$session_id" \
              "${WEZTERM_PANE:-}" \
              "$tmux_socket" \
              "$tmux_session" \
              "$tmux_window" \
              "$tmux_pane" \
              "$git_branch" \
              "$watcher_safe" \
              </dev/null >/dev/null 2>&1 &
            disown 2>/dev/null || true
          fi
        fi
        ;;
    esac
  fi
fi

# Sender-side trace of the state write. `entry_ts_ms` is captured at the
# start of the hook; `elapsed_ms` covers the local state update.
emit_ts_ms="$(date +%s%3N 2>/dev/null || printf '')"
elapsed_ms=''
if [[ -n "$entry_ts_ms" && -n "$emit_ts_ms" ]]; then
  elapsed_ms=$(( emit_ts_ms - entry_ts_ms ))
fi
runtime_log_info attention "hook emitted agent status" \
  "provider=$provider" \
  "raw_event=$raw_event" \
  "status=$status" \
  "session_id=$session_id" \
  "wezterm_pane=${WEZTERM_PANE:-}" \
  "tmux_socket=$tmux_socket" \
  "tmux_pane=$tmux_pane" \
  "git_branch=$git_branch" \
  "notification_type=${notification_type:-}" \
  "inside_tmux=$([[ -n "${TMUX-}" ]] && echo 1 || echo 0)" \
  "dev_tty_writable=$([[ -e /dev/tty ]] && echo 1 || echo 0)" \
  "entry_ts_ms=$entry_ts_ms" \
  "elapsed_ms=$elapsed_ms" 2>/dev/null || true

exit 0
