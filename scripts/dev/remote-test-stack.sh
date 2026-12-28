#!/usr/bin/env bash
# Local remote-access test stack: the production web build (vite preview with
# the Worker + HostRelay Durable Object on :3018, WEZDECK_TEST_STACK_PORT) and a throwaway host relay,
# with EVERY path the relay writes or reads pointed into a temp dir — attention
# file, device approvals, phone uploads, Claude status snapshots. Twice a
# hand-typed stack missed WEZDECK_REMOTE_UPLOADS and test uploads landed in
# the real ~/.local/state/wezdeck/remote-uploads; this script is the fix.
#
#   scripts/dev/remote-test-stack.sh start [--home DIR]   # build + start, print env
#   scripts/dev/remote-test-stack.sh ensure [--home DIR]  # reuse a current stack, else start
#   scripts/dev/remote-test-stack.sh restart-relay        # the relay only (browser sockets stay up)
#   scripts/dev/remote-test-stack.sh env                  # print the test env again
#   scripts/dev/remote-test-stack.sh stop
#
# `start` prints `export …` lines for the cdp tests (WEZDECK_TEST_ATTENTION,
# WEZDECK_TEST_DEVICES, WEZDECK_TEST_UPLOADS); `--home DIR` runs the relay
# with HOME=DIR so it reads fixture transcripts instead of the real ones.
# The real relay (systemd wezdeck-relay) is never touched.
# Reads are open on this throwaway relay (WEZDECK_RELAY_OPEN_READS=1: the
# test browsers' device keys are made in the page and cannot be pre-approved);
# WEZDECK_TEST_GATED_READS=1 starts it gated like production, to walk the
# approve-then-read path by hand.
# Builds are skip-if-current: the relay by build.sh, the web when
# web/dist/client/build.json already carries the web source fingerprint (a
# release then deploys that same dist without building again). `ensure`
# keeps a running stack whose web build and relay both match the sources —
# the cdp tests' own version check (web/tests/version.setup.ts), done here
# first so a current stack is not torn down and rebuilt.
set -euo pipefail

REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
STATE="${WEZDECK_TEST_STACK_DIR:-${TMPDIR:-/tmp}/wezdeck-remote-test-stack}"
# a second stack (another worktree / session) needs its own port + state dir.
# `start` records the port in the state dir: a later restart-relay called
# without WEZDECK_TEST_STACK_PORT (a cdp test, 2026-12-01) fell back to 3018
# and joined another session's HostRelay, knocking its relay off.
PORT="${WEZDECK_TEST_STACK_PORT:-$(cat "$STATE/port" 2>/dev/null || echo 3018)}"

print_env() {
  cat <<EOF
export WEZDECK_TEST_ATTENTION=$STATE/attention.json
export WEZDECK_TEST_SESSIONS=$STATE/sessions.json
export WEZDECK_TEST_DEVICES=$STATE/devices.json
export WEZDECK_TEST_UPLOADS=$STATE/uploads
export WEZDECK_TEST_CLAUDE_STATUS=$STATE/claude-status
export WEZDECK_TEST_HABIT_DIR=$STATE/habit-weekly
export WEZDECK_TEST_INPUT_METRICS=$STATE/input-metrics.ndjson
export WEZDECK_RELAY_CONTROL=$STATE/relay.sock
export WEZDECK_TEST_STACK_DIR=$STATE
export WEZDECK_TEST_STACK_PORT=$PORT
export WEZDECK_REMOTE_URL=http://127.0.0.1:$PORT
EOF
}

stop() {
  tmux -S "$STATE/new.sock" kill-server 2>/dev/null || true
  for f in relay vite; do
    if [[ -f "$STATE/$f.pid" ]]; then
      local pid
      pid="$(cat "$STATE/$f.pid")"
      pkill -P "$pid" 2>/dev/null || true
      kill "$pid" 2>/dev/null || true
      rm -f "$STATE/$f.pid"
    fi
  done
}

built_web_id() {
  sed -n 's/.*"buildId":"\([^"]*\)".*/\1/p' "$REPO/web/dist/client/build.json" 2>/dev/null
}

