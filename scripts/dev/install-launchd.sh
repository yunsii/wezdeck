#!/usr/bin/env bash
# macOS counterpart of the systemd user units: installs LaunchAgents for the
# long-running wezdeck-host roles and the habit snapshot schedule.
#
#   local   wezdeck-host local on 127.0.0.1:35793 (install-local-api.sh)
#   otel    wezdeck-host otel on 127.0.0.1:43180 (install-otel-collector.sh)
#   relay   wezdeck-host relay (install-remote-relay.sh); needs the tokens in
#           ~/.config/shell-env.d/wezdeck-remote.env, single slot only — no
#           zero-downtime A/B handoff on macOS yet
#   habit   scripts/dev/habit-snapshot.py at 09:00 / 12:30 / 18:30 local time
#
# Usage:
#   ./scripts/dev/install-launchd.sh [SERVICE...]   # build + install + start (default: local otel habit, plus relay when its tokens exist)
#   ./scripts/dev/install-launchd.sh --check        # loaded state + health probes
#   ./scripts/dev/install-launchd.sh --uninstall [SERVICE...]
#   ./scripts/dev/install-launchd.sh --print SERVICE  # print the plist (any OS; CI lints it)
#
# Logs: ~/.local/state/wezterm-runtime/logs/launchd-<service>.log
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
# shellcheck source=../runtime/wsl-runtime-paths-lib.sh
. "$REPO_ROOT/scripts/runtime/wsl-runtime-paths-lib.sh"
BIN="$REPO_ROOT/native/wezdeck-host/bin/wezdeck-host"
AGENT_DIR="${WEZDECK_LAUNCHD_DIR:-$HOME/Library/LaunchAgents}"
RELAY_ENV="$HOME/.config/shell-env.d/wezdeck-remote.env"
LOCAL_LISTEN="127.0.0.1:${WEZDECK_LOCAL_PORT:-35793}"
OTEL_LISTEN="127.0.0.1:${WEZDECK_OTEL_PORT:-43180}"
ALL_SERVICES=(local otel relay habit)

label() { printf 'com.wezdeck.%s\n' "$1"; }
plist_path() { printf '%s/%s.plist\n' "$AGENT_DIR" "$(label "$1")"; }

xml() {
  # sed, not ${s//&/…}: "&" in a bash replacement means different things
  # across bash 3.2 (macOS /bin/bash) and 5.2+
  printf '%s' "$1" | sed -e 's/&/\&amp;/g' -e 's/</\&lt;/g' -e 's/>/\&gt;/g'
}

# launchd starts jobs with a bare environment: the plist pins a PATH that
# includes Homebrew, and the login shell adds the user's profile on top.
service_command() {
  case "$1" in
    local) printf 'exec %q local --listen %q' "$BIN" "$LOCAL_LISTEN" ;;
    otel)
      printf 'exec %q otel --listen %q --log %q --status %q' "$BIN" "$OTEL_LISTEN" \
        "$WSL_AGENT_TOKEN_RATE_LOG_FILE" "$WSL_AGENT_TOKEN_RATE_STATUS_FILE" ;;
    relay)
      printf 'set -a; . %q; set +a; export WEZDECK_REPO=%q WEZDECK_RELAY_STANDBY=1; exec %q relay' \
        "$RELAY_ENV" "$REPO_ROOT" "$BIN" ;;
    habit)
      printf 'cd %q && WEZDECK_REPO=%q exec python3 %q' "$REPO_ROOT" "$REPO_ROOT" \
        "$REPO_ROOT/scripts/dev/habit-snapshot.py" ;;
    *) printf 'unknown service: %s\n' "$1" >&2; return 2 ;;
  esac
}

plist_text() {
  local svc="$1" cmd log schedule
  cmd="$(service_command "$svc")"
  log="$WSL_RUNTIME_LOGS_DIR/launchd-$svc.log"
  if [[ "$svc" == habit ]]; then
    schedule='  <key>StartCalendarInterval</key>
  <array>
    <dict><key>Hour</key><integer>9</integer><key>Minute</key><integer>0</integer></dict>
    <dict><key>Hour</key><integer>12</integer><key>Minute</key><integer>30</integer></dict>
    <dict><key>Hour</key><integer>18</integer><key>Minute</key><integer>30</integer></dict>
  </array>'
  else
    schedule='  <key>RunAtLoad</key>
  <true/>
  <key>KeepAlive</key>
  <true/>
  <key>ThrottleInterval</key>
  <integer>5</integer>'
  fi
  cat <<EOF
<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
  <key>Label</key>
  <string>$(label "$svc")</string>
  <key>ProgramArguments</key>
  <array>
    <string>/bin/bash</string>
    <string>-lc</string>
    <string>$(xml "$cmd")</string>
  </array>
  <key>EnvironmentVariables</key>
  <dict>
    <key>PATH</key>
    <string>$(xml "$HOME/.local/bin:/opt/homebrew/bin:/usr/local/bin:/usr/bin:/bin:/usr/sbin:/sbin")</string>
  </dict>
  <key>StandardOutPath</key>
  <string>$(xml "$log")</string>
  <key>StandardErrorPath</key>
  <string>$(xml "$log")</string>
$schedule
</dict>
</plist>
EOF
}

