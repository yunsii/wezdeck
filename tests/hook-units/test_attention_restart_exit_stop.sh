#!/usr/bin/env bash
# A managed restart (session-restart.sh, e.g. the relay's upgrade restart)
# kills the agent; its exit Stop can land after the script clears
# restart_pending. That Stop must not turn an idle row into 完成 or move it
# to the top (2026-12-02: three idle grok sessions did after an upgrade).
set -euo pipefail
# Agent panes inherit the live attention path; a direct run must not write
# fixtures there.
unset WEZDECK_ATTENTION_STATE_PATH

ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TEST_ROOT="$(mktemp -d /tmp/wezdeck-attention-restart.XXXXXX)"
trap 'rm -rf "$TEST_ROOT"' EXIT
export HOME="$TEST_ROOT/home"
export XDG_STATE_HOME="$TEST_ROOT/state"
export WEZDECK_ATTENTION_STATE_PATH="$TEST_ROOT/attention.json"
export WEZTERM_ATTENTION_LOCK_FILE="$TEST_ROOT/attention.lock"
export WEZTERM_RUNTIME_LOG_ENABLED=0
# shellcheck disable=SC1091
source "$ROOT/scripts/runtime/attention-state-lib.sh"
# shellcheck disable=SC1091
source "$ROOT/scripts/runtime/attention-restart-lib.sh"

S="$WEZDECK_ATTENTION_STATE_PATH"
fail=0
check() { local d="$1"; shift; if "$@" >/dev/null 2>&1; then echo "ok   $d"; else echo "FAIL $d"; fail=1; fi; }
up() { attention_state_upsert "$1" '' /tmp/tmux-test work @1 "$2" "$3" r main '' '' grok; }

# idle session, restarted: pending set, then cleared by the script
up sid-a %1 idle
before="$(jq -c '.entries["sid-a"] | {status, ts}' "$S")"
attention_state_mark_restart_pending sid-a
check "restart records its time" jq -e '.entries["sid-a"] | .restart_pending == true and .restart_ts > 0' "$S"
attention_state_clear_restart_pending sid-a
check "clearing pending keeps the restart time" jq -e '.entries["sid-a"] | (has("restart_pending") | not) and .restart_ts > 0' "$S"
up sid-a %1 done
up sid-a %1 done # Grok sends stop and Stop
check "the exit Stop leaves the row idle" jq -e '.entries["sid-a"].status == "idle"' "$S"
check "and does not move it" test "$(jq -c '.entries["sid-a"] | {status, ts}' "$S")" == "$before"

# the next real turn completes as usual and drops the marker
up sid-a %1 running
check "a real turn drops the restart time" jq -e '.entries["sid-a"] | has("restart_ts") | not' "$S"
up sid-a %1 done
check "and its Stop is a completion" jq -e '.entries["sid-a"].status == "done"' "$S"

# outside the window a Stop counts again. Pin "now": a CI wall clock that
# steps back would put the Stop before restart_ts, still inside a 0 window.
t0=$(( $(date +%s) * 1000 ))
WEZDECK_ATTENTION_NOW_MS=$t0 up sid-b %2 idle
WEZDECK_ATTENTION_NOW_MS=$t0 attention_state_mark_restart_pending sid-b
WEZDECK_ATTENTION_NOW_MS=$t0 attention_state_clear_restart_pending sid-b
WEZDECK_ATTENTION_NOW_MS=$((t0 + 1)) ATTENTION_RESTART_EXIT_MS=0 up sid-b %2 done
check "after the window a Stop is a completion" jq -e '.entries["sid-b"].status == "done"' "$S"

# a restart that interrupts a running turn still reports its end
up sid-c %3 running
attention_state_mark_restart_pending sid-c
up sid-c %3 done
check "a running turn cut by a restart still ends" jq -e '.entries["sid-c"].status == "done"' "$S"

exit "$fail"