stack_script_id() { sha1sum "$REPO/scripts/dev/remote-test-stack.sh" | cut -c1-12; }
alive() { [[ -f "$STATE/$1.pid" ]] && kill -0 "$(cat "$STATE/$1.pid")" 2>/dev/null; }

# a running stack serving these sources, with the relay HOME asked for
# (`start` records it; a stack started for fixture transcripts is not the
# one a plain run wants, and the other way round)
current() {
  local want_home="${1:-}"
  alive vite && alive relay || return 1
  [[ "$(cat "$STATE/home" 2>/dev/null)" == "$want_home" ]] || return 1
  # the relay's env comes from this script: a stack started by an older copy
  # keeps the old env (WEZDECK_AUTOTITLE=0 came in on 2026-12-03)
  [[ "$(cat "$STATE/stack-script" 2>/dev/null)" == "$(stack_script_id)" ]] || return 1
  local served running
  served="$(curl -sf -m 3 "http://127.0.0.1:$PORT/build.json?t=$(date +%s%N)" |
    sed -n 's/.*"buildId":"\([^"]*\)".*/\1/p')"
  [[ "$served" == "$("$REPO/scripts/dev/source-fingerprint.sh" web)" ]] || return 1
  # the page's own script must load: wezdeck-release.sh rebuilds web/dist in
  # place (same fingerprint), and a running preview kept rendering the old
  # bundle's script name — a 500 on every page until restarted (2026-11-24)
  local script
  script="$(curl -sf -m 3 "http://127.0.0.1:$PORT/console/sessions" |
    grep -ao '/assets/[^"]*\.js' | head -1)"
  [[ -n "$script" ]] && curl -sf -m 3 -o /dev/null "http://127.0.0.1:$PORT$script" || return 1
  running="$(grep -o 'event=connected .*version=[^ ]*' "$STATE/relay.out" 2>/dev/null |
    tail -1 | sed 's/.*version=//')"
  [[ "$running" == "$("$REPO/scripts/dev/source-fingerprint.sh" native/wezdeck-host)" ]]
}

ensure() {
  local home=''
  [[ "${1:-}" == --home ]] && home="${2:-}"
  if current "$home"; then
    echo "# test stack current on http://127.0.0.1:$PORT (reused)"
    print_env
  else
    start "$@"
  fi
}

