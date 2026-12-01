#!/usr/bin/env bash
# Behavioral: scripts/runtime/next-dev-recycle.sh on a private tmux.
# Swap cannot be faked, so the limit is 0 MiB and every `next dev` qualifies;
# what is checked is the decision: a busy pane waits, an idle one is restarted
# in place (Ctrl+C, the same command typed again), dry-run touches nothing,
# and a server outside tmux is never killed.
set -u
unset TMUX

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
recycle="$repo_root/scripts/runtime/next-dev-recycle.sh"
root="$(mktemp -d)"
socket="$root/sock"
log="$root/runtime.log"
pass=0 fail=0
outside=''
cleanup() {
  tmux -S "$socket" kill-server 2>/dev/null
  [[ -n "$outside" ]] && kill "$outside" 2>/dev/null
  rm -rf "$root"
}
trap cleanup EXIT

check() {
  if [[ "$2" == yes ]]; then pass=$((pass + 1)); printf '  PASS  %s\n' "$1"
  else fail=$((fail + 1)); printf '  FAIL  %s\n' "$1"; fi
}

# a stand-in dev server shaped like the real one: `node …/next dev`
# (`node` here is bash under that name, running a loop)
mkdir -p "$root/bin" "$root/app" "$root/agent"
ln -s "$(command -v bash)" "$root/bin/node"
printf 'while :; do sleep 1; done\n' >"$root/bin/next"
# an agent CLI that starts a dev server inside its own pane
ln -s "$(command -v bash)" "$root/agent/claude"
# (two commands: bash would exec a lone one, and the agent must stay the parent)
printf '"%s" "%s" dev\ntrue\n' "$root/bin/node" "$root/bin/next" >"$root/agent/session"

run() {
  env NEXT_DEV_TMUX_SOCKETS="$socket" NEXT_DEV_SWAP_LIMIT_MB=0 \
    WEZTERM_RUNTIME_LOG_FILE="$log" WEZTERM_RUNTIME_LOG_LEVEL=info \
    WEZTERM_RUNTIME_LOG_ENABLED=1 WEZTERM_RUNTIME_LOG_CATEGORIES='' "$recycle" "$@"
}
server_pid() {
  pgrep -f "$root/bin/node $root/bin/next dev" | while read -r p; do
    [[ "$(ps -o ppid= -p "$p" | tr -d ' ')" == "$(tmux -S "$socket" display -p -t t '#{pane_pid}')" ]] && echo "$p"
  done | head -1
}
wait_for() { # cmd, tries
  for ((i = 0; i < ${2:-50}; i++)); do eval "$1" && return 0; sleep 0.1; done
  return 1
}

tmux -S "$socket" -f /dev/null new-session -d -s t -c "$root/app" 'bash --norc --noprofile -i'
sleep 0.3
tmux -S "$socket" send-keys -t t "$root/bin/node $root/bin/next dev" Enter
wait_for '[[ -n "$(server_pid)" ]]'
first=$(server_pid)
check "stand-in server started in the pane" "$([[ -n "$first" ]] && echo yes)"

# busy pane (output just now): waits for the next run
out=$(NEXT_DEV_IDLE_MIN=10 run --kill)
check "a pane with recent output is skipped" "$([[ "$out" == *"had output"* && "$(server_pid)" == "$first" ]] && echo yes)"
check "the skip is logged with its reason" "$(grep -q 'outcome="skipped".*reason="active"' "$log" && echo yes)"

# dry-run: says what it would do, does nothing
out=$(NEXT_DEV_IDLE_MIN=0 run --dry-run)
check "dry-run names the restart" "$([[ "$out" == *"would restart $first"* ]] && echo yes)"
check "dry-run leaves the server" "$([[ "$(server_pid)" == "$first" ]] && echo yes)"

# idle pane: Ctrl+C, then the same command typed in the same pane
out=$(NEXT_DEV_IDLE_MIN=0 run --kill)
check "an idle pane is restarted" "$([[ "$out" == *"restarted $first"* ]] && echo yes)"
wait_for '[[ -n "$(server_pid)" && "$(server_pid)" != "$first" ]]'
second=$(server_pid)
check "a new server runs in the same pane" "$([[ -n "$second" && "$second" != "$first" ]] && echo yes)"
check "the old server is gone" "$([[ ! -d /proc/$first ]] && echo yes)"
check "the new server runs in the original directory" "$([[ "$(readlink /proc/"$second"/cwd)" == "$root/app" ]] && echo yes)"
check "the restart is logged" "$(grep -q 'outcome="restarted"' "$log" && echo yes)"

# outside tmux: logged, never killed
setsid "$root/bin/node" "$root/bin/next" dev >/dev/null 2>&1 &
outside=$!
sleep 0.3
out=$(NEXT_DEV_IDLE_MIN=0 run --kill)
check "a server outside tmux is left alone" "$([[ "$out" == *"not started from a tmux shell"* && -d /proc/$outside ]] && echo yes)"
check "and logged as no-pane" "$(grep -q 'reason="no-pane"' "$log" && echo yes)"

# text that merely mentions it is no dev server (an agent's grep, a comment)
tmux -S "$socket" new-window -d -t t -n words 'bash -c "sleep 600 # next dev"'
sleep 0.3
out=$(NEXT_DEV_IDLE_MIN=0 run --dry-run)
check "a command line mentioning next dev is not a server" "$([[ "$out" != *"sleep"* && "$(grep -c . <<<"$out")" -le 2 ]] && echo yes)"

# started by an agent inside its pane: walking up reaches `claude`, never Ctrl+C it
tmux -S "$socket" new-window -d -t t -n agent -c "$root/app" 'bash --norc --noprofile -i'
sleep 0.3
tmux -S "$socket" send-keys -t t:agent "$root/agent/claude $root/agent/session" Enter
agent_server_pid() {
  pgrep -f "$root/bin/node $root/bin/next dev" | while read -r p; do
    [[ "$(ps -o comm= -p "$(ps -o ppid= -p "$p" | tr -d ' ')")" == claude ]] && echo "$p"
  done | head -1
}
wait_for '[[ -n "$(agent_server_pid)" ]]'
agent_server=$(agent_server_pid)
out=$(NEXT_DEV_IDLE_MIN=0 run --kill)
check "a server an agent started is not restarted" "$([[ "$out" == *"not typed at the shell"* && -n "$agent_server" && -d /proc/$agent_server ]] && echo yes)"
check "and logged as not-direct" "$(grep -q 'reason="not-direct"' "$log" && echo yes)"

# a pane that runs the agent itself (no shell): nowhere to type it back
tmux -S "$socket" new-window -d -t t -n bare "$root/agent/claude $root/agent/session"
sleep 0.5
out=$(NEXT_DEV_IDLE_MIN=0 run --kill)
check "a pane without a shell is left alone" "$([[ "$out" == *"does not run a shell"* ]] && echo yes)"

# under the limit: nothing to say
out=$(NEXT_DEV_TMUX_SOCKETS="$socket" NEXT_DEV_SWAP_LIMIT_MB=999999 NEXT_DEV_IDLE_MIN=0 "$recycle" --kill)
check "under the limit nothing happens" "$([[ -z "$out" ]] && echo yes)"

printf '\n%d passed, %d failed\n' "$pass" "$fail"
((fail == 0))
