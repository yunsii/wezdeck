#!/usr/bin/env bash
# Read-only check for the Linux side of the WezDeck Runtime WSL bridge.
#
# Healthy means:
#   - native/wezdeck-host/bin/wezdeck-host exists and is executable
#   - a local framed bridge.status round-trip against a temp socket succeeds
#   - when the local entry (wezdeck-host local, :35793) is up, its GET
#     /api/v1/wsl reports available=true
#
# Exit 1 with a fix line per failure. --advisory always exits 0.
set -euo pipefail

advisory=0
while [[ $# -gt 0 ]]; do
  case "$1" in
    --advisory) advisory=1; shift ;;
    -h|--help)
      printf 'Usage: %s [--advisory]\n' "$(basename "$0")"
      exit 0
      ;;
    *)
      printf 'unknown argument: %s\n' "$1" >&2
      exit 2
      ;;
  esac
done

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd -P)"
bin="$repo_root/native/wezdeck-host/bin/wezdeck-host"
fail=0

note() { printf '[wezdeck-host-check] %s\n' "$*"; }

fail_line() {
  fail=1
  note "warning: $*"
}

check_binary() {
  if [[ -x "$bin" ]]; then
    note "binary ok path=$bin"
    return 0
  fi
  fail_line "missing executable $bin"
  note "fix: $repo_root/native/wezdeck-host/build.sh"
  note "fix: skills/wezdeck-runtime-ops/scripts/sync-runtime.sh  # builds wezdeck-host in the native subflow"
}

# Local framed round-trip: prove the binary can serve and answer bridge.status
# without needing the Windows Runtime process.
check_local_socket() {
  [[ -x "$bin" ]] || return 0

  local sock="" log="" serve_pid="" body=""
  sock="$(mktemp -u "${TMPDIR:-/tmp}/wezdeck-host-check.XXXXXX.sock")"
  log="$(mktemp "${TMPDIR:-/tmp}/wezdeck-host-check.XXXXXX.log")"
  cleanup() {
    if [[ -n "${serve_pid:-}" ]]; then
      kill "$serve_pid" >/dev/null 2>&1 || true
      wait "$serve_pid" >/dev/null 2>&1 || true
    fi
    rm -f "$sock" "$log"
  }
  trap cleanup RETURN

  WEZDECK_WSL_SOCKET="$sock" WEZDECK_WSL_FOREGROUND=1 \
    "$bin" serve >"$log" 2>&1 &
  serve_pid=$!

  local i=0
  while (( i < 40 )); do
    [[ -S "$sock" ]] && break
    sleep 0.05
    i=$((i + 1))
  done
  if [[ ! -S "$sock" ]]; then
    fail_line "local serve did not create socket $sock"
    note "fix: inspect $log after re-running; rebuild with $repo_root/native/wezdeck-host/build.sh"
    return 0
  fi

  if ! body="$(
    WEZDECK_WSL_SOCKET="$sock" python3 - "$sock" <<'PY'
import json, socket, struct, sys
path = sys.argv[1]
req = json.dumps({
    "version": 2,
    "trace_id": "wezdeck-host-check",
    "domain": "bridge",
    "action": "status",
    "payload": {},
}).encode()
with socket.socket(socket.AF_UNIX, socket.SOCK_STREAM) as s:
    s.settimeout(2.0)
    s.connect(path)
    s.sendall(struct.pack("<I", len(req)) + req)
    hdr = s.recv(4)
    if len(hdr) != 4:
        raise SystemExit("short frame header")
    n = struct.unpack("<I", hdr)[0]
    body = b""
    while len(body) < n:
        chunk = s.recv(n - len(body))
        if not chunk:
            break
        body += chunk
print(body.decode())
PY
  )"; then
    fail_line "local bridge.status round-trip failed"
    note "fix: $repo_root/native/wezdeck-host/build.sh"
    return 0
  fi

  if ! printf '%s' "$body" | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d.get("ok") is True; r=d.get("result") or {}; assert r.get("available") is True' 2>/dev/null; then
    fail_line "local bridge.status response was not available: $body"
    note "fix: $repo_root/native/wezdeck-host/build.sh"
    return 0
  fi

  note "local socket ok"
}

# When the local entry (wezdeck-host local) is up, also require its live
# /api/v1/wsl snapshot. Skip quietly when it is not running (the Windows
# Runtime no longer serves this route: it only answers that entry).
check_live_http() {
  local endpoint="${WEZDECK_LOCAL_URL:-http://127.0.0.1:35793}" payload=""

  if ! curl -fsS -m 2 "${endpoint%/}/api/v1/health" >/dev/null 2>&1; then
    note "live http skipped reason=local_entry_down endpoint=$endpoint"
    return 0
  fi

  if ! payload="$(curl -fsS -m 5 "${endpoint%/}/api/v1/wsl" 2>/dev/null)"; then
    fail_line "live GET ${endpoint%/}/api/v1/wsl failed while the local entry answers health"
    note "fix: systemctl --user restart wezdeck-local.service"
    return 0
  fi

  if ! printf '%s' "$payload" | python3 -c 'import json,sys; d=json.load(sys.stdin); assert d.get("available") is True' 2>/dev/null; then
    fail_line "live /api/v1/wsl available!=true payload=$payload"
    note "fix: $repo_root/native/wezdeck-host/build.sh && systemctl --user restart wezdeck-local.service"
    return 0
  fi

  note "live http ok endpoint=$endpoint"
}

check_binary
check_local_socket
check_live_http

if (( fail == 0 )); then
  note "healthy: wezdeck-host binary + local socket (+ live http when the local entry is up)"
  exit 0
fi
if (( advisory )); then
  exit 0
fi
exit 1
