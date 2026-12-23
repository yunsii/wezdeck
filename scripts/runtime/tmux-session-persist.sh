#!/usr/bin/env bash
# Save managed tmux windows and rebuild them after a WSL restart.
set -euo pipefail

# systemd user units inherit a minimal PATH and otherwise pick /usr/bin/tmux
# (3.4 here), which cannot load the managed tmux 3.8 mouse bindings.
if [[ -x "$HOME/.local/bin/tmux" ]]; then
  PATH="$HOME/.local/bin:$PATH"
  export PATH
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="${WEZDECK_REPO:-$(cd "$SCRIPT_DIR/../.." && pwd)}"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/wsl-runtime-paths-lib.sh"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/runtime-log-lib.sh"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/tmux-worktree-lib.sh"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/agent-session-resolve.sh"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/worktree/lib/resume-command.sh"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/attention-state-lib.sh"

SNAPSHOT="${WEZDECK_TMUX_SESSIONS_FILE:-$WSL_TMUX_SESSIONS_FILE}"
LOCK="${SNAPSHOT}.lock"
RELAYS_FILE="${WEZDECK_SESSION_RELAYS_FILE:-${XDG_STATE_HOME:-$HOME/.local/state}/wezdeck/session-relays.json}"
resolve_attention_file() {
  local preferred candidate
  preferred="$(attention_state_path)"
  if [[ -n "${WEZDECK_ATTENTION_STATE_PATH:-}" || "$preferred" == /mnt/* ]]; then
    printf '%s' "$preferred"
    return 0
  fi
  # A systemd user unit has no Windows interop, and the path cache may be
  # expired after a long shutdown. The relay uses this same mounted-file
  # fallback before its WSL-local attention path.
  for candidate in /mnt/c/Users/*/AppData/Local/wezterm-runtime/state/agent-attention/attention.json; do
    if [[ -f "$candidate" ]]; then
      printf '%s' "$candidate"
      return 0
    fi
  done
  printf '%s' "$preferred"
}
ATTENTION_FILE="$(resolve_attention_file)"
export WEZDECK_ATTENTION_STATE_PATH="$ATTENTION_FILE"
MODE="${1:-}"
case "$MODE" in
  save|restore|activate|reconcile|heal|status) ;;
  *) printf 'usage: %s save|restore|activate|reconcile|heal|status\n' "$0" >&2; exit 2 ;;
esac
command -v jq >/dev/null || { printf 'jq is required\n' >&2; exit 1; }

pane_has_descendant() {
  local parent="$1" wanted="$2" child command
  while IFS= read -r child; do
    [[ "$child" =~ ^[0-9]+$ ]] || continue
    command="$(ps -o comm= -p "$child" 2>/dev/null | tr -d '[:space:]')"
    [[ "$command" == "$wanted" ]] && return 0
    pane_has_descendant "$child" "$wanted" && return 0
  done < <(pgrep -P "$parent" 2>/dev/null || true)
  return 1
}

agent_for_pane() {
  local pane="$1" command role profile parent wanted
  command="$(tmux display-message -p -t "$pane" '#{pane_current_command}')"
  role="$(tmux show-options -p -v -t "$pane" @wezterm_pane_role 2>/dev/null || true)"
  case "$command" in
    claude*|codex|grok|agy)
      profile="${command%%-*}"
      [[ "$role" == agent-cli:* ]] && profile="${role#agent-cli:}"
      ;;
    python3)
      [[ "$role" == agent-cli:grok ]] && profile=grok || profile=""
      ;;
    bash|sh|zsh)
      profile=""
      if [[ "$role" == agent-cli:* ]]; then
        parent="$(tmux display-message -p -t "$pane" '#{pane_pid}')"
        wanted="${role#agent-cli:}"
        [[ "$wanted" == grok ]] && wanted=grok.real
        [[ "$wanted" == claude_* || "$wanted" == claude-* ]] && wanted=claude
        if [[ "$parent" =~ ^[0-9]+$ ]] && pane_has_descendant "$parent" "$wanted"; then
          profile="${role#agent-cli:}"
        fi
      fi
      ;;
    *) profile="" ;;
  esac
  printf '%s' "$profile"
}

shell_transcript_exists() {
  local root="$1" sid="$2" agent="$3" profile="${4:-$3}" path="" encoded="" base=""
  case "$agent" in
    claude)
      encoded="$(agent_session_claude_project_dir_name "$root" 2>/dev/null || true)"
      [[ -n "$encoded" ]] || return 1
      case "$profile" in
        claude_kimi|claude-kimi) base="$HOME/.config/claude-profiles/kimi-home" ;;
        claude_sub2api|claude-sub2api) base="$HOME/.config/claude-profiles/home" ;;
        claude) base="$HOME/.claude" ;;
        *) return 1 ;;
      esac
      [[ -s "$base/projects/$encoded/$sid.jsonl" ]] && return 0
      ;;
    codex)
      for path in "${CODEX_HOME:-$HOME/.codex}"/sessions/*/*/*/rollout-*-"$sid".jsonl; do
        [[ -s "$path" ]] || continue
        [[ "$(head -n 6 "$path" | jq -r 'select(.type == "session_meta") | .payload.cwd // empty' | head -n 1)" == "$root" ]] && return 0
      done
      ;;
    grok)
      encoded="$(python3 -c 'import sys,urllib.parse; print(urllib.parse.quote(sys.argv[1],safe=""))' "$root" 2>/dev/null || true)"
      [[ -s "$HOME/.grok/sessions/$encoded/$sid/chat_history.jsonl" ]] && return 0
      ;;
    agy)
      [[ -s "$HOME/.gemini/antigravity-cli/conversations/$sid.db" ]] && return 0
      ;;
  esac
  return 1
}

