#!/usr/bin/env bash
# Resolve / pin the agent conversation id for a managed pane (primary or secondary).
#
# Preference order for id (first usable wins):
#   1. WEZDECK_RESUME_SESSION_ID (caller injection, e.g. F5 pre-respawn)
#   2. tmux pane option @wezterm_agent_session_id (survives respawn-pane; dies with pane)
#   3. durable pin file keyed by cwd + tmux session + window index/name + slot
#   4. attention.json live / recent[] for (socket, session, pane) ONLY when the
#      entry's tmux_window_name matches the current window_name — pane ids are
#      recycled inside one tmux server, so a bare pane match can steal another
#      worktree's conversation (e.g. Alt+g create of dev-investigation
#      reusing %N that previously hosted dev-infra).
#   5. window option @wezterm_primary_agent_session_id (legacy primary compat)
#
# Ctrl+n `/new` unpins the discarded id, then best-effort pins the *new*
# session (Grok: newest dir under ~/.grok/sessions/<urlencoded-cwd>/).
# `/clear` SessionStart pane-evict unpins then pins the payload's new id.
# F5 typed-resumes whatever is currently pinned — the live conversation.
#
# When nothing usable remains, callers fall through to cwd-scoped CLI continue
# (`claude --continue` / `codex resume --last` / `grok --continue`).
#
# Rejects attention fallback keys (`pane:<N>`) — those are not CLI resume ids.
# Sourced by agent-resume.sh / agent-launcher.sh / tmux-reset F5 / ensure_window_panes.

set -u

__AGENT_SESSION_RESOLVE_DIR="$(cd "$(dirname "${BASH_SOURCE[0]:-$0}")" && pwd)"
# flock / date fallbacks on macOS (pin writes lock before any other lib loads)
. "$__AGENT_SESSION_RESOLVE_DIR/posix-compat-lib.sh"

agent_session_id_usable() {
  local sid="${1:-}"
  [[ -n "$sid" ]] || return 1
  case "$sid" in
    pane:*|pending-*) return 1 ;;
  esac
  return 0
}

# Claude Code project-dir encoding: absolute cwd with every `/` and `.`
# turned into `-` (so `/home/u/work/.worktrees/x` →
# `-home-u-work--worktrees-x`). Transcripts live at
# `~/.claude/projects/<encoded>/<session-id>.jsonl`.
agent_session_claude_project_dir_name() {
  local cwd="${1:-}"
  local abs=""
  [[ -n "$cwd" ]] || return 1
  if [[ -d "$cwd" ]]; then
    abs="$(cd "$cwd" 2>/dev/null && pwd -P || true)"
  fi
  [[ -n "$abs" ]] || abs="$cwd"
  abs="${abs//\//-}"
  abs="${abs//./-}"
  printf '%s' "$abs"
}

# True when a Claude typed --resume <id> can actually load a transcript for
# this cwd. A durable pin can outlive the jsonl (only a .wakatime sidecar
# left); resuming that id exits immediately and the pane-wrapper drops the
# user into a login shell — "进不去 agent".
agent_session_claude_transcript_exists() {
  local sid="${1:-}" cwd="${2:-}"
  local encoded="" path=""
  agent_session_id_usable "$sid" || return 1
  encoded="$(agent_session_claude_project_dir_name "$cwd" 2>/dev/null || true)"
  [[ -n "$encoded" ]] || return 1
  path="${CLAUDE_CONFIG_DIR:-${HOME:-}/.claude}/projects/${encoded}/${sid}.jsonl"
  [[ -f "$path" && -s "$path" ]]
}

# Drop pane + window + durable pins for a stale typed id so the next boot
# falls through to cwd-scoped --continue / fresh instead of retrying it.
agent_session_forget_typed_id() {
  local sid="${1:-}" pane_id="${2:-}" cwd="${3:-}"
  local slot=""
  agent_session_id_usable "$sid" || return 0
  agent_session_pin_clear_session "$sid" || true
  if [[ -n "$pane_id" ]]; then
    tmux set-option -p -t "$pane_id" -u @wezterm_agent_session_id 2>/dev/null || true
    slot="$(agent_session_slot_for_pane "$pane_id" 2>/dev/null || true)"
    if [[ "$slot" == "primary" ]]; then
      tmux set-window-option -t "$pane_id" -u @wezterm_primary_agent_session_id 2>/dev/null || true
    fi
    if [[ -z "$cwd" ]]; then
      cwd="$(tmux display-message -p -t "$pane_id" '#{pane_current_path}' 2>/dev/null || true)"
    fi
    if [[ -n "$cwd" && -n "$slot" ]]; then
      agent_session_pin_clear "$cwd" "$slot" "$pane_id" || true
    fi
  elif [[ -n "$cwd" ]]; then
    agent_session_pin_clear "$cwd" "primary" || true
    agent_session_pin_clear "$cwd" "secondary" || true
  fi
}

