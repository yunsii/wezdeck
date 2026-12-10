#!/usr/bin/env bash
# The web console's 重启会话 / 新开会话 for one session's pane (relay
# `session.restart`, native/wezdeck-host/session_restart.go). The same chains
# as the desk keys, aimed at a pane instead of the focused one:
#
#   (default)  F5            → respawn in place, the agent resumes its
#                              conversation (tmux-reset refresh-current-window)
#   --fresh    Ctrl+Shift+n  → unpin typed resume, cold-respawn a blank agent
#                              (agent-ctrl-n.sh --fresh)
#
# Both act on a window's active pane, so the target pane is selected first —
# the one visible side effect at the desk besides the respawn itself.
#
# --fresh on Claude names the new conversation up front: a UUID goes into the
# pane option @wezdeck_fresh_session_id, agent-resume.sh starts
# `claude --session-id <it>`, and once the respawn succeeded the old entry is
# archived and marked cleared_to that id (as SessionStart clear does), so the
# relay answers the old id with replaced_by and the page follows before the
# new conversation's first prompt.
#
# The tmux server is the caller's: the relay sets TMUX to the session's socket.
# stdout: key=value lines — outcome=<respawned|…> and, for a named fresh
# start, session_id=<uuid>. Exit 1 when nothing was respawned.
#
#   session-restart.sh [--fresh] [--permission auto|full-access] [--agent claude|codex|grok|agy] --pane %N
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/runtime-log-lib.sh"
source "$SCRIPT_DIR/attention-state-lib.sh"
export WEZTERM_RUNTIME_LOG_SOURCE="session-restart.sh"

fresh=0
agent=""
pane=""
override_permission=""
while (($#)); do
  case "$1" in
    --fresh) fresh=1 ;;
    --agent) agent="${2-}"; shift ;;
    --pane) pane="${2-}"; shift ;;
    --permission) override_permission="${2-}"; shift ;;
    *) echo "usage: $0 [--fresh] [--permission auto|full-access] [--agent NAME] --pane %N" >&2; exit 2 ;;
  esac
  shift
done
[[ "$pane" =~ ^%[0-9]+$ ]] || { echo "session-restart: bad pane '$pane'" >&2; exit 2; }
if [[ -n "$override_permission" ]]; then
  case "$override_permission" in
    auto|full-access) ;;
    *) echo "session-restart: bad permission '$override_permission'" >&2; exit 2 ;;
  esac
  if ((fresh)); then
    echo "session-restart: --permission cannot be combined with --fresh" >&2
    exit 2
  fi
fi

read -r session_name window_id socket cwd < <(tmux display-message -p -t "$pane" \
  '#{session_name} #{window_id} #{socket_path} #{pane_current_path}' 2>/dev/null) || true
if [[ -z "${window_id:-}" ]]; then
  echo "session-restart: pane $pane is gone" >&2
  exit 1
fi

start_ms="$(runtime_log_now_ms)"
mode=resume
((fresh)) && mode=fresh
fields=("pane=$pane" "session_name=$session_name" "window_id=$window_id" "mode=$mode" "agent=${agent:-}")
attention_state_mark_restart_pending "${WEZDECK_RESTART_SESSION_ID:-}" 2>/dev/null || true
runtime_log_info workspace "web session restart invoked" "${fields[@]}"

finish() {
  local outcome="$1" level="${2:-info}"
  "runtime_log_$level" workspace "web session restart completed" "${fields[@]}" \
    "duration_ms=$(runtime_log_duration_ms "$start_ms")" "outcome=$outcome"
  printf 'outcome=%s\n' "$outcome"
}

tmux select-pane -t "$pane" 2>/dev/null || true

# The permission the pane's agent runs with: recorded by agent-launcher.sh,
# else read from a Claude / Codex process's own arguments (panes launched
# before the launcher recorded it). Empty when unknown.
pane_permission_profile() {
  local recorded root pid args
  recorded="$(tmux show-options -p -v -q -t "$pane" @wezdeck_agent_permission_profile 2>/dev/null || true)"
  if [[ -n "$recorded" ]]; then
    printf '%s\n' "$recorded"
    return 0
  fi
  root="$(tmux display-message -p -t "$pane" '#{pane_pid}' 2>/dev/null || true)"
  [[ "$root" =~ ^[0-9]+$ ]] || return 0
  local -a queue=("$root")
  local i=0
  while ((i < ${#queue[@]} && i < 64)); do
    pid="${queue[i]}"
    i=$((i + 1))
    args="$(proc_cmdline "$pid")"
    case "$agent" in
      claude*)
        if [[ "$args" == *"/claude/versions/"* || "$args" =~ (^|/)claude[[:space:]] ]]; then
          if [[ "$args" == *"--permission-mode bypassPermissions"* || "$args" == *"--dangerously-skip-permissions"* ]]; then
            printf 'full-access\n'
          else
            printf 'auto\n'
          fi
          return 0
        fi
        ;;
      codex)
        if [[ "$args" == *"/@openai/codex/"* || "$args" =~ (^|/)codex[[:space:]] ]]; then
          if [[ "$args" =~ --profile[[:space:]]+(auto|full-access) ]]; then
            printf '%s\n' "${BASH_REMATCH[1]}"
          else
            printf 'base\n'
          fi
          return 0
        fi
        ;;
      agy)
        if [[ "$args" =~ (^|/)agy([[:space:]]|$) ]]; then
          if [[ "$args" == *"--dangerously-skip-permissions"* ]]; then
            printf 'full-access\n'
          else
            printf 'auto\n'
          fi
          return 0
        fi
        ;;
      grok)
        if [[ "$args" =~ (^|/)grok(\.real)?([[:space:]]|$) ]]; then
          if [[ "$args" == *"--always-approve"* ]]; then
            printf 'full-access\n'
          else
            printf 'auto\n'
          fi
          return 0
        fi
        ;;
    esac
    local children
    children="$(proc_children "$pid")"
    for pid in $children; do queue+=("$pid"); done
  done
  return 0
}