# the relay alone (start, restart-relay): HOME for fixture transcripts, and
# gated or open reads as `start` recorded them
# WEZDECK_AUTOTITLE=0: auto-titling runs the real agent CLIs (codex cloned
# its plugins from GitHub into the fixture HOME, outliving `stop` and failing
# the fixture cleanup with ENOTEMPTY); tests mock the autotitle API instead
start_relay() {
  local home="${1:-}"
  (exec env ${home:+HOME="$home"} \
    WEZDECK_RELAY_URL="ws://127.0.0.1:$PORT/relay/host" \
    WEZDECK_RELAY_HOST_TOKEN=dev-host-token \
    WEZDECK_RELAY_LOG_DIR="$STATE/relaylog" \
    WEZDECK_ATTENTION_FILE="$STATE/attention.json" \
    WEZDECK_REMOTE_DEVICES="$STATE/devices.json" \
    WEZDECK_REMOTE_UPLOADS="$STATE/uploads" \
    WEZDECK_CLAUDE_STATUS_DIR="$STATE/claude-status" \
    WEZDECK_RELAY_CONTROL="$STATE/relay.sock" \
    WEZDECK_AGENT_PROFILE_SETTINGS_DIR="$STATE/agent-profiles" \
    WEZDECK_ACCESS_LEDGER="$STATE/access-ledger.json" \
    WEZDECK_RESOURCE_PUSH_STATE_FILE="$STATE/resource-push.json" \
    WEZDECK_SESSION_PINS="$STATE/session-pins.json" \
    WEZDECK_CHAT_ORDER="$STATE/chat-order.json" \
    WEZDECK_SESSION_ANNOTATIONS="$STATE/session-annotations.json" \
    WEZDECK_SESSIONS_FILE="$STATE/sessions.json" \
    WEZDECK_SESSION_TITLES_FILE="$STATE/session-titles.json" \
    WEZDECK_AUTOTITLE_CONFIG_FILE="$STATE/autotitle-config.json" \
    WEZDECK_AGENT_UPGRADE=0 \
    WEZDECK_AUTO_DORMANT=0 \
    WEZDECK_AUTOTITLE=0 \
    WEZDECK_SENT_MESSAGES="$STATE/sent-messages.json" \
    WEZDECK_DEFERRED_MESSAGES="$STATE/deferred-messages.json" \
    WEZDECK_HABIT_SNAPSHOT_DIR="$STATE/habit-weekly" \
    WEZDECK_WEB_INPUT_METRICS_FILE="$STATE/input-metrics.ndjson" \
    WEZDECK_HABIT_SYSTEMD_DIR="$STATE/systemd-user" \
    WEZDECK_HABIT_SYSTEMCTL="$STATE/fake-habit-systemctl" \
    WEZDECK_SCHEDULE_SYSTEMCTL="$STATE/fake-schedule-systemctl" \
    WEZDECK_SCHEDULE_CRONTAB="$STATE/fake-schedule-crontab" \
    WEZDECK_SCHEDULE_CRON_SOURCE="$STATE/cron.source" \
    WEZDECK_SCHEDULE_FE1_URL=off \
    WEZDECK_SESSION_NEW_CMD="$STATE/fake-open-task-window" \
    WEZDECK_SESSION_REUSE_CMD="$STATE/fake-reuse-workstation" \
    WEZDECK_SESSION_RESTART_CMD="$STATE/fake-session-restart" \
    WEZDECK_SESSION_HANDOFF_CMD="$STATE/fake-session-handoff" \
    WEZDECK_SESSION_ASK_CMD="$STATE/fake-session-ask" \
    TICKETS_ROOT="$STATE/tickets" \
    WEZDECK_TICKET_RUN_CMD="$STATE/fake-ticket-run" \
    TICKET_COLLAB_RUN_CMD="$STATE/fake-ticket-run" \
    WEZDECK_REPO="$REPO" \
    WEZDECK_RELAY_OPEN_READS="$([[ "$(cat "$STATE/gated" 2>/dev/null)" == 1 ]] && echo 0 || echo 1)" \
    WEZDECK_TEST_FAKE_AGENT_PANES=1 \
    "$REPO/native/wezdeck-host/bin/wezdeck-host" relay) \
    >"$STATE/relay.out" 2>&1 </dev/null &
  echo $! >"$STATE/relay.pid"
  # 30 s: stacks started side by side (web-cdp-parallel.sh) load the host;
  # 10 s once timed a relay out that connected a moment later
  for _ in $(seq 1 60); do
    grep -q 'event=connected' "$STATE/relay.out" 2>/dev/null && break
    sleep 0.5
  done
  grep -q 'event=connected' "$STATE/relay.out" || { echo "test relay did not connect; see $STATE/relay.out" >&2; exit 1; }
}

# a relay restart with the browser's socket to the Worker still up: the host
# forgets which device each connection said hello as (relay_auth.go) — the
# case remote-link.ts re-says hello for
restart_relay() {
  if [[ -f "$STATE/relay.pid" ]]; then
    local pid
    pid="$(cat "$STATE/relay.pid")"
    pkill -P "$pid" 2>/dev/null || true
    kill "$pid" 2>/dev/null || true
  fi
  start_relay "$(cat "$STATE/home" 2>/dev/null)"
  echo "# test relay restarted"
}

