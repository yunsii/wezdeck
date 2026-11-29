#!/usr/bin/env bash
# Isolated lifecycle checks: one test stack per browser scenario, then pixels.
set -euo pipefail

repo="$(cd "$(dirname "$0")/../.." && pwd)"
cd "$repo"
out="${WEZDECK_LIFECYCLE_OUT:-${XDG_STATE_HOME:-$HOME/.local/state}/wezdeck/lifecycle-check/$(date +%Y%m%d-%H%M%S)}"
port="${WEZDECK_LIFECYCLE_PORT:-$((32000 + $$ % 20000))}"
visual=1
quick=0
while (($#)); do
  case "$1" in
    --out) out="$2"; shift 2 ;;
    --port) port="$2"; shift 2 ;;
    --no-visual) visual=0; shift ;;
    --quick) quick=1; shift ;;
    -h|--help) sed -n '2,18p' "$0"; exit 0 ;;
    *) printf 'usage: %s [--out DIR] [--port PORT] [--quick] [--no-visual]\n' "$0" >&2; exit 2 ;;
  esac
done
[[ "$port" =~ ^[0-9]+$ ]] && ((port >= 1024 && port <= 65535)) || {
  printf 'invalid lifecycle test port: %s\n' "$port" >&2; exit 2;
}
if curl -fsS -m 2 "http://127.0.0.1:$port/relay/health" >/dev/null 2>&1; then
  printf 'lifecycle test port %s already serves a relay\n' "$port" >&2
  exit 2
fi
mkdir -p "$out"
results="$out/results.ndjson"
: > "$results"
active_stack=''
cleanup() {
  [[ -n "$active_stack" ]] || return 0
  WEZDECK_TEST_STACK_DIR="$active_stack" WEZDECK_TEST_STACK_PORT="$port" \
    "$repo/scripts/dev/remote-test-stack.sh" stop >/dev/null 2>&1 || true
}
trap cleanup EXIT INT TERM

run_case() {
  local name="$1" test="$2" started elapsed rc=0 stack log
  stack="$(mktemp -d /tmp/wdlc.XXXXXX)"
  active_stack="$stack"
  log="$out/$name.log"
  started="$(date +%s%3N)"
  WEZDECK_TEST_STACK_DIR="$stack" WEZDECK_TEST_STACK_PORT="$port" \
    "$repo/scripts/dev/web-affected-tests.sh" --run "web/tests/$test" > "$log" 2>&1 || rc=$?
  elapsed=$(( $(date +%s%3N) - started ))
  cleanup
  active_stack=''
  jq -nc --arg name "$name" --arg log "$log" --arg stack "$stack" \
    --argjson rc "$rc" --argjson ms "$elapsed" \
    '{name:$name,ok:($rc == 0),exit_code:$rc,duration_ms:$ms,log:$log,stack:(if $rc == 0 then null else $stack end)}' >> "$results"
  if ((rc == 0)); then
    rm -rf -- "$stack"
    printf 'PASS %-25s %5dms\n' "$name" "$elapsed"
  else
    printf 'FAIL %-25s %5dms  log=%s stack=%s\n' "$name" "$elapsed" "$log" "$stack" >&2
    tail -22 "$log" >&2
  fi
}

cases=(
  'new-session:session-new.cdp.test.ts'
  'new-process:session-restart.cdp.test.ts'
  'group-switch:session-chat-group.cdp.test.ts'
  'delete-session:session-delete.cdp.test.ts'
)
if ((!quick)); then
  cases+=(
    'stable-navigation:session-stable.cdp.test.ts'
    'pin-and-redirect:session-pin.cdp.test.ts'
    'send-settlement:session-send-visibility.cdp.test.ts'
    'optimistic-settlement:optimistic-ui.cdp.test.ts'
  )
fi
for item in "${cases[@]}"; do
  run_case "${item%%:*}" "${item#*:}"
done

if ((visual)); then
  stack="$(mktemp -d /tmp/wdlc.XXXXXX)"
  active_stack="$stack"
  started="$(date +%s%3N)"
  rc=0
  WEZDECK_TEST_STACK_DIR="$stack" WEZDECK_TEST_STACK_PORT="$port" \
    WEZDECK_WEB_FRAME_PROBE_STATE_DIR="$stack/browser" \
    "$repo/scripts/dev/web-frame-probe.sh" sessions --status running --out "$out/frames" \
    > "$out/visual.log" 2>&1 || rc=$?
  elapsed=$(( $(date +%s%3N) - started ))
  space="$(cat "$stack/browser/space" 2>/dev/null || true)"
  if [[ "$space" =~ ^[0-9]+$ ]]; then
    ego-browser nodejs -e "const task=await taskSpace($space);await task.finish({keep:[]})" \
      >/dev/null 2>&1 || true
  fi
  cleanup
  active_stack=''
  jq -nc --arg log "$out/visual.log" --arg stack "$stack" \
    --argjson rc "$rc" --argjson ms "$elapsed" \
    '{name:"switch-pixels",ok:($rc == 0),exit_code:$rc,duration_ms:$ms,log:$log,stack:(if $rc == 0 then null else $stack end)}' >> "$results"
  if ((rc == 0)); then
    rm -rf -- "$stack"
    printf 'PASS %-25s %5dms\n' switch-pixels "$elapsed"
  else
    printf 'FAIL switch-pixels  log=%s stack=%s\n' "$out/visual.log" "$stack" >&2
    tail -22 "$out/visual.log" >&2
  fi
fi

jq -s --arg out "$out" '{ok:all(.[];.ok),out:$out,checks:.,failed:[.[]|select(.ok|not)|.name]}' \
  "$results" > "$out/summary.json"
printf 'summary=%s\n' "$out/summary.json"
jq -e '.ok' "$out/summary.json" >/dev/null
