#!/usr/bin/env bash

tmux_worktree_is_shell_command() {
  local command="${1:-}"
  local command_name=""

  command_name="${command##*/}"
  command_name="${command_name%% *}"

  case "$command_name" in
    sh|ash|bash|dash|fish|ksh|zsh)
      return 0
      ;;
    *)
      return 1
      ;;
  esac
}

tmux_worktree_map_path_to_root() {
  local path="${1:-}"
  local source_root="${2:-}"
  local target_root="${3:?missing target root}"
  local resolved_path=""
  local candidate=""

  if [[ -n "$path" && -d "$path" ]]; then
    resolved_path="$(tmux_worktree_abs_path "$path")"
  else
    resolved_path="$source_root"
  fi

  if [[ -n "$source_root" && "$resolved_path" == "$source_root" ]]; then
    candidate="$target_root"
  elif [[ -n "$source_root" && "$resolved_path" == "$source_root"/* ]]; then
    candidate="$target_root/${resolved_path#"$source_root"/}"
  else
    candidate="$target_root"
  fi

  while [[ -n "$candidate" && "$candidate" != "/" && ! -d "$candidate" ]]; do
    candidate="$(dirname "$candidate")"
  done

  if [[ -n "$candidate" && -d "$candidate" ]]; then
    printf '%s\n' "$candidate"
    return 0
  fi

  printf '%s\n' "$target_root"
}

tmux_worktree_pane_template_command() {
  local pane_start_command="${1:-}"
  local pane_current_command="${2:-}"

  if [[ -n "$pane_current_command" ]] && ! tmux_worktree_is_shell_command "$pane_current_command"; then
    if [[ -n "$pane_start_command" ]]; then
      printf '%s\n' "$pane_start_command"
      return 0
    fi
    printf '%s\n' "$pane_current_command"
    return 0
  fi

  if [[ -n "$pane_start_command" ]] && ! tmux_worktree_is_shell_command "$pane_start_command"; then
    printf '%s\n' "$pane_start_command"
    return 0
  fi

  printf '\n'
}

tmux_worktree_ensure_window_panes() {
  local window_target="${1:?missing window target}"
  local cwd="${2:?missing cwd}"
  local pane_count=""
  local first_pane=""
  local shell_command=""
  local created_secondary=0
  local secondary_command=""
  local pin="" pin_sid="" pin_agent="" secondary_pane=""
  local resolve_lib="" repo_root=""

  pane_count="$(tmux list-panes -t "$window_target" 2>/dev/null | wc -l | tr -d ' ')"
  first_pane="$(tmux list-panes -t "$window_target" -F '#{pane_id}' 2>/dev/null | head -n 1)"

  if [[ -z "$first_pane" ]]; then
    return 1
  fi

  if [[ "${pane_count:-0}" -lt 2 ]]; then
    runtime_log_info worktree "adding missing secondary pane" "window_target=$window_target" "cwd=$cwd" "pane_count=${pane_count:-0}"
    shell_command="$(resolve_login_shell)"
    secondary_command=""
    # After kill-server, pane ids are gone — restore a previously pinned
    # secondary agent via durable worktree+slot pin when present.
    repo_root="${wezterm_config_repo:-${WEZDECK_REPO:-}}"
    if [[ -z "$repo_root" && -n "${script_dir:-}" ]]; then
      repo_root="$(cd "$script_dir/../.." 2>/dev/null && pwd -P || true)"
    fi
    resolve_lib=""
    if [[ -n "$repo_root" && -f "$repo_root/scripts/runtime/agent-session-resolve.sh" ]]; then
      resolve_lib="$repo_root/scripts/runtime/agent-session-resolve.sh"
    fi
    if [[ -n "$resolve_lib" ]]; then
      # shellcheck disable=SC1090
      . "$resolve_lib"
      pin="$(agent_session_pin_get "$cwd" secondary "$first_pane" 2>/dev/null || true)"
      if [[ -n "$pin" ]]; then
        pin_sid="${pin%%$'\t'*}"
        pin_agent="${pin#*$'\t'}"
        if agent_session_id_usable "${pin_sid:-}" \
          && agent_session_normalize_agent "${pin_agent:-}" >/dev/null 2>&1; then
          secondary_command="$(agent_session_build_typed_resume_command \
            "$repo_root" "$pin_agent" "$pin_sid" 2>/dev/null || true)"
        fi
      fi
    fi
    if [[ -n "$secondary_command" ]]; then
      runtime_log_info worktree "restoring secondary agent from durable pin" \
        "window_target=$window_target" "cwd=$cwd" \
        "session_id=$pin_sid" "agent=$pin_agent"
      tmux split-window -d -h -t "$first_pane" -c "$cwd" "$secondary_command"
      secondary_pane="$(tmux list-panes -t "$window_target" -F '#{pane_id}' 2>/dev/null \
        | grep -vxF "$first_pane" | head -n 1 || true)"
      if [[ -n "$secondary_pane" ]]; then
        tmux set-option -p -t "$secondary_pane" -q \
          @wezterm_pane_role "agent-cli:$pin_agent" 2>/dev/null || true
        if declare -F agent_session_pin_pane >/dev/null 2>&1; then
          agent_session_pin_pane "$secondary_pane" "$pin_sid" "$pin_agent" "$cwd" \
            2>/dev/null || true
        fi
      fi
    else
      tmux split-window -d -h -t "$first_pane" -c "$cwd" "$shell_command" -il
    fi
    created_secondary=1
  fi

  # A layout check must not steal focus from the pane the user was using.
  # Select the primary only when a split was just created and tmux would
  # otherwise leave focus on the new secondary shell.
  if (( created_secondary )); then
    tmux select-pane -t "$first_pane"
  fi
}

tmux_worktree_place_primary_left() {
  local window_target="${1:?missing window target}"
  local primary_pane="${2:?missing primary pane}"
  local primary_left=""
  local other_pane=""
  local other_left=""

  while IFS='|' read -r pane left; do
    [[ -n "$pane" ]] || continue
    if [[ "$pane" == "$primary_pane" ]]; then
      primary_left="$left"
    elif [[ -z "$other_pane" ]]; then
      other_pane="$pane"
      other_left="$left"
    fi
  done < <(tmux list-panes -t "$window_target" -F '#{pane_id}|#{pane_left}' 2>/dev/null || true)

  if [[ "$primary_left" =~ ^[0-9]+$ && "$other_left" =~ ^[0-9]+$ ]] \
    && (( primary_left > other_left )); then
    tmux swap-pane -s "$primary_pane" -t "$other_pane" >/dev/null 2>&1 || true
    runtime_log_info worktree "placed primary pane on left" \
      "window_target=$window_target" "primary_pane=$primary_pane" \
      "secondary_pane=$other_pane" "primary_left_before=$primary_left" \
      "secondary_left_before=$other_left"
  else
    runtime_log_info worktree "primary pane placement checked" \
      "window_target=$window_target" "primary_pane=$primary_pane" \
      "secondary_pane=${other_pane:-}" "primary_left=${primary_left:-}" \
      "secondary_left=${other_left:-}" "action=unchanged"
  fi
}

tmux_worktree_template_window() {
  local session_name="${1:?missing session name}"
  local current_window_id="${2:-}"
  local window_id=""

  if [[ -n "$current_window_id" ]] && tmux list-windows -t "$session_name" -F '#{window_id}' 2>/dev/null | grep -Fxq "$current_window_id"; then
    printf '%s\n' "$current_window_id"
    return 0
  fi

  window_id="$(tmux display-message -p -t "$session_name" '#{window_id}' 2>/dev/null || true)"
  [[ -n "$window_id" ]] || return 1
  printf '%s\n' "$window_id"
}

tmux_worktree_create_window_from_template() {
  local session_name="${1:?missing session name}"
  local worktree_root="${2:?missing worktree root}"
  local worktree_label="${3:?missing worktree label}"
  local template_window="${4:-}"
  local source_worktree_root="${5:-}"
  local create_mode="${6:-attach}"
  local override_primary_command="${7:-}"
  local tmux_args=(new-window -P -F '#{window_id}' -t "$session_name" -c "$worktree_root")
  local layout=""
  local pane_count=0
  local pane_index=""
  local pane_active=""
  local pane_path=""
  local pane_current_command=""
  local pane_start_command=""
  local mapped_cwd=""
  local resolved_command=""
  local active_pane_index=""
  local first_pane_index=""
  local first_command=""
  local window_id=""
  local new_pane_count=0
  local new_pane_index=""
  local new_pane_id=""
  local target_window_ref=""
  local template_primary_command=""
  local -a pane_cwds=()
  local -a pane_commands=()

  case "$create_mode" in
    attach)
      ;;
    detached)
      tmux_args+=(-d)
      ;;
    *)
      printf 'invalid create mode: %s\n' "$create_mode" >&2
      return 1
      ;;
  esac

  if [[ -n "$template_window" ]]; then
    # Prefer the base64-round-tripped window metadata over #{pane_start_command}:
    # tmux display-formats the latter with backslash escapes, so passing that
    # back to `tmux new-window` is not idempotent once primary_shell_command
    # contains nested single quotes (e.g. the `trap 'exec shell -l' INT;` wrap
    # added by the Ctrl+C-safe primary pane fix). The option is decoded by
    # tmux_worktree_window_metadata.
    template_primary_command="$(tmux_worktree_window_metadata "$template_window" @wezterm_window_primary_command 2>/dev/null || true)"

    # Caller-supplied override (Alt+g picker forces the resume variant).
    # Replacing template_primary_command here lets it flow through both
    # the first-pane command-resolution branch below and the
    # `set-window-option @wezterm_window_primary_command` propagation,
    # so the new window's metadata reflects what's actually running.
    if [[ -n "$override_primary_command" ]]; then
      template_primary_command="$override_primary_command"
    fi

    layout="$(tmux display-message -p -t "$template_window" '#{window_layout}' 2>/dev/null || true)"
    while IFS= read -r pane_index; do
      [[ -n "$pane_index" ]] || continue

      pane_active="$(tmux display-message -p -t "${template_window}.${pane_index}" '#{pane_active}' 2>/dev/null || true)"
      pane_path="$(tmux display-message -p -t "${template_window}.${pane_index}" '#{pane_current_path}' 2>/dev/null || true)"
      pane_current_command="$(tmux display-message -p -t "${template_window}.${pane_index}" '#{pane_current_command}' 2>/dev/null || true)"
      pane_start_command="$(tmux display-message -p -t "${template_window}.${pane_index}" '#{pane_start_command}' 2>/dev/null || true)"
      mapped_cwd="$(tmux_worktree_map_path_to_root "$pane_path" "$source_worktree_root" "$worktree_root")"
      resolved_command="$(tmux_worktree_pane_template_command "$pane_start_command" "$pane_current_command")"

      if [[ -z "$first_pane_index" ]]; then
        first_pane_index="$pane_index"
        if [[ -n "$template_primary_command" ]]; then
          resolved_command="$template_primary_command"
        fi
      fi

      pane_cwds+=("$mapped_cwd")
      pane_commands+=("$resolved_command")
      if [[ "$pane_active" == "1" ]]; then
        active_pane_index="$pane_index"
      fi
      ((pane_count += 1))
    done < <(tmux list-panes -t "$template_window" -F '#{pane_index}' 2>/dev/null || true)
    # New worktree windows start with the primary Agent only. Existing
    # manually created splits in the source window are not cloned.
    if (( pane_count > 1 )); then
      pane_count=1
      active_pane_index="$first_pane_index"
    fi
  fi

  if (( pane_count == 0 )); then
    if [[ -n "$override_primary_command" ]]; then
      window_id="$(tmux "${tmux_args[@]}" "$override_primary_command")"
      tmux rename-window -t "$window_id" "$worktree_label"
      tmux set-window-option -t "$window_id" -q @wezterm_window_primary_command \
        "$(tmux_worktree_metadata_encode_primary_command "$override_primary_command")"
    else
      window_id="$(tmux "${tmux_args[@]}")"
      tmux rename-window -t "$window_id" "$worktree_label"
    fi
    printf '%s\n' "$window_id"
    return 0
  fi

  first_command="${pane_commands[0]}"
  if [[ -n "$first_command" ]]; then
    window_id="$(tmux "${tmux_args[@]}" "$first_command")"
  else
    window_id="$(tmux "${tmux_args[@]}")"
  fi
  tmux rename-window -t "$window_id" "$worktree_label"

  # Propagate the template's primary command to the new window so the next
  # cycle step from here can resolve it without re-reading the display-escaped
  # #{pane_start_command}. Window role/layout are left for the caller to set.
  if [[ -n "$template_primary_command" ]]; then
    tmux set-window-option -t "$window_id" -q @wezterm_window_primary_command \
      "$(tmux_worktree_metadata_encode_primary_command "$template_primary_command")"
  fi

  target_window_ref="$window_id"
  while (( new_pane_count < pane_count - 1 )); do
    new_pane_index=$((new_pane_count + 1))
    if [[ -n "${pane_commands[$new_pane_index]}" ]]; then
      new_pane_id="$(tmux split-window -d -P -F '#{pane_id}' -t "$target_window_ref" -c "${pane_cwds[$new_pane_index]}" "${pane_commands[$new_pane_index]}")"
    else
      new_pane_id="$(tmux split-window -d -P -F '#{pane_id}' -t "$target_window_ref" -c "${pane_cwds[$new_pane_index]}")"
    fi
    : "${new_pane_id:?missing new pane id}"
    ((new_pane_count += 1))
  done

  if (( pane_count > 1 )) && [[ -n "$layout" ]]; then
    tmux select-layout -t "$window_id" "$layout" >/dev/null 2>&1 || true
  fi

  if [[ -n "$active_pane_index" ]]; then
    tmux select-pane -t "${window_id}.${active_pane_index}" >/dev/null 2>&1 || true
  fi

  printf '%s\n' "$window_id"
}

tmux_worktree_create_window() {
  local session_name="${1:?missing session name}"
  local worktree_root="${2:?missing worktree root}"
  local primary_shell_command="${3:?missing primary shell command}"
  local worktree_label="${4:?missing worktree label}"
  local create_mode="${5:-attach}"
  local window_id=""
  local tmux_args=(new-window -P -F '#{window_id}' -t "$session_name" -c "$worktree_root")

  case "$create_mode" in
    attach)
      ;;
    detached)
      tmux_args+=(-d)
      ;;
    *)
      printf 'invalid create mode: %s\n' "$create_mode" >&2
      return 1
      ;;
  esac

  window_id="$(tmux "${tmux_args[@]}" "$primary_shell_command")"
  tmux rename-window -t "$window_id" "$worktree_label"
  printf '%s\n' "$window_id"
}