profile_enabled_for_restore() {
  local profile="${1//-/_}" debug_unavailable="${2:-0}" settings=""
  settings="$HOME/.config/wezdeck/agent-profiles/$profile.json"
  [[ -f "$settings" ]] || return 0
  jq -e 'type == "object"' "$settings" >/dev/null 2>&1 || return 1
  [[ "$debug_unavailable" == 1 ]] && return 0
  ! jq -e '.disabled == true' "$settings" >/dev/null 2>&1
}

# Blank Web sessions are backed by an attention redirect until the first
# prompt assigns an Agent session ID.
pending_session_for_pane() {
  local pane="$1" allow_rebind="${2:-false}" socket session window name
  IFS='|' read -r socket session window name < <(
    tmux display-message -p -t "$pane" '#{socket_path}|#{session_name}|#{window_id}|#{window_name}'
  ) || return 0
  if [[ "$allow_rebind" == true && "$(tmux display-message -p -t "$pane" '#{window_panes}')" != 1 ]]; then
    allow_rebind=false
  fi
  jq -r --arg socket "$socket" --arg session "$session" --arg window "$window" \
    --arg name "$name" --arg pane "$pane" --argjson allow_rebind "$allow_rebind" '
    [.recent[]? | select(.tmux_socket == $socket and .tmux_session == $session
      and .tmux_window_name == $name
      and ((.tmux_pane == $pane and .tmux_window == $window) or $allow_rebind))
      | .cleared_to // empty | select(test("^pending-[0-9a-f-]+$"))] | unique
    | if length == 1 then .[0] else empty end
  ' "$ATTENTION_FILE" 2>/dev/null || true
}

rebind_pending_session() {
  local sid="$1" socket="$2" session="$3" window="$4" name="$5" pane="$6"
  local current next lock
  lock="$(attention_state_lock_path)"
  (
    flock -x 8
    current="$(attention_state_read)"
    next="$(jq -c --arg sid "$sid" --arg socket "$socket" --arg session "$session" \
      --arg window "$window" --arg name "$name" --arg pane "$pane" '
      if any(.entries[]?; .tmux_socket == $socket and .tmux_session == $session
        and .tmux_window_name == $name and .tmux_pane == $pane)
      then .
      else .recent |= map(
        if .cleared_to == $sid and .tmux_socket == $socket and .tmux_session == $session and .tmux_window_name == $name
        then .tmux_window = $window | .tmux_pane = $pane | .wezterm_pane_id = ""
        else . end)
      end
    ' <<< "$current")" || return 1
    [[ "$next" != "$current" ]] || return 0
    attention_state_write "$next"
    runtime_log_info tmux_persist 'rebound pending Web session' "session_id=$sid" "pane=$pane"
  ) 8>"$lock"
}

snapshot_pane() {
  local pane="$1" root="$2" slot="$3" profile pin sid="" attention="" status="" started="" active="" role="" history_agent="" history_profile="" debug_unavailable=""
  profile="$(agent_for_pane "$pane")"
  debug_unavailable="$(tmux show-window-options -v -t "$pane" @wezdeck_debug_unavailable 2>/dev/null || true)"
  active="$(tmux display-message -p -t "$pane" '#{pane_active}')"
  if [[ -n "$profile" ]]; then
    sid="$(tmux show-options -p -v -t "$pane" @wezterm_agent_session_id 2>/dev/null || true)"
    if ! agent_session_id_usable "$sid"; then
      sid="$(pending_session_for_pane "$pane")"
    fi
    if [[ -z "$sid" ]]; then
      pin="$(agent_session_pin_get "$root" "$slot" "$pane" 2>/dev/null || true)"
      [[ "$pin" == *$'\t'* ]] && sid="${pin%%$'\t'*}" || sid=""
    fi
  else
    role="$(tmux show-options -p -v -q -t "$pane" @wezterm_pane_role 2>/dev/null || true)"
    if [[ "$role" == agent-cli:* ]]; then
      history_profile="${role#agent-cli:}"
      history_agent="$(agent_session_normalize_agent "$history_profile" 2>/dev/null || true)"
      sid="$(tmux show-options -p -v -q -t "$pane" @wezterm_agent_session_id 2>/dev/null || true)"
      # A profile switch can leave the previous Codex ID on a shell.
      # Require its transcript in this same worktree before using that ID.
      if [[ "$history_agent" != codex ]] && agent_session_id_usable "$sid" \
        && [[ ! -e "$ATTENTION_FILE.closed-sessions/$sid" ]] \
        && shell_transcript_exists "$root" "$sid" codex codex; then
        history_agent=codex
        history_profile=codex
      fi
      if [[ "$debug_unavailable" == 1 && -n "$history_agent" ]] && ! agent_session_id_usable "$sid"; then
        sid=""
        profile="$history_profile"
      elif ! agent_session_id_usable "$sid" || ! shell_transcript_exists "$root" "$sid" "$history_agent" "$history_profile"; then
        sid=""
        history_agent=""
        history_profile=""
      elif profile_enabled_for_restore "$history_profile" "$debug_unavailable"; then
        profile="$history_profile"
      fi
    fi
  fi
  if [[ -n "$sid" && -f "$ATTENTION_FILE" ]]; then
    attention="$(jq -r --arg sid "$sid" '(.entries[$sid] // {}) | [(.status // ""), ((.turn_started // .ts // 0) | tostring)] | @tsv' "$ATTENTION_FILE" 2>/dev/null || true)"
    IFS=$'\t' read -r status started <<< "$attention"
  fi
  jq -nc --arg kind "$([[ -n "$profile" ]] && printf agent || printf shell)" \
    --arg profile "$profile" --arg history_agent "$history_agent" --arg history_profile "$history_profile" --arg debug_unavailable "$debug_unavailable" --arg sid "$sid" --arg status "$status" \
    --arg started "$started" --arg active "$active" \
    '{kind:$kind,profile:$profile,history_agent:$history_agent,history_profile:$history_profile,debug_unavailable:($debug_unavailable == "1"),sid:$sid,status:$status,turn_started:$started,active:($active == "1")}'
}

save_snapshot() {
  local sessions session workspace role window index name active root panes pane slot pane_count
  local window_rows="" pane_rows="" window_json="" session_json=""
  local -a saved=()
  if ! sessions="$(tmux list-sessions -F '#{session_name}' 2>/dev/null)"; then
    runtime_log_warn tmux_persist 'save skipped: tmux server unavailable'
    return 0
  fi
  while IFS= read -r session; do
    [[ -n "$session" ]] || continue
    role="$(tmux show-options -v -t "$session" @wezterm_session_role 2>/dev/null || true)"
    if [[ "$role" != managed ]]; then
      case "$session" in
        wezterm_*|wezdeck_recovered_*|worktree_task_task_*) ;;
        *) continue ;;
      esac
    fi
    workspace="$(tmux show-options -v -t "$session" @wezterm_workspace 2>/dev/null || true)"
    window_rows=""
    while IFS=$'\t' read -r window index name active; do
      [[ -n "$window" ]] || continue
      root="$(tmux_worktree_window_metadata "$window" @wezterm_window_root)"
      [[ -n "$root" ]] || root="$(tmux display-message -p -t "$window" '#{pane_current_path}')"
      [[ "$root" == /* && -d "$root" ]] || continue
      if [[ "$role" != managed ]] && ! tmux_worktree_in_git_repo "$root"; then
        continue
      fi
      pane_rows=""
      pane_count=0
      while IFS= read -r pane; do
        [[ -n "$pane" ]] || continue
        ((pane_count += 1))
        slot=primary
        (( pane_count > 1 )) && slot=secondary
        pane_rows+="$(snapshot_pane "$pane" "$root" "$slot")"$'\n'
      done < <(tmux list-panes -t "$window" -F '#{pane_id}')
      [[ -n "$pane_rows" ]] || continue
      panes="$(jq -sc . <<< "$pane_rows")"
      window_json="$(jq -nc --arg name "$name" --arg root "$root" \
        --argjson index "$index" --argjson active "$active" --argjson panes "$panes" \
        '{index:$index,name:$name,root:$root,active:($active == 1),panes:$panes}')"
      window_rows+="$window_json"$'\n'
    done < <(tmux list-windows -t "$session" -F '#{window_id}'$'\t''#{window_index}'$'\t''#{window_name}'$'\t''#{window_active}')
    [[ -n "$window_rows" ]] || continue
    session_json="$(jq -nc --arg name "$session" --arg workspace "$workspace" \
      --argjson windows "$(jq -sc 'sort_by(.index)' <<< "$window_rows")" \
      '{name:$name,workspace:$workspace,windows:$windows}')"
    saved+=("$session_json")
  done <<< "$sessions"
  mkdir -p "$(dirname "$SNAPSHOT")"
  local tmp="${SNAPSHOT}.tmp.$$"
  printf '%s\n' "${saved[@]}" | jq -sc --argjson ts "$(date +%s%3N)" \
    '{version:1,saved_at:$ts,sessions:map(select(.name != null))}' > "$tmp"
  chmod 0600 "$tmp"
  mv -f "$tmp" "$SNAPSHOT"
  runtime_log_info tmux_persist 'saved managed sessions' "sessions=${#saved[@]}" "file=$SNAPSHOT"
}

pane_command() {
  local root="$1" kind="$2" profile="$3" sid="${4:-}" debug_unavailable="${5:-false}" resolved="" quoted=""
  if [[ "$kind" == agent && -n "$profile" ]]; then
    resolved="$(resolve_profile_resume_command "$REPO_ROOT" "$profile" "$root" 2>/dev/null || true)"
  fi
  if [[ -n "$resolved" ]]; then
    if [[ "$debug_unavailable" == true ]]; then
      resolved="env WEZDECK_DEBUG_UNAVAILABLE_AGENT=1 $resolved"
    fi
    if [[ "$sid" == pending-* ]]; then
      resolved="env WEZDECK_FORCE_FRESH_SESSION=1 $resolved"
    elif [[ "$kind" == agent ]] && agent_session_id_usable "$sid"; then
      printf -v resolved 'env WEZDECK_RESUME_SESSION_ID=%q %s' "$sid" "$resolved"
    fi
    printf -v quoted 'bash -lc %q' "$resolved"
  else
    printf -v quoted '%q -l' "$(resolve_login_shell)"
  fi
  printf '%s' "$quoted"
}

pane_restore_plan() {
  local pane="$1" root="$2" kind="" profile="" sid="" agent="" debug_unavailable=""
  kind="$(jq -r '.kind' <<< "$pane")"
  profile="$(jq -r '.profile // empty' <<< "$pane")"
  sid="$(jq -r '.sid // empty' <<< "$pane")"
  if [[ -n "$sid" && -s "$RELAYS_FILE" ]] &&
    jq -e --arg sid "$sid" '.relays[$sid] != null' "$RELAYS_FILE" >/dev/null 2>&1; then
    jq -c '.kind="shell" | .profile="" | .sid="" | .history_agent="" | .history_profile=""' <<< "$pane"
    return
  fi
  debug_unavailable="$(jq -r '.debug_unavailable // false' <<< "$pane")"
  # A conversation with a transcript restores dormant: a shell that keeps
  # its pin, so the Web lists it and a sent message resumes it. Starting every
  # saved agent at boot held ~120 inotify instances (2026-12-12) for panes
  # nobody was looking at. Blank drafts and debug windows still start.
  if [[ "$kind" == agent && -n "$profile" && "$debug_unavailable" != true ]] && agent_session_id_usable "$sid"; then
    agent="$(agent_session_normalize_agent "$profile" 2>/dev/null || true)"
    if [[ -n "$agent" ]] && shell_transcript_exists "$root" "$sid" "$agent" "$profile"; then
      jq -c --arg agent "$agent" --arg profile "$profile" \
        '.kind="shell" | .profile="" | .history_agent=$agent | .history_profile=$profile | .dormant=true' <<< "$pane"
      return
    fi
  fi
  if [[ "$kind" != agent || -z "$profile" ]] || profile_enabled_for_restore "$profile" "$([[ "$debug_unavailable" == true ]] && printf 1 || printf 0)"; then
    printf '%s' "$pane"
    return
  fi
  agent="$(agent_session_normalize_agent "$profile" 2>/dev/null || true)"
  if [[ -n "$sid" && -n "$agent" ]] && shell_transcript_exists "$root" "$sid" "$agent" "$profile"; then
    jq -c --arg agent "$agent" --arg profile "$profile" \
      '.kind="shell" | .profile="" | .history_agent=$agent | .history_profile=$profile' <<< "$pane"
  else
    jq -c '.kind="shell" | .profile="" | .sid="" | .history_agent="" | .history_profile=""' <<< "$pane"
  fi
}

snapshot_window_exists() {
  local session="$1" name="$2" root="$3" candidate current_name current_root
  while IFS=$'\t' read -r candidate current_name; do
    [[ "$current_name" == "$name" ]] || continue
    current_root="$(tmux_worktree_window_metadata "$candidate" @wezterm_window_root)"
    [[ -n "$current_root" ]] || current_root="$(tmux display-message -p -t "$candidate" '#{pane_current_path}')"
    [[ "$current_root" == "$root" ]] && { printf '%s' "$candidate"; return 0; }
  done < <(tmux list-windows -t "$session" -F '#{window_id}'$'\t''#{window_name}' 2>/dev/null || true)
  return 1
}

activate_snapshot_shells() {
  [[ -s "$SNAPSHOT" ]] || return 0
  local window session name root pane sid profile agent command resolved current current_sid current_root window_id
  local started=0 skipped=0 duplicate=0
  local -A claimed=()
  while IFS= read -r window; do
    session="$(jq -r '.session' <<< "$window")"
    name="$(jq -r '.name' <<< "$window")"
    root="$(jq -r '.root' <<< "$window")"
    pane="$(jq -c '.pane' <<< "$window")"
    sid="$(jq -r '.sid // empty' <<< "$pane")"
    profile="$(jq -r 'if (.profile // "") != "" then .profile else .history_profile // empty end' <<< "$pane")"
    agent="$(agent_session_normalize_agent "$profile" 2>/dev/null || true)"
    debug_unavailable="$(jq -r '.debug_unavailable // false' <<< "$pane")"
    [[ -n "$profile" && -n "$agent" && -d "$root" ]] || continue
    if [[ -n "$sid" ]]; then
      shell_transcript_exists "$root" "$sid" "$agent" "$profile" || { ((skipped += 1)); continue; }
    elif [[ "$debug_unavailable" != true ]]; then
      continue
    fi
    profile_enabled_for_restore "$profile" "$([[ "$debug_unavailable" == true ]] && printf 1 || printf 0)" || { ((skipped += 1)); continue; }
    if [[ -n "$sid" && -n "${claimed[$sid]:-}" ]]; then
      ((duplicate += 1))
      runtime_log_warn tmux_persist 'duplicate session id not activated' "session_id=$sid" "window_name=$name"
      continue
    fi
    [[ -n "$sid" ]] && claimed["$sid"]=1
    window_id="$(snapshot_window_exists "$session" "$name" "$root" 2>/dev/null || true)"
    [[ -n "$window_id" ]] || continue
    current="$(tmux list-panes -t "$window_id" -F '#{pane_id}' 2>/dev/null | head -n 1)"
    [[ -n "$current" ]] || continue
    current_sid="$(tmux show-options -p -v -q -t "$current" @wezterm_agent_session_id 2>/dev/null || true)"
    current_root="$(tmux display-message -p -t "$current" '#{pane_current_path}' 2>/dev/null || true)"
    [[ "$current_sid" == "$sid" && "$current_root" == "$root" ]] || { ((skipped += 1)); continue; }
    if [[ "$debug_unavailable" == true ]]; then
      [[ "$(tmux show-window-options -v -t "$window_id" @wezdeck_debug_unavailable 2>/dev/null || true)" == 1 ]] || { ((skipped += 1)); continue; }
    fi
    case "$(tmux display-message -p -t "$current" '#{pane_current_command}')" in
      bash|zsh|sh) ;;
      *) continue ;;
    esac
    [[ -z "$(agent_for_pane "$current")" ]] || continue
    resolved="$(resolve_profile_resume_command "$REPO_ROOT" "$profile" "$root" 2>/dev/null || true)"
    [[ -n "$resolved" ]] || { ((skipped += 1)); continue; }
    command="$(pane_command "$root" agent "$profile" "$sid" "$debug_unavailable")"
    printf -v command 'bash %q %s' "$SCRIPT_DIR/primary-pane-wrapper.sh" "$command"
    tmux set-window-option -t "$window_id" -q @wezterm_window_agent_profile "$profile"
    tmux set-option -p -t "$current" -q @wezterm_pane_role "agent-cli:$profile"
    if tmux respawn-pane -k -t "$current" -c "$root" "$command"; then
      ((started += 1))
      runtime_log_info tmux_persist 'resumed existing shell conversation' "session_id=$sid" "profile=$profile" "pane_id=$current"
    else
      ((skipped += 1))
    fi
  done < <(jq -c '.sessions[] as $s | $s.windows[] | {session:$s.name,name,root,pane:.panes[0]}' "$SNAPSHOT")
  printf 'activated=%s skipped=%s duplicate=%s\n' "$started" "$skipped" "$duplicate"
}

# A systemd unit gets no WSL interop PATH, and the tmux server a cold
# restore starts hands its PATH to every restored pane, so wsl.exe, code and
# explorer.exe went missing there (2026-12-02). A wsl.exe child gets the
# PATH an interactive login would; borrow its Windows entries.
restore_interop_path() {
  local wsl=/mnt/c/Windows/System32/wsl.exe distro="${WSL_DISTRO_NAME:-}" unc="" interop="" entry added=0
  local -a entries=()
  [[ ":$PATH:" != *:/mnt/c/Windows/System32:* && -x "$wsl" ]] || return 0
  if [[ -z "$distro" ]]; then
    unc="$(wslpath -w / 2>/dev/null || true)"
    unc="${unc#\\\\*\\}"
    distro="${unc%%\\*}"
  fi
  interop="$(cd / && timeout 15 "$wsl" ${distro:+-d "$distro"} --cd / --exec printenv PATH 2>/dev/null | tr -d '\r' || true)"
  IFS=: read -ra entries <<< "$interop"
  for entry in "${entries[@]}"; do
    [[ "$entry" == /mnt/* && ":$PATH:" != *":$entry:"* ]] || continue
    PATH="$PATH:$entry"
    added=$((added + 1))
  done
  export PATH
  runtime_log_info tmux_persist 'restore interop path' "added=$added" "distro=$distro"
}

heal_transcript_tails() {
  # Before any agent resumes: a hard WSL stop leaves NUL tails that a resumed
  # agent would append after (transcript-tail-heal.py).
  local line healed=0 summary=""
  while IFS= read -r line; do
    case "$line" in
      healed\ *|skipped\ *)
        [[ "$line" == healed\ * ]] && ((healed += 1))
        runtime_log_info tmux_persist 'transcript tail healed' "result=${line%% *}" "detail=${line#* }"
        ;;
      summary\ *) summary="${line#summary }" ;;
    esac
  done < <(python3 -I "$SCRIPT_DIR/transcript-tail-heal.py" \
    "$HOME/.claude/projects" "$HOME"/.config/claude-profiles/*/projects \
    "${CODEX_HOME:-$HOME/.codex}/sessions" "$HOME/.grok/sessions" 2>/dev/null)
  runtime_log_info tmux_persist 'transcript tail scan' "healed=$healed" "summary=$summary"
}

