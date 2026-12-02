#!/usr/bin/env bash
# Unit test for agent-otel-lib.sh: bounded wait for a starting collector and the
# per-launch injection log line (outcome / reason / waited_ms).
set -euo pipefail
REPO="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
TMP="$(mktemp -d)"; trap 'rm -rf "$TMP"' EXIT
export HOME="$TMP/home"; mkdir -p "$HOME"
export WEZDECK_TOKEN_RATE_STATUS="$TMP/status.json"
LOG="$TMP/log"
mkdir -p "$TMP/bin"
cat > "$TMP/bin/systemctl" <<'S'
#!/usr/bin/env bash
printf '%s\n' "${FAKE_UNIT_STATE:-inactive}"
S
chmod +x "$TMP/bin/systemctl"
export PATH="$TMP/bin:$PATH"

# shellcheck disable=SC1091
. "$REPO/scripts/runtime/agent-otel-lib.sh"
runtime_log_info() { shift 2; printf '%s\n' "$*" >> "$LOG"; }
LISTEN_AFTER=-1
POLLS=0
wezdeck_otel_collector_listening() {
  POLLS=$((POLLS + 1))
  (( LISTEN_AFTER >= 0 && POLLS > LISTEN_AFTER ))
}
reset() { : > "$LOG"; POLLS=0; unset CLAUDE_CODE_ENABLE_TELEMETRY OTEL_EXPORTER_OTLP_LOGS_ENDPOINT OTEL_RESOURCE_ATTRIBUTES; }
fail() { printf 'FAIL %s\n' "$1"; cat "$LOG"; exit 1; }

# 1. Collector starting, binds on the 3rd poll -> injected after ~200ms wait.
reset; touch "$WEZDECK_TOKEN_RATE_STATUS"; LISTEN_AFTER=2; FAKE_UNIT_STATE=activating WEZDECK_OTEL_WAIT_MS=1000
export FAKE_UNIT_STATE WEZDECK_OTEL_WAIT_MS
wezdeck_otel_configure_agent claude
[[ "${CLAUDE_CODE_ENABLE_TELEMETRY:-}" == 1 ]] || fail "starting collector should be injected"
grep -q 'outcome=injected port=43180 waited_ms=200' "$LOG" || fail "injected log with waited_ms=200"
echo "PASS starting collector is awaited and injected"

# 2. Unit inactive -> no wait, skipped with reason.
reset; LISTEN_AFTER=-1; FAKE_UNIT_STATE=inactive
wezdeck_otel_configure_agent claude
[[ -z "${CLAUDE_CODE_ENABLE_TELEMETRY:-}" ]] || fail "down collector must not inject"
grep -q 'outcome=skipped reason=collector_down port=43180 waited_ms=0' "$LOG" || fail "skip log"
echo "PASS stopped collector is skipped without waiting"

# 3. Starting but never binds -> bounded by WEZDECK_OTEL_WAIT_MS.
reset; FAKE_UNIT_STATE=activating WEZDECK_OTEL_WAIT_MS=300
start=$(date +%s%N)
wezdeck_otel_configure_agent codex
elapsed=$(( ($(date +%s%N) - start) / 1000000 ))
(( elapsed < 1500 )) || fail "wait must be bounded (${elapsed}ms)"
(( ${#WEZDECK_OTEL_CODEX_ARGS[@]} == 0 )) || fail "codex args must stay empty"
grep -q 'outcome=skipped reason=collector_down port=43180 waited_ms=300' "$LOG" || fail "bounded skip log"
echo "PASS wait is bounded"

# 4. No status file (never installed for this HOME) -> no systemctl wait.
reset; rm -f "$WEZDECK_TOKEN_RATE_STATUS"; FAKE_UNIT_STATE=activating WEZDECK_OTEL_WAIT_MS=1000
wezdeck_otel_configure_agent grok
grep -q 'waited_ms=0' "$LOG" || fail "uninstalled HOME must not wait"
echo "PASS uninstalled HOME does not wait"

# 5. Preset endpoint / disabled / agy.
reset; OTEL_EXPORTER_OTLP_ENDPOINT=http://x wezdeck_otel_configure_agent claude
grep -q 'reason=endpoint_preset' "$LOG" || fail "endpoint_preset"
reset; WEZDECK_OTEL_ENABLED=0 wezdeck_otel_configure_agent claude
grep -q 'reason=disabled' "$LOG" || fail "disabled"
reset; wezdeck_otel_configure_agent agy
[[ ! -s "$LOG" ]] || fail "agy has no OTel route; no log line"
echo "PASS skip reasons"