agent_session_normalize_agent() {
  local raw="${1:-}"
  case "$raw" in
    claude|claude-sub2api|claude_sub2api|claude-kimi|claude_kimi) printf 'claude\n' ;;
    codex) printf 'codex\n' ;;
    grok) printf 'grok\n' ;;
    agy) printf 'agy\n' ;;
    *) return 1 ;;
  esac
}

agent_session_pins_path() {
  if [[ -n "${WEZDECK_AGENT_SESSION_PINS_PATH:-}" ]]; then
    printf '%s' "$WEZDECK_AGENT_SESSION_PINS_PATH"
    return 0
  fi
  # shellcheck disable=SC1091
  . "$__AGENT_SESSION_RESOLVE_DIR/wsl-runtime-paths-lib.sh" 2>/dev/null || true
  if [[ -n "${WSL_AGENT_SESSION_PINS_FILE:-}" ]]; then
    printf '%s' "$WSL_AGENT_SESSION_PINS_FILE"
    return 0
  fi
  printf '%s' "${XDG_STATE_HOME:-$HOME/.local/state}/wezterm-runtime/state/agent-session-pins.json"
}

agent_session_canonicalize_cwd() {
  local cwd="${1:-}"
  local abs=""
  [[ -n "$cwd" ]] || return 1
  if [[ -d "$cwd" ]]; then
    abs="$(cd "$cwd" 2>/dev/null && pwd -P || true)"
  fi
  [[ -n "$abs" ]] || abs="$cwd"
  printf '%s' "$abs"
}

# primary | secondary — based on window primary marker / leftmost pane.
agent_session_slot_for_pane() {
  local pane_id="${1:-}"
  local window_id="" primary=""
  [[ -n "$pane_id" ]] || return 1
  window_id="$(tmux display-message -p -t "$pane_id" '#{window_id}' 2>/dev/null || true)"
  [[ -n "$window_id" ]] || return 1
  primary="$(tmux show-window-options -t "$window_id" -v @wezterm_window_primary_pane 2>/dev/null || true)"
  if [[ -n "$primary" ]] \
    && ! tmux list-panes -t "$window_id" -F '#{pane_id}' 2>/dev/null | grep -Fxq "$primary"; then
    primary=""
  fi
  if [[ -z "$primary" ]]; then
    primary="$(tmux list-panes -t "$window_id" -F '#{pane_id}|#{pane_left}' 2>/dev/null \
      | sort -t '|' -k2,2n | head -n 1 | cut -d '|' -f1)"
  fi
  if [[ -n "$primary" && "$pane_id" == "$primary" ]]; then
    printf 'primary\n'
  else
    printf 'secondary\n'
  fi
}

agent_session_pin_key() {
  local cwd="${1:-}" slot="${2:-}" pane_id="${3:-}"
  local abs="" scope=""
  abs="$(agent_session_canonicalize_cwd "$cwd" 2>/dev/null || true)"
  [[ -n "$abs" && -n "$slot" ]] || return 1
  if [[ -n "$pane_id" ]]; then
    scope="$(tmux display-message -p -t "$pane_id" '#{session_name}|#{window_index}|#{window_name}' 2>/dev/null || true)"
    [[ "$scope" == *'|'* ]] || return 1
    printf '%s\t%s\t%s' "$abs" "$scope" "$slot"
    return 0
  fi
  printf '%s\t%s' "$abs" "$slot"
}