restore_snapshot() {
  restore_interop_path
  heal_transcript_tails
  [[ -s "$SNAPSHOT" ]] || { runtime_log_info tmux_persist 'restore skipped: no snapshot'; return 0; }
  jq -e '.version == 1 and (.sessions | type == "array")' "$SNAPSHOT" >/dev/null || {
    runtime_log_error tmux_persist 'restore refused invalid snapshot' "file=$SNAPSHOT"
    return 1
  }
  local row session workspace windows window root name index window_id command pane kind profile
  local pane_id first_pane active_window="" active_pane=""
  local created=0 skipped=0 duplicate=0 dormant=0 sid=""
  local -A launched_ids=()
  while IFS= read -r row; do
    session="$(jq -r '.name' <<< "$row")"
    workspace="$(jq -r '.workspace' <<< "$row")"
    [[ "$session" =~ ^[A-Za-z0-9_-]+$ ]] || { ((skipped += 1)); continue; }
    if tmux has-session -t "=$session" 2>/dev/null; then
      if [[ "$(tmux_worktree_session_metadata "$session" @wezterm_session_role)" != managed ]]; then
        case "$session" in
          wezterm_*|wezdeck_recovered_*|worktree_task_task_*) tmux_worktree_set_session_metadata "$session" "$workspace" managed ;;
          *)
            runtime_log_warn tmux_persist 'session name occupied by unmanaged session' "session_name=$session"
            ((skipped += 1))
            continue
            ;;
        esac
      fi
    fi
    windows="$(jq -c '.windows[]' <<< "$row")"
    [[ -n "$windows" ]] || continue
    active_window=""
    while IFS= read -r window; do
      root="$(jq -r '.root' <<< "$window")"
      name="$(jq -r '.name' <<< "$window")"
      index="$(jq -r '.index' <<< "$window")"
      [[ "$root" == /* && -d "$root" && "$index" =~ ^[0-9]+$ ]] || { ((skipped += 1)); continue; }
      window_id="$(snapshot_window_exists "$session" "$name" "$root" 2>/dev/null || true)"
      if [[ -n "$window_id" ]]; then
        ((skipped += 1))
        continue
      fi
      pane="$(pane_restore_plan "$(jq -c '.panes[0]' <<< "$window")" "$root")"
      kind="$(jq -r '.kind' <<< "$pane")"
      profile="$(jq -r '.profile' <<< "$pane")"
      sid="$(jq -r '.sid // empty' <<< "$pane")"
      if [[ -n "$sid" && -n "${launched_ids[$sid]:-}" ]]; then
        pane="$(jq -c '.kind="shell" | .profile="" | .sid="" | .history_agent="" | .history_profile=""' <<< "$pane")"
        kind=shell
        profile=""
        ((duplicate += 1))
        runtime_log_warn tmux_persist 'duplicate session id kept as shell' "session_id=$sid" "window_name=$name"
      elif [[ -n "$sid" ]]; then
        launched_ids["$sid"]=1
      fi
      command="$(pane_command "$root" "$kind" "$profile" "$(jq -r '.sid // empty' <<< "$pane")" "$(jq -r '.debug_unavailable // false' <<< "$pane")")"
      if [[ "$kind" == agent && -n "$profile" ]]; then
        printf -v command 'bash %q %s' "$SCRIPT_DIR/primary-pane-wrapper.sh" "$command"
      fi
      if tmux has-session -t "=$session" 2>/dev/null; then
        if tmux list-windows -t "$session" -F '#{window_index}' | grep -Fxq "$index"; then
          window_id="$(tmux new-window -d -P -F '#{window_id}' -t "$session:" -n "$name" -c "$root" "$command")"
        else
          window_id="$(tmux new-window -d -P -F '#{window_id}' -t "$session:$index" -n "$name" -c "$root" "$command")"
        fi
      else
        window_id="$(tmux new-session -d -P -F '#{window_id}' -s "$session" -n "$name" -c "$root" "$command")"
        tmux_worktree_set_session_metadata "$session" "$workspace" managed
        if [[ -f "$REPO_ROOT/tmux.conf" ]]; then
          tmux_worktree_ensure_tmux_config_loaded "$REPO_ROOT/tmux.conf" "$REPO_ROOT"
        fi
      fi
      tmux_worktree_set_window_metadata "$window_id" managed_primary "$root" "$name" "$command" single
      first_pane="$(tmux list-panes -t "$window_id" -F '#{pane_id}' | head -n 1)"
      tmux set-window-option -t "$window_id" -q @wezterm_window_primary_pane "$first_pane"
      if [[ "$(jq -r '.debug_unavailable // false' <<< "$pane")" == true ]]; then
        tmux set-window-option -t "$window_id" -q @wezdeck_debug_unavailable 1
      fi
      if [[ "$kind" == agent && -n "$profile" ]]; then
        tmux set-window-option -t "$window_id" -q @wezterm_window_agent_profile "$profile"
        tmux set-option -p -t "$first_pane" -q @wezterm_pane_role "agent-cli:$profile"
      fi
      [[ "$(jq -r '.dormant // false' <<< "$pane")" == true ]] && ((dormant += 1))
      restore_pane_state "$pane" "$root" primary "$session" "$window_id" "$name" "$first_pane"
      active_pane="$first_pane"
      pane="$(jq -c '.panes[1] // empty' <<< "$window")"
      [[ -n "$pane" ]] && pane="$(pane_restore_plan "$pane" "$root")"
      if [[ -n "$pane" ]]; then
        kind="$(jq -r '.kind' <<< "$pane")"
        profile="$(jq -r '.profile' <<< "$pane")"
        command="$(pane_command "$root" "$kind" "$profile" "$(jq -r '.sid // empty' <<< "$pane")" "$(jq -r '.debug_unavailable // false' <<< "$pane")")"
        pane_id="$(tmux split-window -d -h -P -F '#{pane_id}' -t "$first_pane" -c "$root" "$command")"
        if [[ "$kind" == agent && -n "$profile" ]]; then
          tmux set-option -p -t "$pane_id" -q @wezterm_pane_role "agent-cli:$profile"
        fi
        [[ "$(jq -r '.dormant // false' <<< "$pane")" == true ]] && ((dormant += 1))
        restore_pane_state "$pane" "$root" secondary "$session" "$window_id" "$name" "$pane_id"
        [[ "$(jq -r '.active' <<< "$pane")" == true ]] && active_pane="$pane_id"
      fi
      tmux select-pane -t "$active_pane"
      ((created += 1))
      if [[ "$(jq -r '.active' <<< "$window")" == true ]]; then
        active_window="$window_id"
      fi
    done <<< "$windows"
    [[ -n "$active_window" ]] && tmux select-window -t "$active_window"
  done < <(jq -c '.sessions[]' "$SNAPSHOT")
  runtime_log_info tmux_persist 'restored managed sessions' "created=$created" "skipped=$skipped" "duplicate=$duplicate" "dormant=$dormant" "file=$SNAPSHOT"
  printf 'created=%s skipped=%s duplicate=%s dormant=%s\n' "$created" "$skipped" "$duplicate" "$dormant"
  # No activate here: shells with a conversation stay dormant until the Web
  # opens them. `activate` remains the operator command to start them all.
  reconcile_live_sessions
}

bind_existing_attention() {
  local sid="$1" socket="$2" session="$3" window="$4" name="$5" pane="$6"
  local lock current next
  lock="$(attention_state_lock_path)"
  (
    flock -x 8
    current="$(attention_state_read)"
    jq -e --arg sid "$sid" '.entries[$sid] | type == "object"' <<< "$current" >/dev/null || exit 1
    jq -e --arg sid "$sid" --arg socket "$socket" --arg pane "$pane" '
      [.entries // {} | to_entries[] | select(.key != $sid and .value.tmux_socket == $socket and .value.tmux_pane == $pane)] | length == 0
    ' <<< "$current" >/dev/null || exit 1
    next="$(jq -c --arg sid "$sid" --arg socket "$socket" --arg session "$session" \
      --arg window "$window" --arg name "$name" --arg pane "$pane" '
      .entries[$sid] |= (.tmux_socket=$socket | .tmux_session=$session |
        .tmux_window=$window | .tmux_window_name=$name | .tmux_pane=$pane |
        .wezterm_pane_id="" | del(.restart_pending))
    ' <<< "$current")" || exit 1
    [[ "$next" == "$current" ]] || {
      AGENT_ATTENTION_AUDIT_OP=crash_rebind \
        AGENT_ATTENTION_AUDIT_SESSION_ID="$sid" \
        attention_state_write "$next"
    }
  ) 8>"$lock"
}

reconcile_live_sessions() {
  local pane cwd root profile agent sid socket session window name slot pin old old_socket old_pin count=0
  local attention_json="" coords="" discovered=0
  [[ -f "$ATTENTION_FILE" ]] || return 0
  attention_json="$(attention_state_read)"
  while IFS= read -r pane; do
    [[ -n "$pane" ]] || continue
    profile="$(agent_for_pane "$pane")"
    [[ -n "$profile" ]] || continue
    cwd="$(tmux display-message -p -t "$pane" '#{pane_current_path}')"
    root="$(git -C "$cwd" rev-parse --show-toplevel 2>/dev/null || true)"
    [[ -n "$root" && -d "$root" ]] || continue
    coords="$(tmux display-message -p -t "$pane" '#{socket_path}|#{session_name}|#{window_id}|#{window_name}')"
    IFS='|' read -r socket session window name <<< "$coords"
    [[ -n "$socket" && -n "$session" && -n "$window" ]] || continue
    sid="$(tmux show-options -p -v -t "$pane" @wezterm_agent_session_id 2>/dev/null || true)"
    # A restart renumbers panes, so an entry naming this pane may belong to
    # another session that moved away; only an entry for this pane's own pin
    # (or any entry, when the pane has no pin) means it is already bound.
    old="$(jq -r --arg socket "$socket" --arg pane "$pane" --arg sid "$sid" \
      '[.entries // {} | to_entries[] | select(.value.tmux_socket == $socket and .value.tmux_pane == $pane)
        | select($sid == "" or .key == $sid)] | length' <<< "$attention_json")"
    [[ "$old" == 0 ]] || continue
    discovered=0
    if ! agent_session_id_usable "$sid"; then
      sid="$(pending_session_for_pane "$pane" true)"
      if [[ -n "$sid" ]]; then
        rebind_pending_session "$sid" "$socket" "$session" "$window" "$name" "$pane" || continue
        attention_json="$(attention_state_read)"
        continue
      fi
      [[ -n "$(git -C "$root" status --porcelain=v1 2>/dev/null)" ]] || continue
      case "$profile" in
        grok) sid="$(agent_session_discover_latest_grok "$root" '' 31536000 2>/dev/null || true)"; discovered=1 ;;
        *) sid="" ;;
      esac
    fi
    if ! agent_session_id_usable "$sid"; then
      runtime_log_warn tmux_persist 'live agent has no verified session id' \
        "pane_id=$pane" "worktree_root=$root" "agent=$profile"
      continue
    fi
    [[ ! -e "$ATTENTION_FILE.closed-sessions/$sid" ]] || continue
    if (( discovered )); then
      old="$(jq -r --arg sid "$sid" '[.recent[]? | select(.session_id == $sid)] | length' <<< "$attention_json")"
      [[ "$old" == 0 ]] || continue
    fi
    old="$(jq -r --arg sid "$sid" '.entries[$sid].tmux_pane // empty' <<< "$attention_json")"
    if [[ -n "$old" && "$old" != "$pane" ]]; then
      old_socket="$(jq -r --arg sid "$sid" '.entries[$sid].tmux_socket // empty' <<< "$attention_json")"
      old_pin="$(tmux -S "$old_socket" display-message -p -t "$old" '#{@wezterm_agent_session_id}' 2>/dev/null || true)"
      [[ "$old_pin" != "$sid" ]] || continue
    fi
    slot="$(agent_session_slot_for_pane "$pane" 2>/dev/null || true)"
    pin="$(agent_session_pin_get "$root" "$slot" "$pane" 2>/dev/null || true)"
    if [[ -z "$pin" ]]; then
      agent_session_pin_pane "$pane" "$sid" "$profile" "$root"
    else
      tmux set-option -p -t "$pane" -q @wezterm_agent_session_id "$sid"
    fi
    agent="$(agent_session_normalize_agent "$profile" 2>/dev/null || true)"
    [[ -n "$agent" ]] || continue
    if jq -e --arg sid "$sid" '.entries[$sid] | type == "object"' <<< "$attention_json" >/dev/null; then
      bind_existing_attention "$sid" "$socket" "$session" "$window" "$name" "$pane" || continue
    else
      attention_state_upsert "$sid" "" "$socket" "$session" "$window" "$pane" \
        idle 'restored from tmux' "$(git -C "$root" branch --show-current 2>/dev/null || true)" \
        "" "" "$agent" "$name"
    fi
    ((count += 1))
    runtime_log_info tmux_persist 'reconciled live agent session' \
      "session_id=$sid" "pane_id=$pane" "worktree_root=$root" "agent=$agent" "discovered=$discovered"
    attention_json="$(attention_state_read)"
  done < <(tmux list-panes -a -F '#{pane_id}' 2>/dev/null || true)
  printf 'imported=%s\n' "$count"
}

restore_pane_state() {
  local pane="$1" root="$2" slot="$3" session="$4" window="$5" name="$6" pane_id="$7"
  local sid profile status started history_agent history_profile debug_unavailable socket
  sid="$(jq -r '.sid' <<< "$pane")"
  profile="$(jq -r '.profile' <<< "$pane")"
  status="$(jq -r '.status' <<< "$pane")"
  started="$(jq -r '.turn_started' <<< "$pane")"
  history_agent="$(jq -r '.history_agent // empty' <<< "$pane")"
  history_profile="$(jq -r '.history_profile // .history_agent // empty' <<< "$pane")"
  debug_unavailable="$(jq -r '.debug_unavailable // false' <<< "$pane")"
  if [[ "$debug_unavailable" == true ]]; then
    tmux set-window-option -t "$window" -q @wezdeck_debug_unavailable 1
    tmux set-option -p -t "$pane_id" -q @wezdeck_debug_unavailable 1
  fi
  [[ -n "$sid" && "$sid" != null ]] || return 0
  if [[ "$sid" == pending-* ]]; then
    if [[ "$profile" != "" ]]; then
      socket="$(tmux display-message -p -t "$pane_id" '#{socket_path}')"
      rebind_pending_session "$sid" "$socket" "$session" "$window" "$name" "$pane_id"
    fi
    return 0
  fi
  tmux set-option -p -t "$pane_id" -q @wezterm_agent_session_id "$sid"
  if [[ -n "$history_agent" ]] && shell_transcript_exists "$root" "$sid" "$history_agent" "$history_profile"; then
    tmux set-option -p -t "$pane_id" -q @wezterm_pane_role "agent-cli:$history_profile"
    if [[ "$(jq -r '.dormant // false' <<< "$pane")" == true ]]; then
      tmux set-option -p -t "$pane_id" -q @wezdeck_dormant 1
    fi
    socket="$(tmux display-message -p -t "$pane_id" '#{socket_path}')"
    if jq -e --arg sid "$sid" '.entries[$sid] | type == "object"' "$ATTENTION_FILE" >/dev/null 2>&1; then
      bind_existing_attention "$sid" "$socket" "$session" "$window" "$name" "$pane_id" || true
    else
      attention_state_upsert "$sid" "" "$socket" "$session" "$window" "$pane_id" \
        idle 'restored shell conversation' "$(git -C "$root" branch --show-current 2>/dev/null || true)" \
        "" "" "$history_agent" "$name"
    fi
  fi
  if [[ "$status" == running || "$status" == waiting ]] && [[ "$started" =~ ^[0-9]+$ ]]; then
    tmux set-option -p -t "$pane_id" -q @wezdeck_interrupted_turn "$sid/$started"
    rebind_interrupted "$sid" "$session" "$window" "$name" "$pane_id" "$started" || true
  fi
}

rebind_interrupted() {
  local sid="$1" session="$2" window="$3" name="$4" pane="$5" started="$6"
  local lock current next socket
  [[ -f "$ATTENTION_FILE" ]] || return 0
  socket="$(tmux display-message -p -t "$pane" '#{socket_path}' 2>/dev/null || true)"
  [[ -n "$socket" ]] || return 0
  lock="$(attention_state_lock_path)"
  (
    flock -x 8
    current="$(attention_state_read)"
    next="$(jq -c --arg sid "$sid" --arg session "$session" \
      --arg window "$window" --arg name "$name" --arg pane "$pane" \
      --arg socket "$socket" --arg started "$started" '
      if ((.entries[$sid].status // "") == "running" or (.entries[$sid].status // "") == "waiting")
        and ((.entries[$sid].turn_started // .entries[$sid].ts // 0 | tostring) == $started)
      then .entries[$sid] |= (.tmux_session = $session | .tmux_window = $window
        | .tmux_window_name = $name | .tmux_pane = $pane | .tmux_socket = $socket
        | .wezterm_pane_id = "" | .status = "idle"
        | del(.running_kind, .waiting_kind, .bg, .restart_pending))
      else . end
    ' <<< "$current")" || return 0
    [[ "$next" != "$current" ]] || return 0
    AGENT_ATTENTION_AUDIT_OP=crash_restore \
      AGENT_ATTENTION_AUDIT_SESSION_ID="$sid" \
      AGENT_ATTENTION_AUDIT_STATUS=interrupted \
      attention_state_write "$next"
    runtime_log_info tmux_persist 'rebound interrupted turn' "session_id=$sid" "pane=$pane"
  ) 8>"$lock"
}

if [[ "${2:-}" != --locked ]]; then
  mkdir -p "$(dirname "$LOCK")"
  # flock owns the lock in its parent; -o keeps the fd out of the tmux
  # server and its long-lived panes.
  exec flock -x -o "$LOCK" bash "$0" "$MODE" --locked
fi
case "$MODE" in
  save) save_snapshot ;;
  restore) restore_snapshot ;;
  activate) activate_snapshot_shells ;;
  reconcile) reconcile_live_sessions ;;
  heal) heal_transcript_tails ;;
  status) if [[ -f "$SNAPSHOT" ]]; then jq '{saved_at,sessions:(.sessions|length),windows:([.sessions[].windows[]]|length)}' "$SNAPSHOT"; else printf 'no snapshot\n'; fi ;;
esac
