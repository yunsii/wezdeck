#!/usr/bin/env bash
# Unit tests for scripts/dev/install-launchd.sh plist generation (--print runs
# on any OS). The macOS CI job also runs plutil -lint on the same output.
set -u

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
script="$repo_root/scripts/dev/install-launchd.sh"

pass=0
fail=0
check() {
  local name="$1"; shift
  if "$@"; then
    pass=$((pass + 1)); printf '  PASS  %s\n' "$name"
  else
    fail=$((fail + 1)); printf '  FAIL  %s\n' "$name"
  fi
}

tmp="$(mktemp -d)"
trap 'rm -rf "$tmp"' EXIT
home="$tmp/a&b <c>"
mkdir -p "$home"

for svc in local otel relay habit; do
  HOME="$home" XDG_STATE_HOME="$home/state" bash "$script" --print "$svc" >"$tmp/$svc.plist" 2>"$tmp/$svc.err"
  check "$svc: --print exits 0" test -s "$tmp/$svc.plist"
  check "$svc: plist parses and has the expected shape" python3 - "$tmp/$svc.plist" "$svc" "$home" <<'PY'
import plistlib, sys
path, svc, home = sys.argv[1:]
d = plistlib.load(open(path, "rb"))
assert d["Label"] == "com.wezdeck." + svc, d["Label"]
args = d["ProgramArguments"]
assert args[:2] == ["/bin/bash", "-lc"], args
assert d["EnvironmentVariables"]["PATH"].startswith(home + "/.local/bin:"), d["EnvironmentVariables"]
assert d["StandardOutPath"] == home + "/state/wezterm-runtime/logs/launchd-" + svc + ".log", d["StandardOutPath"]
if svc == "habit":
    hours = [(e["Hour"], e["Minute"]) for e in d["StartCalendarInterval"]]
    assert hours == [(9, 0), (12, 30), (18, 30)], hours
    assert "KeepAlive" not in d
else:
    assert d["KeepAlive"] is True and d["RunAtLoad"] is True
open(sys.argv[1] + ".cmd", "w").write(args[2])
PY
  check "$svc: command string is valid bash" bash -n "$tmp/$svc.plist.cmd"
done

check "relay command sources the token file" grep -q 'wezdeck-remote.env' "$tmp/relay.plist.cmd"
check "local listens on loopback 35793" grep -q '127.0.0.1:35793' "$tmp/local.plist.cmd"
check "unknown service is rejected" bash -c "! bash '$script' --print nope 2>/dev/null"
if [[ "$(uname -s)" != Darwin ]]; then
  check "install refuses off macOS" bash -c "bash '$script' >/dev/null 2>&1; [[ \$? == 2 ]]"
fi

printf '\n%d passed, %d failed\n' "$pass" "$fail"
(( fail == 0 ))