# A pre-window-scope pin is only safe when this cwd has one tmux window.
agent_session_legacy_pin_safe() {
  local cwd="${1:-}" pane_id="${2:-}" window="" path=""
  local -A windows=()
  [[ -n "$pane_id" ]] || return 0
  while IFS='|' read -r window path; do
    [[ "$path" == "$cwd" && -n "$window" ]] || continue
    windows["$window"]=1
    ((${#windows[@]} <= 1)) || return 1
  done < <(tmux list-panes -a -F '#{window_id}|#{pane_current_path}' 2>/dev/null)
  ((${#windows[@]} == 1))
}

# Print "session_id<TAB>agent" or empty.
agent_session_pin_get() {
  local cwd="${1:-}" slot="${2:-}" pane_id="${3:-}"
  local path key="" legacy=""
  path="$(agent_session_pins_path)"
  [[ -f "$path" ]] || return 0
  command -v jq >/dev/null 2>&1 || return 0
  key="$(agent_session_pin_key "$cwd" "$slot" "$pane_id" 2>/dev/null || true)"
  [[ -n "$key" ]] || return 0
  if [[ -n "$pane_id" ]] && ! jq -e --arg k "$key" '(.pins // {})[$k] != null' "$path" >/dev/null 2>&1; then
    agent_session_legacy_pin_safe "$cwd" "$pane_id" || return 0
    legacy="$(agent_session_pin_key "$cwd" "$slot" 2>/dev/null || true)"
    [[ -n "$legacy" ]] && key="$legacy"
  fi
  jq -r --arg k "$key" '
    ((.pins // {})[$k] // empty) as $p
    | if ($p|type) == "object"
        and (($p.session_id // "") != "")
        and (($p.session_id // "") | startswith("pane:") | not)
        and (($p.agent // "") != "")
      then "\($p.session_id)\t\($p.agent)"
      else empty end
  ' "$path" 2>/dev/null || true
}

agent_session_pin_put() {
  local cwd="${1:-}" slot="${2:-}" sid="${3:-}" agent="${4:-}" pane_id="${5:-}"
  local path dir key="" legacy="" tmp="" normalized="" now_ms=""
  agent_session_id_usable "$sid" || return 0
  normalized="$(agent_session_normalize_agent "$agent" 2>/dev/null || true)"
  [[ -n "$normalized" ]] || return 0
  key="$(agent_session_pin_key "$cwd" "$slot" "$pane_id" 2>/dev/null || true)"
  [[ -n "$key" ]] || return 0
  if [[ -n "$pane_id" ]]; then
    legacy="$(agent_session_pin_key "$cwd" "$slot" 2>/dev/null || true)"
  fi
  path="$(agent_session_pins_path)"
  dir="${path%/*}"
  mkdir -p "$dir" 2>/dev/null || true
  now_ms="$(date +%s%3N 2>/dev/null || date +%s)"
  command -v jq >/dev/null 2>&1 || return 0
  (
    flock -w 2 9 || exit 0
    if [[ -f "$path" ]] && jq -e . "$path" >/dev/null 2>&1; then
      :
    else
      printf '%s\n' '{"version":1,"pins":{}}' > "$path"
    fi
    tmp="${path}.tmp.$$"
    jq --arg k "$key" --arg legacy "$legacy" --arg sid "$sid" --arg agent "$normalized" \
      --argjson ts "$now_ms" --arg slot "$slot" --arg cwd "$cwd" '
      .version = 1
      | .pins = (.pins // {})
      | if $legacy != "" then del(.pins[$legacy]) else . end
      | .pins[$k] = {
          session_id: $sid,
          agent: $agent,
          slot: $slot,
          cwd: $cwd,
          updated_ts: $ts
        }
    ' "$path" > "$tmp" 2>/dev/null && mv -f "$tmp" "$path"
    rm -f "$tmp" 2>/dev/null || true
  ) 9>"${path}.lock"
}

agent_session_pin_clear() {
  local cwd="${1:-}" slot="${2:-}" pane_id="${3:-}"
  local path key="" legacy="" tmp=""
  path="$(agent_session_pins_path)"
  [[ -f "$path" ]] || return 0
  command -v jq >/dev/null 2>&1 || return 0
  key="$(agent_session_pin_key "$cwd" "$slot" "$pane_id" 2>/dev/null || true)"
  [[ -n "$key" ]] || return 0
  if [[ -n "$pane_id" ]]; then
    legacy="$(agent_session_pin_key "$cwd" "$slot" 2>/dev/null || true)"
  fi
  (
    flock -w 2 9 || exit 0
    tmp="${path}.tmp.$$"
    jq --arg k "$key" --arg legacy "$legacy" '
      del(.pins[$k]) | if $legacy != "" then del(.pins[$legacy]) else . end
    ' "$path" > "$tmp" 2>/dev/null && mv -f "$tmp" "$path"
    rm -f "$tmp" 2>/dev/null || true
  ) 9>"${path}.lock"
}

# Drop every durable pin whose session_id matches. Used when pane_current_path
# at pane-died time has already fallen back to $HOME and no longer matches the
# worktree key the pin was stored under.
agent_session_pin_clear_session() {
  local sid="${1:-}"
  local path tmp=""
  agent_session_id_usable "$sid" || return 0
  path="$(agent_session_pins_path)"
  [[ -f "$path" ]] || return 0
  command -v jq >/dev/null 2>&1 || return 0
  (
    flock -w 2 9 || exit 0
    tmp="${path}.tmp.$$"
    jq --arg sid "$sid" '
      .pins = ((.pins // {}) | with_entries(select(.value.session_id != $sid)))
    ' "$path" > "$tmp" 2>/dev/null && mv -f "$tmp" "$path"
    rm -f "$tmp" 2>/dev/null || true
  ) 9>"${path}.lock"
}

# Secondary pane mode: agent vs shell (current process), not durable pins.
# Returns 0 when the pane is still in agent state (non-shell leaf, or a
# shell/wrapper with an agent descendant). Returns 1 for plain shell —
# the state after Ctrl+C / quit / wrapper fallback.
agent_session_secondary_in_agent_state() {
  local pane_id="${1:-}"
  local cmd=""
  [[ -n "$pane_id" ]] || return 1
  cmd="$(tmux display-message -p -t "$pane_id" '#{pane_current_command}' 2>/dev/null || true)"
  case "$cmd" in
    bash|zsh|sh|fish|"")
      if agent_session_detect_agent_from_cmdline "$pane_id" 2>/dev/null; then
        return 0
      fi
      return 1
      ;;
    *)
      return 0
      ;;
  esac
}

# Secondary pane voluntary exit (pane-died / wrapper fallback after Ctrl+C
# or agent return): drop every typed-resume source so a later F5 stays a
# login shell. Primary keeps pins — F5 is the intentional bring-back path
# there. Also clears @wezterm_pane_role / @wezterm_agent_profile on
# secondary (unlike /new, which keeps the same agent identity for a new id).
# Always returns 0.
agent_session_release_secondary_on_exit() {
  local pane_id="${1:-}"
  local cwd="${2:-}"
  local slot="" tmux_socket="" tmux_session="" tmux_pane=""
  local prev_sid="" prev_agent="" window_root=""

  [[ -n "$pane_id" ]] || return 0
  slot="$(agent_session_slot_for_pane "$pane_id" 2>/dev/null || true)"
  [[ "$slot" == "secondary" ]] || return 0

  # pane-died often reports a stale/empty pane_current_path; fall back to the
  # window's durable worktree root before pin clear.
  if [[ -z "$cwd" || ! -d "$cwd" ]]; then
    cwd="$(tmux display-message -p -t "$pane_id" '#{pane_current_path}' 2>/dev/null || true)"
  fi
  if [[ -z "$cwd" || ! -d "$cwd" ]]; then
    window_root="$(tmux show-window-options -t "$pane_id" -v -q @wezterm_window_root 2>/dev/null || true)"
    if [[ -n "$window_root" && -d "$window_root" ]]; then
      cwd="$window_root"
    fi
  fi
  prev_sid="$(agent_session_resolve_for_pane "$pane_id" 2>/dev/null || true)"
  prev_agent="$(agent_session_agent_for_pane "$pane_id" 2>/dev/null || true)"

  agent_session_unpin_pane "$pane_id" "$cwd" || true
  # Belt-and-suspenders: pane path at death may not match the worktree key
  # the durable pin was stored under (HOME fallback in pane-exit-keep).
  if agent_session_id_usable "${prev_sid:-}"; then
    agent_session_pin_clear_session "$prev_sid" || true
  fi
  tmux set-option -p -t "$pane_id" -u @wezterm_pane_role 2>/dev/null || true
  tmux set-option -p -t "$pane_id" -u @wezterm_agent_profile 2>/dev/null || true
  tmux set-option -p -t "$pane_id" -u @wezterm_agent_discarded_session_id 2>/dev/null || true

  # shellcheck disable=SC1091
  . "$__AGENT_SESSION_RESOLVE_DIR/attention-state-lib.sh" 2>/dev/null || true
  if declare -F attention_state_forget_pane >/dev/null 2>&1; then
    tmux_socket="$(tmux display-message -p -t "$pane_id" '#{socket_path}' 2>/dev/null || true)"
    tmux_session="$(tmux display-message -p -t "$pane_id" '#{session_name}' 2>/dev/null || true)"
    tmux_pane="$(tmux display-message -p -t "$pane_id" '#{pane_id}' 2>/dev/null || true)"
    [[ -n "$tmux_pane" ]] || tmux_pane="$pane_id"
    attention_state_forget_pane "$tmux_socket" "$tmux_session" "$tmux_pane" \
      2>/dev/null || true
  fi

  if command -v runtime_log_info >/dev/null 2>&1; then
    runtime_log_info workspace "secondary agent exit released typed resume" \
      "pane_id=$pane_id" \
      "cwd=${cwd:-}" \
      "prev_session_id=${prev_sid:-}" \
      "prev_agent=${prev_agent:-}" || true
  fi
  return 0
}

# Drop every typed-resume source for a pane after `/new` or `/clear`.
# Without this, F5 still resolves the discarded conversation via pane
# option → durable pin → window pin (attention is cleared separately).
# Keeps @wezterm_agent_profile / @wezterm_pane_role — same agent, new id.
# Always returns 0 so callers under `set -e` keep running.
agent_session_unpin_pane() {
  local pane_id="${1:-}"
  local cwd="${2:-}"
  local slot=""

  [[ -n "$pane_id" ]] || return 0

  tmux set-option -p -t "$pane_id" -u @wezterm_agent_session_id 2>/dev/null || true

  slot="$(agent_session_slot_for_pane "$pane_id" 2>/dev/null || true)"
  if [[ "$slot" == "primary" ]]; then
    tmux set-window-option -t "$pane_id" -u @wezterm_primary_agent_session_id 2>/dev/null || true
  fi

  if [[ -z "$cwd" ]]; then
    cwd="$(tmux display-message -p -t "$pane_id" '#{pane_current_path}' 2>/dev/null || true)"
  fi
  if [[ -n "$cwd" && -n "$slot" ]]; then
    agent_session_pin_clear "$cwd" "$slot" "$pane_id" || true
  fi
  return 0
}

# Newest *recent* Grok session id for a worktree cwd.
# Grok stores sessions under ~/.grok/sessions/<urlencoded-cwd>/<session-id>/.
# $2 = exclude id (discarded pre-/new). $3 = max age seconds (default 8) so
# we do not steal a sibling pane's older session in the same cwd.
agent_session_discover_latest_grok() {
  local cwd="${1:-}" exclude="${2:-}" max_age_s="${3:-8}"
  local enc="" root="" entry="" now_s="" mtime_s=""
  [[ -n "$cwd" ]] || return 0
  if command -v python3 >/dev/null 2>&1; then
    enc="$(python3 -c 'import urllib.parse,sys; print(urllib.parse.quote(sys.argv[1], safe=""))' "$cwd" 2>/dev/null || true)"
  fi
  [[ -n "$enc" ]] || return 0
  root="${HOME}/.grok/sessions/${enc}"
  [[ -d "$root" ]] || return 0
  now_s="$(date +%s 2>/dev/null || true)"
  [[ "$now_s" =~ ^[0-9]+$ ]] || return 0
  # ls -1t: newest first; only UUID-like directory names created recently.
  while IFS= read -r entry; do
    [[ -n "$entry" && -d "$root/$entry" ]] || continue
    [[ "$entry" == "$exclude" ]] && continue
    case "$entry" in
      [0-9a-fA-F]*-*-*-*-*)
        if agent_session_id_usable "$entry"; then
          mtime_s="$(file_stat %Y "$root/$entry")"
          [[ "$mtime_s" =~ ^[0-9]+$ ]] || continue
          if (( now_s - mtime_s <= max_age_s )); then
            printf '%s\n' "$entry"
            return 0
          fi
        fi
        ;;
    esac
  done < <(ls -1t "$root" 2>/dev/null || true)
}

# Codex creates the rollout file as soon as `/new` opens the new thread, but
# does not reliably emit a SessionStart hook. Discover that id from the
# cwd-scoped rollout directory so callers can publish the pane redirect.
agent_session_discover_latest_codex() {
  local cwd="${1:-}" prev_sid="${2:-}" root="${CODEX_HOME:-$HOME/.codex}/sessions" path="" sid=""
  [[ -n "$cwd" && -d "$root" ]] || return 0
  path="$(find_by_mtime "$root" 'rollout-*.jsonl' \
    | /usr/bin/sort -nr | /usr/bin/head -n 40 | /usr/bin/cut -d' ' -f2- \
    | while IFS= read -r candidate; do
        [[ -n "$candidate" ]] || continue
        jq -e --arg cwd "$cwd" 'select(.type == "session_meta" and (.payload.cwd // "") == $cwd)' "$candidate" >/dev/null 2>&1 && { printf '%s\n' "$candidate"; break; }
      done)"
  [[ -n "$path" ]] || return 0
  sid="$(/usr/bin/basename "$path" .jsonl | /usr/bin/sed -n 's/^rollout-[0-9T:-]*-\([0-9a-f-]\{36\}\)$/\1/p')"
  [[ -n "$sid" && "$sid" != "$prev_sid" ]] || return 0
  agent_session_id_usable "$sid" && printf '%s\n' "$sid"
}

# Persist on the live pane (survives respawn-pane) + durable file (survives kill-server).
agent_session_pin_pane() {
  local pane_id="${1:-}" sid="${2:-}" agent="${3:-}" cwd="${4:-}"
  local slot="" normalized=""
  agent_session_id_usable "$sid" || return 0
  [[ -n "$pane_id" ]] || return 0
  normalized="$(agent_session_normalize_agent "${agent:-}" 2>/dev/null || true)"
  tmux set-option -p -t "$pane_id" -q @wezterm_agent_session_id "$sid" 2>/dev/null || true
  # Drop legacy prefer_fresh marker from earlier experiments.
  tmux set-option -p -t "$pane_id" -u @wezterm_agent_prefer_fresh 2>/dev/null || true
  if [[ -n "$normalized" ]]; then
    tmux set-option -p -t "$pane_id" -q @wezterm_agent_profile "$normalized" 2>/dev/null || true
  fi
  # Compat: keep window pin for primary so older readers still work.
  slot="$(agent_session_slot_for_pane "$pane_id" 2>/dev/null || true)"
  if [[ "$slot" == "primary" ]]; then
    tmux set-window-option -t "$pane_id" -q @wezterm_primary_agent_session_id "$sid" 2>/dev/null || true
  fi
  if [[ -z "$cwd" ]]; then
    cwd="$(tmux display-message -p -t "$pane_id" '#{pane_current_path}' 2>/dev/null || true)"
  fi
  if [[ -n "$cwd" && -n "$slot" && -n "$normalized" ]]; then
    agent_session_pin_put "$cwd" "$slot" "$sid" "$normalized" "$pane_id"
  fi
}

# Back-compat alias used by earlier primary-only callers.
agent_session_pin_window() {
  local window_or_pane="${1:-}" sid="${2:-}"
  agent_session_pin_pane "$window_or_pane" "$sid" "${3:-}" "${4:-}"
}

# Print session id for a concrete tmux pane target (e.g. %12), or empty.
agent_session_resolve_for_pane() {
  local pane_id="${1:-}"
  local tmux_meta="" tmux_socket="" tmux_session="" tmux_window="" tmux_pane=""
  local tmux_window_name="" sid="" cwd="" slot="" pin=""

  [[ -n "$pane_id" ]] || return 0

  tmux_meta="$(tmux display-message -p -t "$pane_id" \
    -F '#{socket_path}|#{session_name}|#{window_id}|#{pane_id}|#{window_name}' 2>/dev/null || true)"
  if [[ -n "$tmux_meta" ]]; then
    IFS='|' read -r tmux_socket tmux_session tmux_window tmux_pane tmux_window_name <<<"$tmux_meta"
  fi
  [[ -n "$tmux_pane" ]] || tmux_pane="$pane_id"

  # Same-pane respawn (F5): pane option survives and is authoritative for this pane.
  sid="$(tmux show-options -p -t "$pane_id" -v -q @wezterm_agent_session_id 2>/dev/null || true)"
  if agent_session_id_usable "$sid"; then
    printf '%s\n' "$sid"
    return 0
  fi

  # Worktree cwd pin: survives kill-server; isolates linked worktrees of one repo family.
  cwd="$(tmux display-message -p -t "$pane_id" '#{pane_current_path}' 2>/dev/null || true)"
  slot="$(agent_session_slot_for_pane "$pane_id" 2>/dev/null || true)"
  if [[ -n "$cwd" && -n "$slot" ]]; then
    pin="$(agent_session_pin_get "$cwd" "$slot" "$pane_id" || true)"
    sid="${pin%%$'\t'*}"
    if agent_session_id_usable "$sid"; then
      printf '%s\n' "$sid"
      return 0
    fi
  fi

  # Attention is pane-keyed; require window_name match so recycled pane ids
  # cannot pull another worktree's conversation into a newly created window.
  sid="$(agent_session_resolve_from_attention \
    "$tmux_socket" "$tmux_session" "$tmux_pane" "$tmux_window_name" || true)"
  if agent_session_id_usable "$sid"; then
    printf '%s\n' "$sid"
    return 0
  fi

  # Window pin is primary-only legacy compat. A secondary pane that has
  # released its own sources must not inherit the primary conversation.
  if [[ "$slot" == "primary" ]]; then
    sid="$(tmux show-options -w -t "$pane_id" -v -q @wezterm_primary_agent_session_id 2>/dev/null || true)"
    if agent_session_id_usable "$sid"; then
      printf '%s\n' "$sid"
    fi
  fi
}

# Print the known agent profile for a pane, or empty.
agent_session_agent_for_pane() {
  local pane_id="${1:-}"
  local role="" cmd="" detected="" cwd="" slot="" pin="" agent=""
  [[ -n "$pane_id" ]] || return 0

  role="$(tmux show-options -p -t "$pane_id" -v -q @wezterm_pane_role 2>/dev/null || true)"
  case "$role" in
    agent-cli:*)
      agent_session_normalize_agent "${role#agent-cli:}" 2>/dev/null && return 0
      ;;
  esac

  agent="$(tmux show-options -p -t "$pane_id" -v -q @wezterm_agent_profile 2>/dev/null || true)"
  if agent_session_normalize_agent "$agent" 2>/dev/null; then
    return 0
  fi

  cmd="$(tmux display-message -p -t "$pane_id" '#{pane_current_command}' 2>/dev/null || true)"
  case "$cmd" in
    claude*) agent_session_normalize_agent claude && return 0 ;;
    codex*) agent_session_normalize_agent codex && return 0 ;;
    grok*) agent_session_normalize_agent grok && return 0 ;;
    agy*) agent_session_normalize_agent agy && return 0 ;;
  esac

  detected="$(agent_session_detect_agent_from_cmdline "$pane_id" || true)"
  if agent_session_normalize_agent "$detected" 2>/dev/null; then
    return 0
  fi

  cwd="$(tmux display-message -p -t "$pane_id" '#{pane_current_path}' 2>/dev/null || true)"
  slot="$(agent_session_slot_for_pane "$pane_id" 2>/dev/null || true)"
  if [[ -n "$cwd" && -n "$slot" ]]; then
    pin="$(agent_session_pin_get "$cwd" "$slot" "$pane_id" || true)"
    agent="${pin#*$'\t'}"
    agent_session_normalize_agent "$agent" 2>/dev/null && return 0
  fi
}

# Walk pane_pid + descendants; print the first known agent.
# Same contract as agent-ctrl-n.sh (hand-started secondary panes).
agent_session_detect_agent_from_cmdline() {
  local pane_id="${1:-}"
  local root_pid="" pid="" cmdline="" child=""
  local -a queue=()
  local -A seen=()

  root_pid="$(tmux display-message -p -t "$pane_id" '#{pane_pid}' 2>/dev/null || true)"
  [[ "$root_pid" =~ ^[0-9]+$ ]] || return 1
  queue=("$root_pid")

  while ((${#queue[@]} > 0)); do
    pid="${queue[0]}"
    queue=("${queue[@]:1}")
    [[ -n "${seen[$pid]+x}" ]] && continue
    seen[$pid]=1
    cmdline="$(proc_cmdline "$pid")"
    [[ -n "$cmdline" ]] || continue
    case "$cmdline" in
      *grok-focus-filter*|*grok.real*|*/bin/grok*|*/grok[[:space:]]*|*/grok|*" grok "*|*" grok")
        printf 'grok\n'; return 0 ;;
      */bin/claude*|*/claude[[:space:]]*|*/claude|*" claude "*|*" claude")
        printf 'claude\n'; return 0 ;;
      *codex.js*|*/@openai/codex*|*/bin/codex*|*/codex[[:space:]]*|*/codex|*" codex "*|*" codex")
        printf 'codex\n'; return 0 ;;
      */bin/agy*|*/agy[[:space:]]*|*/agy|*" agy "*|*" agy")
        printf 'agy\n'; return 0 ;;
    esac
    while IFS= read -r child; do
      [[ "$child" =~ ^[0-9]+$ ]] || continue
      queue+=("$child")
    done < <(pgrep -P "$pid" 2>/dev/null || true)
  done
  return 1
}

# Resolve for the pane that is about to exec the agent (current process).
agent_session_resolve_current() {
  local pane_id="${TMUX_PANE:-}"
  local sid=""

  if [[ -n "${WEZDECK_RESUME_SESSION_ID:-}" ]] \
    && agent_session_id_usable "${WEZDECK_RESUME_SESSION_ID:-}"; then
    printf '%s\n' "$WEZDECK_RESUME_SESSION_ID"
    return 0
  fi

  if [[ -n "$pane_id" ]]; then
    sid="$(agent_session_resolve_for_pane "$pane_id" || true)"
    if agent_session_id_usable "$sid"; then
      printf '%s\n' "$sid"
      return 0
    fi
  fi
}

# Optional $4 = current tmux window_name. When non-empty, the attention entry
# must carry the same tmux_window_name (fail closed if the entry lacks one).
agent_session_resolve_from_attention() {
  local tmux_socket="${1:-}"
  local tmux_session="${2:-}"
  local tmux_pane="${3:-}"
  local tmux_window_name="${4:-}"
  local path="" sid=""

  [[ -n "$tmux_pane" ]] || return 0
  command -v jq >/dev/null 2>&1 || return 0

  if [[ -n "${WEZDECK_ATTENTION_STATE_PATH:-}" ]]; then
    path="$WEZDECK_ATTENTION_STATE_PATH"
  else
    # shellcheck disable=SC1091
    . "$__AGENT_SESSION_RESOLVE_DIR/attention-state-lib.sh" 2>/dev/null || return 0
    path="$(attention_state_path 2>/dev/null || true)"
  fi
  [[ -n "$path" && -f "$path" ]] || return 0

  sid="$(jq -r \
    --arg sock "$tmux_socket" \
    --arg sess "$tmux_session" \
    --arg pane "$tmux_pane" \
    --arg wname "$tmux_window_name" '
      def usable_id($id):
        ($id != "" and ($id | startswith("pane:") | not) and ($id | startswith("pending-") | not));
      def usable:
        usable_id(.session_id // "");
      def pane_match:
        (.tmux_pane // "") == $pane
        and ($sess == "" or (.tmux_session // "") == $sess)
        and ($sock == "" or (.tmux_socket // "") == $sock);
      # Pane ids recycle inside one tmux server. When the caller knows the
      # current window_name, require an exact match so a new worktree window
      # that reused %N cannot resume another worktree conversation. Entries
      # missing tmux_window_name fail closed under that gate.
      def window_match:
        ($wname == "")
        or (
          ((.tmux_window_name // "") != "")
          and (.tmux_window_name // "") == $wname
        );
      ((.entries // {})
        | to_entries
        | map(.value)
        | map(select(pane_match and window_match and usable))
        | .[0].session_id // empty)
      // ((.recent // [])
        | map(select(pane_match and window_match))
        | sort_by(-(.archived_ts // 0))
        | .[0] // null
        | if . == null then empty
          elif (.cleared_to // "") != "" then
            (if usable_id(.cleared_to) then .cleared_to else empty end)
          elif usable then .session_id
          else empty end)
    ' "$path" 2>/dev/null || true)"

  if agent_session_id_usable "$sid"; then
    printf '%s\n' "$sid"
  fi
}

# Build a keep-alive wrapped agent-launcher resume command with typed id.
# Prints one shell command string suitable for tmux respawn-pane / split-window.
agent_session_build_typed_resume_command() {
  local repo="${1:-}"
  local agent="${2:-}"
  local sid="${3:-}"
  local launcher="" wrapper="" normalized=""
  normalized="$(agent_session_normalize_agent "$agent" 2>/dev/null || true)"
  agent_session_id_usable "$sid" || return 1
  [[ -n "$repo" && -n "$normalized" ]] || return 1
  launcher="$repo/scripts/runtime/agent-launcher.sh"
  wrapper="$repo/scripts/runtime/primary-pane-wrapper.sh"
  [[ -x "$launcher" ]] || return 1
  local perm_env=""
  if [[ -n "${WEZDECK_PANE_PERMISSION_PROFILE:-}" ]]; then
    if [[ "$WEZDECK_PANE_PERMISSION_PROFILE" == base ]]; then
      perm_env="MANAGED_AGENT_PERMISSION_PROFILE= "
    else
      printf -v perm_env 'MANAGED_AGENT_PERMISSION_PROFILE=%q ' "$WEZDECK_PANE_PERMISSION_PROFILE"
    fi
  fi
  if [[ -x "$wrapper" ]]; then
    printf 'env %sWEZDECK_RESUME_SESSION_ID=%q bash %q bash %q %q\n' \
      "$perm_env" "$sid" "$wrapper" "$launcher" "$normalized"
  else
    printf 'env %sWEZDECK_RESUME_SESSION_ID=%q bash %q %q\n' \
      "$perm_env" "$sid" "$launcher" "$normalized"
  fi
}

# Cold-start agent-launcher with WEZDECK_FORCE_FRESH_SESSION=1 (no typed id,
# no cwd --continue). Used by Ctrl+Shift+n and recycle --fresh-agent
# secondary panes.
agent_session_build_fresh_command() {
  local repo="${1:-}"
  local agent="${2:-}"
  local launcher="" wrapper="" normalized=""
  normalized="$(agent_session_normalize_agent "$agent" 2>/dev/null || true)"
  [[ -n "$repo" && -n "$normalized" ]] || return 1
  launcher="$repo/scripts/runtime/agent-launcher.sh"
  wrapper="$repo/scripts/runtime/primary-pane-wrapper.sh"
  [[ -x "$launcher" ]] || return 1
  if [[ -x "$wrapper" ]]; then
    printf 'env WEZDECK_FORCE_FRESH_SESSION=1 bash %q bash %q %q\n' \
      "$wrapper" "$launcher" "$normalized"
  else
    printf 'env WEZDECK_FORCE_FRESH_SESSION=1 bash %q %q\n' \
      "$launcher" "$normalized"
  fi
}