start() {
  local home=''
  while [[ $# -gt 0 ]]; do
    case "$1" in
      --home) home="$2"; shift 2 ;;
      *) echo "unknown option $1" >&2; exit 1 ;;
    esac
  done
  stop
  # unix sockets cap paths at 108 bytes: a long state dir silently loses relay.sock
  if (( ${#STATE} > 90 )); then
    echo "state dir too long for unix sockets (${#STATE} > 90): set WEZDECK_TEST_STACK_DIR shorter" >&2
    exit 1
  fi
  # someone else's stack on this port would get our relay as its host
  # (each replaces the other): refuse instead of sharing it
  if curl -sf -m 2 "http://127.0.0.1:$PORT/build.json" >/dev/null 2>&1; then
    echo "port $PORT already serves another test stack: set WEZDECK_TEST_STACK_PORT (and a separate WEZDECK_TEST_STACK_DIR)" >&2
    exit 1
  fi
  mkdir -p "$STATE/uploads" "$STATE/claude-status" "$STATE/relaylog"
  echo "$PORT" >"$STATE/port"
  # Each stack owns fresh send and deferred queues. CDP fixtures must not
  # inherit pending records from an earlier run or a release retry.
  rm -f "$STATE/sent-messages.json" "$STATE/sent-messages.json.lock"
  rm -f "$STATE/deferred-messages.json" "$STATE/deferred-messages.json.lock"
  printf '%s' "$home" >"$STATE/home"
  stack_script_id >"$STATE/stack-script"
  printf '%s' "${WEZDECK_TEST_GATED_READS:-}" >"$STATE/gated"
  [[ -f "$STATE/attention.json" ]] || echo '{"entries":{}}' >"$STATE/attention.json"
  # stand-in for open-task-window (phone 新会话, session_new.go): a real
  # `git worktree add` in whatever throwaway repo the test offers, its pane a
  # `cat` on the stack's own tmux socket — never a real agent or tmux server
  cat >"$STATE/fake-open-task-window" <<FAKE
#!/usr/bin/env bash
set -euo pipefail
[[ "\$1" == --no-attach && "\$2" == --description ]] || { echo "fake: bad args \$*" >&2; exit 2; }
if [[ "\$4" == --agent-profile ]]; then
  set -- "\$1" "\$2" "\$3" "\${@:6}"
fi
[[ "\$4" == -- ]] || { echo "fake: bad args \$*" >&2; exit 2; }
description="\$3"; name="\$5"
path="\$PWD/.worktrees/\$name"
git worktree add -q -b "dev/\$name" "\$path" >&2
[[ -z "\$description" ]] || git config "branch.dev/\$name.description" "\$description"
tmux -S "$STATE/new.sock" new-session -d -s "\$name" -c "\$path" -x 100 -y 20 "sh -c 'echo ready; exec cat'"
echo "branch_name=dev/\$name"
echo "worktree_path=\$path"
echo "window_id=\$(tmux -S "$STATE/new.sock" display-message -p -t "\$name" '#{window_id}')"
echo "tmux_socket=$STATE/new.sock"
FAKE
  chmod +x "$STATE/fake-open-task-window"
  # stand-in for reuse-workstation (新会话 on an idle direction): records the
  # slot, opens a fresh `cat` pane for it — no recycle, no agent
  cat >"$STATE/fake-reuse-workstation" <<FAKE
#!/usr/bin/env bash
set -euo pipefail
[[ "\$1" == --no-attach ]] || { echo "fake: bad args \$*" >&2; exit 2; }
if [[ "\$2" == --agent-profile ]]; then
  set -- "\$1" "\${@:4}"
fi
[[ -d "\$2" ]] || { echo "fake: bad args \$*" >&2; exit 2; }
path="\$2"; s="reuse-\$RANDOM"
echo "\$path" >>"$STATE/reused"
tmux -S "$STATE/new.sock" new-session -d -s "\$s" -c "\$path" -x 100 -y 20 "sh -c 'echo ready; exec cat'"
echo "branch_name=\$(git -C "\$path" branch --show-current)"
echo "worktree_path=\$path"
echo "window_id=\$(tmux -S "$STATE/new.sock" display-message -p -t "\$s" '#{window_id}')"
echo "tmux_socket=$STATE/new.sock"
echo "session=\$s"
FAKE
  chmod +x "$STATE/fake-reuse-workstation"
  # stand-in for session-restart.sh (重启会话 / 新开会话, session_restart.go):
  # records each call in restart.log, never respawns a pane; a fresh start
  # names a new conversation like the real Claude path
  cat >"$STATE/fake-session-restart" <<FAKE
#!/usr/bin/env bash
echo "\$*" >>"$STATE/restart.log"
if [[ " \$* " == *" --fresh "* ]]; then
  for ((i=0; i<200; i++)); do
    [[ -f "$STATE/restart-hold" ]] || break
    sleep 0.05
  done
  echo "session_id=00000000-0000-4000-8000-000000000001"
fi
echo outcome=respawned
FAKE
  chmod +x "$STATE/fake-session-restart"
  mkdir -p "$STATE/habit-weekly" "$STATE/systemd-user"
  printf '[Timer]\n' >"$STATE/systemd-user/wezdeck-habit-snapshot.timer"
  touch "$STATE/habit-enabled"
  cat >"$STATE/fake-habit-systemctl" <<FAKE
#!/usr/bin/env bash
set -euo pipefail
case " \$* " in
  *" is-enabled "*) [[ -f "$STATE/habit-enabled" ]] && echo enabled || { echo disabled; exit 1; } ;;
  *" show "*"habit-snapshot.timer"*) printf 'ActiveState=active\nNextElapseUSecRealtime=Sat 2026-11-28 12:30:00 +08\nLastTriggerUSec=Sat 2026-11-28 09:00:00 +08\n' ;;
  *" show "*"habit-snapshot.service"*) printf 'Result=success\n' ;;
  *" disable "*) rm -f "$STATE/habit-enabled" ;;
  *" enable "*) touch "$STATE/habit-enabled" ;;
  *" start "*) printf 'started\n' >>"$STATE/habit-refresh.log" ;;
