#!/usr/bin/env bash
# Restart a Next.js dev server whose process tree has swapped out too much.
#
# `next dev` grows to ~6 GiB of swap on its own within hours (seen
# 2026-07-29; decided 2026-12-01 to restart it from agent-cleanup.sh,
# docs/reminders.md#agent-cleanup). Only a server started from an interactive shell in a
# tmux pane is restarted, in place: Ctrl+C, wait for the shell, then type the
# same command in the same directory. Anything else is logged, never killed —
# a server we cannot bring back is not ours to stop. A pane with output in
# the last few minutes (HMR, requests) is being used: it waits for the next
# run. Every decision above the limit leaves a `next_dev_recycle` log row.
#
#   next-dev-recycle.sh [--dry-run|--kill]
#
# Env: NEXT_DEV_SWAP_LIMIT_MB (4096), NEXT_DEV_IDLE_MIN (10),
#      NEXT_DEV_EXIT_WAIT_S (20), NEXT_DEV_TMUX_SOCKETS (space-separated;
#      default: every socket in /tmp/tmux-$UID).
set -uo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
# shellcheck disable=SC1091
source "$SCRIPT_DIR/runtime-log-lib.sh"

mode=dry-run
case "${1:-}" in
  --kill) mode=kill ;;
  --dry-run | '') mode=dry-run ;;
  -h | --help) sed -n '2,17p' "$0"; exit 0 ;;
  *) printf 'next-dev-recycle: unknown argument: %s\n' "$1" >&2; exit 2 ;;
esac
limit_kb=$(( ${NEXT_DEV_SWAP_LIMIT_MB:-4096} * 1024 ))
idle_s=$(( ${NEXT_DEV_IDLE_MIN:-10} * 60 ))
exit_wait=${NEXT_DEV_EXIT_WAIT_S:-20}

