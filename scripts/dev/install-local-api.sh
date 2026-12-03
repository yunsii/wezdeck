#!/usr/bin/env bash
# Install / manage the POSIX local entry (`wezdeck-host local`): the loopback
# HTTP API a browser on this host reaches directly, so remote reads/writes,
# collab, diagnostics, … no longer pass through the Windows Runtime.
#
# Runs as a user systemd service (`wezdeck-local.service`) on 127.0.0.1:35793
# (overridable via WEZDECK_LOCAL_PORT). WSL mirrored networking exposes it to
# the Windows browser. The Windows Runtime keeps the Windows-only capabilities;
# the web console routes each capability by /api/v1/health.
#
# Usage:
#   ./scripts/dev/install-local-api.sh               # build + install + start
#   ./scripts/dev/install-local-api.sh --check       # unit + health check, no writes
#   ./scripts/dev/install-local-api.sh --status      # print /api/v1/health JSON
#   ./scripts/dev/install-local-api.sh --uninstall
#   ./scripts/dev/install-local-api.sh --refresh VER # restart when health version != VER
#
# The service environment matches the Runtime's bridge (`wsl.exe -- bash -lc
# "WEZDECK_WINDOWS_HOME=… wezdeck-host attach"`): a login shell plus
# WEZDECK_WINDOWS_HOME and WSL_DISTRO_NAME (the Windows Terminal probe needs it).
# --refresh is called by wezdeck-release.sh after a deploy; fail-open, exits 0.
set -euo pipefail
if [[ "$(uname -s)" == Darwin ]]; then
  echo "install-local-api.sh: systemd user units only; on macOS use scripts/dev/install-launchd.sh" >&2
  exit 2
fi

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
BIN="$REPO_ROOT/native/wezdeck-host/bin/wezdeck-host"
UNIT_DIR="${SYSTEMD_USER_UNIT_DIR:-$HOME/.config/systemd/user}"
UNIT="wezdeck-local.service"
PORT="${WEZDECK_LOCAL_PORT:-35793}"
LISTEN="127.0.0.1:${PORT}"

MODE=install
while (( $# )); do
  case "$1" in
    --check)     MODE=check; shift ;;
    --status)    MODE=status; shift ;;
    --uninstall) MODE=uninstall; shift ;;
    --refresh)   MODE=refresh; REFRESH_VERSION="${2:?missing version}"; shift 2 ;;
    --port)      PORT="${2:?missing port}"; LISTEN="127.0.0.1:${PORT}"; shift 2 ;;
    -h|--help)   sed -n '2,/^set -/p' "$0" | sed '$d; s/^# \{0,1\}//'; exit 0 ;;
    *) printf 'unknown option: %s\n' "$1" >&2; exit 2 ;;
  esac
done

detect_env() {
  # shellcheck disable=SC1091
  . "$REPO_ROOT/scripts/runtime/windows-runtime-paths-lib.sh"
  windows_runtime_detect_paths >/dev/null
  WINDOWS_HOME="${WINDOWS_USERPROFILE_WSL:?cannot resolve the Windows user profile}"
  WINDOWS_LOGS="${WINDOWS_LOCALAPPDATA_WSL:?cannot resolve LOCALAPPDATA}/wezterm-runtime/logs"
  # \\wsl.localhost\<distro>\ — systemd user services do not inherit it
  DISTRO="${WSL_DISTRO_NAME:-$(wslpath -w / | awk -F'\\' '{print $4}')}"
  [[ -n "$DISTRO" ]] || { echo "cannot resolve the WSL distro name" >&2; exit 1; }
}

unit_text() {
  cat <<EOF
[Unit]
Description=WezDeck: POSIX local entry for the web console (wezdeck-host local)
Documentation=file://$REPO_ROOT/docs/architecture.md

[Service]
Type=simple
Environment=WEZDECK_WINDOWS_HOME=$WINDOWS_HOME
Environment=WEZDECK_WINDOWS_RUNTIME_LOGS=$WINDOWS_LOGS
Environment=WSL_DISTRO_NAME=$DISTRO
# login shell: same PATH / env files as the Runtime's wsl.exe bridge
ExecStart=/bin/bash -lc 'exec "$BIN" local --listen $LISTEN'
Restart=always
RestartSec=3

[Install]
WantedBy=default.target
EOF
}

check_health() {
  curl -fsS --max-time 2 "http://${LISTEN}/api/v1/health" 2>/dev/null
}

health_version() {
  check_health | sed -n 's/.*"version":"\([^"]*\)".*/\1/p'
}

refresh_service() {
  local want="$1" running seen i
  systemctl --user is-active -q "$UNIT" || { echo "local: $UNIT not active; skip"; return 0; }
  if ! systemctl --user cat "$UNIT" 2>/dev/null | grep -qF "exec \"$BIN\" local"; then
    echo "local: WARN $UNIT does not run $BIN; run scripts/dev/install-local-api.sh"
    return 0
  fi
  running="$(health_version)"
  if [[ "$running" == "$want" ]]; then
    echo "local: entry already runs $want"
    return 0
  fi
  systemctl --user try-restart "$UNIT" || { echo "local: WARN restart failed"; return 0; }
  for ((i = 0; i < 40; i++)); do
    seen="$(health_version)"
    [[ "$seen" == "$want" ]] && { echo "local: restarted entry at $want (was ${running:-?})"; return 0; }
    sleep 0.25
  done
  echo "local: WARN entry did not report $want after restart (observed ${seen:-none})"
}

case "$MODE" in
  install)
    detect_env
    "$REPO_ROOT/native/wezdeck-host/build.sh"
    mkdir -p "$UNIT_DIR"
    unit_text > "$UNIT_DIR/$UNIT"
    systemctl --user daemon-reload
    systemctl --user enable "$UNIT" >/dev/null
    systemctl --user restart "$UNIT"
    for ((i = 0; i < 40; i++)); do
      health="$(check_health)" && break
      sleep 0.25
    done
    if [[ -n "${health:-}" ]]; then
      printf 'installed %s on http://%s (distro=%s)\nhealth=%s\n' "$UNIT" "$LISTEN" "$DISTRO" "$(printf '%s' "$health" | tr -d '\n')"
    else
      printf 'installed %s, but http://%s/api/v1/health did not respond; inspect: journalctl --user -u %s -n 30\n' \
        "$UNIT" "$LISTEN" "$UNIT" >&2
      exit 1
    fi
    ;;
  check)
    unit_state="$(systemctl --user is-active "$UNIT" 2>/dev/null || echo inactive)"
    if check_health >/dev/null; then
      printf 'local-api: ok unit=%s listen=http://%s\n' "$unit_state" "$LISTEN"
      exit 0
    fi
    printf 'local-api: down unit=%s listen=http://%s\n' "$unit_state" "$LISTEN" >&2
    exit 1
    ;;
  status)
    check_health || { printf 'local-api: not responding on http://%s\n' "$LISTEN" >&2; exit 1; }
    echo
    ;;
  refresh)
    refresh_service "$REFRESH_VERSION" || true
    exit 0
    ;;
  uninstall)
    systemctl --user disable --now "$UNIT" >/dev/null 2>&1 || true
    rm -f "$UNIT_DIR/$UNIT"
    systemctl --user daemon-reload >/dev/null 2>&1 || true
    printf 'removed %s\n' "$UNIT"
    ;;
esac