esac
FAKE
  chmod +x "$STATE/fake-habit-systemctl"
  printf '# Morning reminder\n10 9 * * 1-5 /repo/reminder.sh hello\n# Cleanup\n*/30 * * * * /repo/cleanup.sh --safe\n' >"$STATE/cron.source"
  cp "$STATE/cron.source" "$STATE/cron.installed"
  touch "$STATE/disk-timer-enabled"
  cat >"$STATE/fake-schedule-crontab" <<FAKE
#!/usr/bin/env bash
set -euo pipefail
if [[ "\$1" == -l ]]; then cat "$STATE/cron.installed"; else cp "\$1" "$STATE/cron.installed"; fi
FAKE
  chmod +x "$STATE/fake-schedule-crontab"
  cat >"$STATE/fake-schedule-systemctl" <<FAKE
#!/usr/bin/env bash
set -euo pipefail
scope=system
if [[ "\${1:-}" == --user ]]; then scope=user; shift; fi
case "\$1" in
  list-unit-files)
    if [[ "\$scope" == user ]]; then
      state=disabled; [[ -f "$STATE/disk-timer-enabled" ]] && state=enabled
      printf '[{"unit_file":"wezdeck-habit-snapshot.timer","state":"enabled"},{"unit_file":"wezterm-disk-guard.timer","state":"%s"}]\n' "\$state"
    else
      printf '[{"unit_file":"apt-daily.timer","state":"enabled"}]\n'
    fi ;;
  list-timers)
    if [[ "\$scope" == user ]]; then
      printf '[{"unit":"wezdeck-habit-snapshot.timer","activates":"wezdeck-habit-snapshot.service","next":1795840200000000,"last":0},{"unit":"wezterm-disk-guard.timer","activates":"wezterm-disk-guard.service","next":1795836900000000,"last":1795836600000000}]\n'
    else
      printf '[{"unit":"apt-daily.timer","activates":"apt-daily.service","next":1795840200000000,"last":1795836600000000}]\n'
    fi ;;
  show)
    case "\$2" in
      *.timer) printf 'Description=%s\nActiveState=active\nUnit=%s\n' "\$2" "\${2%.timer}.service" ;;
      *.service) printf 'Result=success\n' ;;
    esac ;;
  enable) touch "$STATE/disk-timer-enabled" ;;
  disable) rm -f "$STATE/disk-timer-enabled" ;;
  start) printf '%s\n' "\${@: -1}" >>"$STATE/schedule-start.log" ;;
esac
FAKE
  chmod +x "$STATE/fake-schedule-systemctl"
  # stand-in for session-handoff.sh: record the relay argv, give the test pane
  # a stable ready screen and return a blank switch's pending id. Only the
  # test's own tmux socket is touched; no source transcript is read.
  ln -sf "$(command -v cat)" "$STATE/claude"
  cat >"$STATE/fake-session-handoff" <<FAKE