# A real Next.js dev process, by its argv — never by text in a command line
# (an agent's `grep "next dev"` or this script's own caller would match):
# `node …/next dev`, the `next dev` shim, or the `next-server (vX)` worker.
is_next_dev() {
  local pid="$1" i base
  local -a argv=()
  mapfile -d '' -t argv 2>/dev/null <"/proc/$pid/cmdline" || return 1
  ((${#argv[@]})) || return 1
  [[ "${argv[0]}" == "next-server ("* ]] && return 0
  base=${argv[0]##*/}
  case "$base" in node | bun | next) ;; *) return 1 ;; esac
  [[ "$base" == next && "${argv[1]:-}" == dev ]] && return 0
  for ((i = 1; i + 1 < ${#argv[@]}; i++)); do
    [[ "${argv[i]##*/}" == next && "${argv[i + 1]}" == dev ]] && return 0
  done
  return 1
}

# The command typed at the shell must itself start the dev server: a
# package runner or node. A `next dev` an agent started inside its own pane
# walks up to `claude` / `codex` — Ctrl+C there would hit the agent.
is_launcher() {
  local -a argv=()
  mapfile -d '' -t argv 2>/dev/null <"/proc/$1/cmdline" || return 1
  local base=${argv[0]:-}
  case "${base##*/}" in
    pnpm | npm | yarn | npx | bun | node | next) return 0 ;;
  esac
  return 1
}

# pane shells: pane_pid → "socket pane_id window_activity"
declare -A pane_of=()
sockets="${NEXT_DEV_TMUX_SOCKETS:-$(ls -d "/tmp/tmux-$(id -u)"/* 2>/dev/null | tr '\n' ' ')}"
for socket in $sockets; do
  while read -r ppid pane activity; do
    [[ -n "$ppid" ]] && pane_of[$ppid]="$socket $pane $activity"
  done < <(tmux -S "$socket" list-panes -a -F '#{pane_pid} #{pane_id} #{window_activity}' 2>/dev/null)
done

declare -A parent_of=() args_of=() children_of=()
while read -r pid ppid args; do
  parent_of[$pid]=$ppid
  args_of[$pid]=$args
  children_of[$ppid]+="$pid "
done < <(ps -eo pid=,ppid=,args=)

tree_swap_kb() {
  local pid="$1" total=0 kb child
  kb=$(awk '/^VmSwap:/ {print $2}' "/proc/$pid/status" 2>/dev/null)
  total=$(( total + ${kb:-0} ))
  for child in ${children_of[$pid]:-}; do
    total=$(( total + $(tree_swap_kb "$child") ))
  done
  printf '%s' "$total"
}

# The command line typed at the shell, readable: `node …/pnpm.cjs dev` → `pnpm dev`.
typed_command() {
  local pid="$1" tool='' out='' part
  local -a argv=()
  mapfile -d '' -t argv 2>/dev/null <"/proc/$pid/cmdline" || return 1
  ((${#argv[@]})) || return 1
  case "${argv[0]##*/}" in
    pnpm | npm | yarn | npx | bun) tool=${argv[0]##*/}; argv=("${argv[@]:1}") ;;
    node)
      local second=${argv[1]:-}
      case "${second##*/}" in
        pnpm.cjs | pnpm.js | pnpm) tool=pnpm ;;
        npm-cli.js) tool=npm ;;
        yarn.js | yarn.cjs) tool=yarn ;;
      esac
      [[ -n "$tool" ]] && argv=("${argv[@]:2}")
      ;;
  esac
  out=$tool
  for part in "${argv[@]}"; do out+="${out:+ }$(printf '%q' "$part")"; done
  printf '%s' "$out"
}

now=$(date +%s)
declare -A seen=()
acted=0 skipped=0
for pid in "${!args_of[@]}"; do
  is_next_dev "$pid" || continue
  # walk up to the process the pane's shell started (the typed command);
  # outside tmux the unit is the topmost next process, never init
  job=$pid top=$pid shell='' hops=0
  while ((hops < 32)); do
    up=${parent_of[$job]:-}
    [[ -z "$up" || "$up" -le 1 ]] && break
    if [[ -n "${pane_of[$up]:-}" ]]; then shell=$up; break; fi
    job=$up hops=$((hops + 1))
    is_next_dev "$job" && top=$job
  done
  [[ -z "$shell" ]] && job=$top
  [[ -n "${seen[$job]:-}" ]] && continue
  seen[$job]=1
  swap_kb=$(tree_swap_kb "$job")
  (( swap_kb >= limit_kb )) || continue
  swap_mb=$((swap_kb / 1024))
  if [[ -z "$shell" || -z "${pane_of[$shell]:-}" ]]; then
    skipped=$((skipped + 1))
    runtime_log_warn next_dev_recycle "next dev over the swap limit, not in a tmux shell: left alone" \
      "outcome=skipped" "reason=no-pane" "pid=$job" "swap_mb=$swap_mb" "command=${args_of[$job]}"
    printf 'skip %s (%s MiB swap): not started from a tmux shell\n' "$job" "$swap_mb"
    continue
  fi
  read -r socket pane activity <<<"${pane_of[$shell]}"
  if ! is_launcher "$job"; then
    skipped=$((skipped + 1))
    runtime_log_warn next_dev_recycle "next dev over the swap limit, started by another program: left alone" \
      "outcome=skipped" "reason=not-direct" "pid=$job" "pane=$pane" "swap_mb=$swap_mb" \
      "command=${args_of[$job]:-}"
    printf 'skip %s (%s MiB swap): started by %s, not typed at the shell\n' "$job" "$swap_mb" "$(ps -o comm= -p "$job" 2>/dev/null)"
    continue
  fi
  case "$(ps -o comm= -p "$shell" 2>/dev/null)" in
    bash | zsh | fish | sh | -bash | -zsh) ;;
    *)
      skipped=$((skipped + 1))
      runtime_log_warn next_dev_recycle "next dev over the swap limit, pane is not a shell: left alone" \
        "outcome=skipped" "reason=no-shell" "pid=$job" "pane=$pane" "swap_mb=$swap_mb"
      printf 'skip %s (%s MiB swap): pane %s does not run a shell\n' "$job" "$swap_mb" "$pane"
      continue
      ;;
  esac
  if (( now - ${activity:-0} < idle_s )); then
    skipped=$((skipped + 1))
    runtime_log_info next_dev_recycle "next dev over the swap limit, pane in use: next run" \
      "outcome=skipped" "reason=active" "pid=$job" "pane=$pane" "swap_mb=$swap_mb" \
      "idle_s=$((now - ${activity:-0}))"
    printf 'skip %s (%s MiB swap): pane %s had output %ss ago\n' "$job" "$swap_mb" "$pane" "$((now - ${activity:-0}))"
    continue
  fi
  command=$(typed_command "$job") || command=''
  job_cwd=$(readlink "/proc/$job/cwd" 2>/dev/null || true)
  shell_cwd=$(readlink "/proc/$shell/cwd" 2>/dev/null || true)
  if [[ -z "$command" ]]; then
    skipped=$((skipped + 1))
    runtime_log_warn next_dev_recycle "next dev over the swap limit, command unreadable: left alone" \
      "outcome=skipped" "reason=no-command" "pid=$job" "pane=$pane" "swap_mb=$swap_mb"
    continue
  fi
  [[ -n "$job_cwd" && "$job_cwd" != "$shell_cwd" ]] && command="cd $(printf '%q' "$job_cwd") && $command"
  if [[ "$mode" != kill ]]; then
    printf 'would restart %s in %s (%s MiB swap): %s\n' "$job" "$pane" "$swap_mb" "$command"
    continue
  fi
  started=$(runtime_log_now_ms)
  tmux -S "$socket" send-keys -t "$pane" C-c
  for ((i = 0; i < exit_wait * 5; i++)); do
    [[ -d "/proc/$job" ]] || break
    sleep 0.2
  done
  if [[ -d "/proc/$job" ]]; then
    skipped=$((skipped + 1))
    runtime_log_warn next_dev_recycle "next dev did not exit on Ctrl+C: left running" \
      "outcome=skipped" "reason=no-exit" "pid=$job" "pane=$pane" "swap_mb=$swap_mb"
    printf 'skip %s: still running %ss after Ctrl+C\n' "$job" "$exit_wait"
    continue
  fi
  sleep 0.5 # let the shell print its prompt before typing
  tmux -S "$socket" send-keys -t "$pane" -l "$command"
  tmux -S "$socket" send-keys -t "$pane" Enter
  acted=$((acted + 1))
  runtime_log_warn next_dev_recycle "restarted next dev over the swap limit" \
    "outcome=restarted" "pid=$job" "pane=$pane" "swap_mb=$swap_mb" \
    "limit_mb=$((limit_kb / 1024))" "duration_ms=$(( $(runtime_log_now_ms) - started ))" \
    "command=$command"
  printf 'restarted %s in %s (%s MiB swap): %s\n' "$job" "$pane" "$swap_mb" "$command"
done
if (( acted || skipped )); then
  runtime_log_info next_dev_recycle "scan completed" "mode=$mode" "restarted=$acted" "skipped=$skipped"
fi
exit 0