if ((!fresh)); then
  # Resuming the same conversation keeps its permission unless the caller
  # explicitly asked to switch it (--permission auto|full-access).
  if [[ -n "$override_permission" ]]; then
    keep_permission="$override_permission"
    fields+=("permission_override=$override_permission")
  else
    # The relay's upgrade restart passes the mode the conversation actually
    # ran with (its transcript); the pane's launch record can be wrong.
    case "${WEZDECK_RESTART_KEEP_PERMISSION:-}" in
      auto|full-access)
        keep_permission="$WEZDECK_RESTART_KEEP_PERMISSION"
        fields+=("permission_source=relay")
        ;;
      *) keep_permission="$(pane_permission_profile)" ;;
    esac
  fi
  fields+=("permission=${keep_permission:-unknown}")
  # A tracked session may live in a window whose default profile later changed.
  # Pin its actual agent before F5 resolves the primary resume command.
  primary_pane="$(tmux show-window-options -v -t "$window_id" @wezterm_window_primary_pane 2>/dev/null || true)"
  if [[ -z "$primary_pane" ]]; then
    primary_pane="$(tmux list-panes -t "$window_id" -F '#{pane_id}' 2>/dev/null | head -n 1)"
  fi
  if [[ "$pane" == "$primary_pane" ]]; then
    case "$agent" in
      codex|grok|agy)
        tmux set-window-option -q -t "$window_id" @wezterm_window_agent_profile "$agent"
        ;;
    esac
  fi
  out="$(WEZDECK_PANE_PERMISSION_PROFILE="$keep_permission" bash "$SCRIPT_DIR/tmux-reset.sh" refresh-current-window \
    --session-name "$session_name" --window-id "$window_id" --cwd "${cwd:-}" 2>/dev/null)" || true
  out="${out//$'\r'/}"
  if [[ "${out##*$'\n'}" == "reset_window_in_place" ]]; then
    reset_idle=0
    [[ -n "$override_permission" ]] && reset_idle=1
    attention_state_clear_restart_pending "${WEZDECK_RESTART_SESSION_ID:-}" "$reset_idle" 2>/dev/null || true
    finish respawned
    exit 0
  fi
  attention_state_clear_restart_pending "${WEZDECK_RESTART_SESSION_ID:-}" 0 2>/dev/null || true
  finish "failed:${out##*$'\n'}" warn
  exit 1
fi

new_id="$(new_uuid)"
if [[ "$agent" == claude* ]]; then
  tmux set-option -p -t "$pane" @wezdeck_fresh_session_id "$new_id"
else
  # Codex and Grok choose their own id after the first prompt. Until then,
  # this id lets the web console address the fresh, empty pane.
  new_id="pending-$new_id"
fi
out="$(AGENT_CTRL_N_PRINT_OUTCOME=1 bash "$SCRIPT_DIR/agent-ctrl-n.sh" --fresh "$pane" 2>/dev/null)" || true
outcome="$(sed -n 's/^outcome=//p' <<<"$out" | tail -1)"
case "$outcome" in
  fresh|fresh_*) [[ "$outcome" == *_failed ]] && outcome="" ;;
  *) outcome="" ;;
esac
if [[ -z "$outcome" ]]; then
  tmux set-option -p -u -t "$pane" @wezdeck_fresh_session_id 2>/dev/null || true
  attention_state_clear_restart_pending "${WEZDECK_RESTART_SESSION_ID:-}" 2>/dev/null || true
  finish "failed:$(sed -n 's/^outcome=//p' <<<"$out" | tail -1)" warn
  exit 1
fi
if [[ -n "$new_id" ]]; then
  # shellcheck disable=SC1091
  source "$SCRIPT_DIR/attention-state-lib.sh"
  attention_state_evict_session "$socket" "$session_name" "$new_id" "$pane" 2>/dev/null || true
  attention_mark_cleared "$socket" "$pane" "$new_id" 2>/dev/null || true
  printf 'session_id=%s\n' "$new_id"
fi
finish respawned