#!/usr/bin/env bash
echo "\$*" >>"$STATE/handoff.log"
tmux respawn-pane -k -t "\$2" "sh" "-c" "echo ready; exec '$STATE/claude'"
[[ " \$* " == *" --empty "* ]] && echo "session_id=pending-00000000-0000-4000-8000-000000000003"
echo outcome=respawned
FAKE
  chmod +x "$STATE/fake-session-handoff"
  # 让 agent 找: no model call; records the question, picks the newest
  # conversation and says so
  cat >"$STATE/fake-session-ask" <<FAKE
#!/usr/bin/env bash
IFS= read -r question
printf '%s\n' "\$question" >>"$STATE/session-ask.log"
cat >/dev/null
# a search that takes a while (the page closes and reloads meanwhile)
[[ "\$question" == *慢* ]] && sleep 4
echo provider=fake >&2
echo '{"matches":[{"n":1,"why":"fake agent: the newest conversation"}]}'
FAKE
  chmod +x "$STATE/fake-session-ask"
  # a private copy of the ticket store: reads stay realistic (the tickets
  # page shows real tickets) while 新工单 / replies only write the copy; a
  # ticket run is recorded, never started
  rm -rf "$STATE/tickets"
  if [[ -d "${TICKETS_ROOT:-$HOME/.agent/tickets}" ]]; then
    cp -a "${TICKETS_ROOT:-$HOME/.agent/tickets}" "$STATE/tickets"
  else
    mkdir -p "$STATE/tickets"
  fi
  chmod 700 "$STATE/tickets"
  printf '#!/usr/bin/env bash\necho "$1" >>"%s/ticket-runs"\n' "$STATE" >"$STATE/fake-ticket-run"
  chmod +x "$STATE/fake-ticket-run"
  if ! PATH="$HOME/.local/go/bin:$PATH" "$REPO/native/wezdeck-host/build.sh" >"$STATE/relay-build.log" 2>&1; then
    echo "test relay build failed; see $STATE/relay-build.log" >&2
    return 1
  fi
  # build id = web/ source fingerprint: the cdp tests compare it with the
  # sources they test (web/tests/version.setup.ts) and refuse a stale stack
  local web_id
  web_id="$("$REPO/scripts/dev/source-fingerprint.sh" web)"
  if [[ "$(built_web_id)" != "$web_id" ]]; then
    # VITE_WEZDECK_LOCAL_URL = the tests' stand-in entry (page.route or
    # web/scripts/mock-runtime.mjs on 35791), so the test page never reaches
    # the live wezdeck-local.service on 35793
    (cd "$REPO/web" && WEZDECK_BUILD_ID="$web_id" \
      VITE_WEZDECK_LOCAL_URL=http://127.0.0.1:35791 \
      corepack pnpm exec vite build --configLoader runner >"$STATE/build.log" 2>&1)
  fi
  for d in "$REPO/web/dist/server" "$REPO/web/dist/wezdeck_relay_do"; do
    [[ -d "$d" ]] || continue
    printf 'RELAY_HOST_TOKEN=dev-host-token\nRELAY_CLIENT_TOKEN=dev-client-token\n' >"$d/.dev.vars"
  done
  # the whole subshell is redirected and backgrounded: an un-redirected
  # backgrounded `cd && cmd` keeps $(…) callers' pipe open forever
  (cd "$REPO/web" && exec env WEZDECK_WRANGLER_STATE="$STATE/wrangler" \
    RELAY_HOST_TOKEN=dev-host-token RELAY_CLIENT_TOKEN=dev-client-token \
    corepack pnpm exec vite preview --configLoader runner --port "$PORT" --strictPort) \
    >"$STATE/vite.log" 2>&1 </dev/null &
  echo $! >"$STATE/vite.pid"
  for _ in $(seq 1 40); do
    curl -sf -m 2 -H "authorization: Bearer dev-host-token" "http://127.0.0.1:$PORT/relay/health" >/dev/null && break
    sleep 1
  done
  start_relay "$home"
  echo "# test stack up on http://127.0.0.1:$PORT (state $STATE)"
  print_env
}

case "${1:-}" in
  start) shift; start "$@" ;;
  ensure) shift; ensure "$@" ;;
  restart-relay) restart_relay ;;
  stop) stop ;;
  env) print_env ;;
  *) echo "usage: $0 start [--home DIR] | ensure [--home DIR] | restart-relay | env | stop" >&2; exit 1 ;;
esac