require_darwin() {
  [[ "$(uname -s)" == Darwin ]] && return 0
  echo "install-launchd.sh manages macOS LaunchAgents; on Linux / WSL use the systemd installers (install-local-api.sh, install-otel-collector.sh, install-remote-relay.sh, install-habit-snapshot.sh)" >&2
  exit 2
}

domain() { printf 'gui/%s\n' "$(id -u)"; }

health() {
  case "$1" in
    local) curl -fsS --max-time 2 "http://$LOCAL_LISTEN/api/v1/health" >/dev/null 2>&1 ;;
    otel) curl -sS --max-time 2 -o /dev/null "http://$OTEL_LISTEN/" 2>/dev/null ;;
    *) return 0 ;;
  esac
}

default_services() {
  local out=(local otel habit)
  [[ -f "$RELAY_ENV" ]] && out+=(relay)
  printf '%s\n' "${out[@]}"
}

install_services() {
  local svc path i
  "$REPO_ROOT/native/wezdeck-host/build.sh"
  mkdir -p "$AGENT_DIR" "$WSL_RUNTIME_LOGS_DIR"
  for svc in "$@"; do
    if [[ "$svc" == relay && ! -f "$RELAY_ENV" ]]; then
      echo "relay: skipped — $RELAY_ENV missing (create the tokens per docs/remote-access.md)" >&2
      continue
    fi
    path="$(plist_path "$svc")"
    plist_text "$svc" >"$path"
    plutil -lint -s "$path"
    launchctl bootout "$(domain)/$(label "$svc")" >/dev/null 2>&1 || true
    launchctl bootstrap "$(domain)" "$path"
    for ((i = 0; i < 40; i++)); do
      health "$svc" && break
      sleep 0.25
    done
    if health "$svc"; then
      printf 'installed %s (%s)\n' "$(label "$svc")" "$path"
    else
      printf 'installed %s but it is not answering yet; see %s\n' "$(label "$svc")" \
        "$WSL_RUNTIME_LOGS_DIR/launchd-$svc.log" >&2
    fi
  done
}

check_services() {
  local svc state rc=0
  for svc in "${ALL_SERVICES[@]}"; do
    [[ -f "$(plist_path "$svc")" ]] || { printf '%-6s not installed\n' "$svc"; continue; }
    if launchctl print "$(domain)/$(label "$svc")" >/dev/null 2>&1; then
      state=loaded
    else
      state=unloaded; rc=1
    fi
    if health "$svc"; then
      printf '%-6s %s ok\n' "$svc" "$state"
    else
      printf '%-6s %s not answering\n' "$svc" "$state"; rc=1
    fi
  done
  return "$rc"
}

uninstall_services() {
  local svc
  for svc in "$@"; do
    launchctl bootout "$(domain)/$(label "$svc")" >/dev/null 2>&1 || true
    rm -f "$(plist_path "$svc")"
    printf 'removed %s\n' "$(label "$svc")"
  done
}

case "${1:-}" in
  --print)
    [[ -n "${2:-}" ]] || { echo "--print needs a service: ${ALL_SERVICES[*]}" >&2; exit 2; }
    plist_text "$2"
    ;;
  --check) require_darwin; check_services ;;
  --uninstall)
    require_darwin; shift
    (( $# )) || set -- "${ALL_SERVICES[@]}"
    uninstall_services "$@"
    ;;
  -h|--help) sed -n '2,/^set -/p' "$0" | sed '$d; s/^# \{0,1\}//' ;;
  -*) printf 'unknown option: %s\n' "$1" >&2; exit 2 ;;
  *)
    require_darwin
    if (( $# )); then
      install_services "$@"
    else
      # word-split on purpose: service names have no spaces (bash 3.2 has no mapfile)
      # shellcheck disable=SC2046
      install_services $(default_services)
    fi
    ;;
esac
