#!/usr/bin/env bash
# agent-worktree-guard.sh — one agent session per worktree.
#
# Usage: agent-worktree-guard.sh <agent> [agent args...]
#
# Called before an interactive agent starts in a tmux pane: by
# agent-launcher.sh (every managed launch, and typed `codex`), by the typed
# `claude` function (wezterm-x/local.example/shell-env.d/wezdeck-codex.env)
# and by grok-with-focus-filter.sh (typed `grok`). Exits 0 and marks the pane
# (`@wezdeck_agent_tree`) when the checkout is free; exits 3 with a message
# when another pane already runs an agent there. The Web list shows one row
# per session, and recycling a checkout on 处理完 assumes nobody else is in it.
#
# Allowed without a check: not in tmux, not in a Git checkout, a command that
# starts no session (`claude -p`, `claude update`, `codex exec`, `grok
# update`, --version / --help), a relaunch in the same pane (restart,
# handoff), and WEZDECK_ALLOW_SHARED_WORKTREE=1 (logged).

set -u

agent="${1:-}"
shift || true

script_dir="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd -P)"
# shellcheck disable=SC1091
. "$script_dir/runtime-log-lib.sh" 2>/dev/null || true
WEZTERM_RUNTIME_LOG_SOURCE="${WEZTERM_RUNTIME_LOG_SOURCE:-agent-worktree-guard.sh}"

_guard_log() {
  local level="$1" message="$2"
  shift 2
  if declare -F "runtime_log_$level" >/dev/null 2>&1; then
    "runtime_log_$level" agent_worktree "$message" "$@" || true
  fi
}

# Does this command start an interactive session?
starts_session() {
  local first="${1:-}" arg
  for arg in "$@"; do
    case "$arg" in
      --) break ;;
      --version | -v | -V | --help | -h) return 1 ;;
    esac
  done
  case "$agent" in
    claude | claude-sub2api | claude-kimi | claude_sub2api | claude_kimi)
      for arg in "$@"; do
        case "$arg" in
          --) break ;;
          -p | --print) return 1 ;;
        esac
      done
      case "$first" in
        update | upgrade | doctor | mcp | config | install | setup-token | migrate-installer | plugin | auth) return 1 ;;
      esac
      ;;
    codex)
      case "$first" in
        exec | e | review | login | logout | mcp | mcp-server | app-server | completion | sandbox | debug | apply | a | cloud | features | help) return 1 ;;
      esac
      ;;
    grok)
      case "$first" in
        update | upgrade | login | logout | config) return 1 ;;
      esac
      ;;
  esac
  return 0
}

is_shell() {
  case "$1" in
    zsh | -zsh | bash | -bash | sh | fish | login | "") return 0 ;;
  esac
  return 1
}

[[ -n "${TMUX_PANE:-}" ]] || exit 0
starts_session "$@" || exit 0
tree="$(git -C "$PWD" rev-parse --show-toplevel 2>/dev/null)" || exit 0
[[ -n "$tree" ]] || exit 0

occupant=""
occupant_cmd=""
# \x1f, not a tab: read collapses runs of whitespace separators, and an
# unmarked pane's empty mark would shift every field after it
while IFS=$'\x1f' read -r pane marked cmd path dead; do
  [[ "$pane" == "$TMUX_PANE" || "$dead" == 1 ]] && continue
  is_shell "$cmd" && continue
  # a marked pane counts while its foreground is still the agent (Codex runs
  # under node, Grok under the focus filter's python3); the mark is dropped
  # when the agent exits to the pane's shell (primary-pane-wrapper.sh, the
  # typed `claude` function)
  if [[ "$marked" == "$tree" ]]; then
    case "$cmd" in
      claude | codex | grok | grok.real | agy | node | python3)
        occupant="$pane" occupant_cmd="$cmd"
        break
        ;;
    esac
    continue
  fi
  # an agent started before this guard (no mark) still counts
  case "$cmd" in
    claude | codex | grok | grok.real | agy) ;;
    *) continue ;;
  esac
  if [[ "$path" == "$tree" || "$path" == "$tree"/* ]]; then
    occupant="$pane" occupant_cmd="$cmd"
    break
  fi
done < <(tmux list-panes -a -F $'#{pane_id}\x1f#{@wezdeck_agent_tree}\x1f#{pane_current_command}\x1f#{pane_current_path}\x1f#{pane_dead}' 2>/dev/null)

if [[ -n "$occupant" ]]; then
  if [[ "${WEZDECK_ALLOW_SHARED_WORKTREE:-0}" == 1 ]]; then
    _guard_log warn "shared worktree allowed by override" \
      "agent=$agent" "worktree=$tree" "pane=$TMUX_PANE" "occupant=$occupant"
  else
    printf '%s: %s already runs %s in pane %s.\n' \
      "$agent" "$tree" "$occupant_cmd" "$occupant" >&2
    printf 'One agent session per worktree: start a new session from the Web console (it gets its own worktree), or switch to that pane.\n' >&2
    _guard_log warn "agent launch refused" \
      "reason=worktree_in_use" "agent=$agent" "worktree=$tree" \
      "pane=$TMUX_PANE" "occupant=$occupant" "occupant_cmd=$occupant_cmd"
    exit 3
  fi
fi

tmux set-option -p -t "$TMUX_PANE" @wezdeck_agent_tree "$tree" 2>/dev/null || true
exit 0
