#!/usr/bin/env bash
# Lab WSL distro for rehearsing disk maintenance without touching the main one.
#
#   scripts/dev/wsl-lab.sh create    install + provision (idempotent)
#   scripts/dev/wsl-lab.sh status    state, vhdx size, cap, mock service
#   scripts/dev/wsl-lab.sh destroy   unregister the lab and drop its task
#
# The lab comes from `--target lab` in wezterm-x/local/shared.env
# (WEZTERM_WSL_LAB_DISTRO / _LOCATION); nothing here can act on the main
# distro (wsl-distro-config-lib refuses a lab equal to main).
#
# Provisioning: systemd, a user named like the caller (passwordless sudo),
# tmux, and `wezdeck-lab-mock.service` — a loopback HTTP server on
# WEZTERM_WSL_LAB_MOCK_PORT (default 47990) that stands in for the relay so
# recovery checks have a service that must come back by itself. A keepalive
# task with no trigger mirrors the main one; it starts only when a rehearsal
# starts it.
#
# Docs: docs/host-disk.md#lab-distro
set -euo pipefail

SCRIPT_DIR="$(cd "$(dirname "${BASH_SOURCE[0]}")" && pwd)"
REPO_ROOT="$(cd "$SCRIPT_DIR/../.." && pwd)"
# shellcheck disable=SC1091
source "$REPO_ROOT/scripts/runtime/windows-shell-lib.sh"
# shellcheck disable=SC1091
source "$REPO_ROOT/scripts/runtime/wsl-distro-config-lib.sh"

VHD_SIZE="${WEZTERM_WSL_LAB_VHD_SIZE:-300GB}"
MOCK_PORT="${WEZTERM_WSL_LAB_MOCK_PORT:-47990}"
IMAGE="${WEZTERM_WSL_LAB_IMAGE:-Ubuntu-24.04}"
LAB_USER="$(id -un)"

wsl_distro_config lab
LAB="$WSL_TARGET_DISTRO"
TASK="$WSL_TARGET_KEEPALIVE"
LOCATION="$(wsl_distro_config_key WEZTERM_WSL_LAB_LOCATION)"

# wsl.exe from a Windows-native cwd (a \\wsl.localhost cwd breaks once the
# caller's distro restarts) with UTF-8 output instead of UTF-16.
wslx() { (cd /mnt/c/Windows && WSLENV="${WSLENV:+$WSLENV:}WSL_UTF8" WSL_UTF8=1 wsl.exe "$@"); }
ps_quote() { windows_powershell_quote "$1"; }

registered() { wslx --list --quiet 2>/dev/null | tr -d '\r' | grep -qx "$LAB"; }

launcher() { # the keepalive exe the main task already runs
  windows_run_powershell_command_utf8 "(Get-ScheduledTask -TaskName $(ps_quote "$(wsl_distro_config_key WEZTERM_WSL_KEEPALIVE_TASK || true)" ) -ErrorAction SilentlyContinue).Actions[0].Execute" 2>/dev/null | tr -d '\r' | head -1
}

provision_script() {
  cat <<EOF
set -euo pipefail
export DEBIAN_FRONTEND=noninteractive
id -u $LAB_USER >/dev/null 2>&1 || useradd -m -s /bin/bash $LAB_USER
printf '%s ALL=(ALL) NOPASSWD:ALL\n' $LAB_USER >/etc/sudoers.d/90-wezdeck-lab
chmod 440 /etc/sudoers.d/90-wezdeck-lab
printf '[boot]\nsystemd=true\n[user]\ndefault=%s\n' $LAB_USER >/etc/wsl.conf
command -v tmux >/dev/null || { apt-get update -qq && apt-get install -y -qq tmux >/dev/null; }
cat >/etc/systemd/system/wezdeck-lab-mock.service <<'UNIT'
[Unit]
Description=WezDeck lab mock service (stands in for the relay)
After=network.target
[Service]
ExecStart=/usr/bin/python3 -m http.server $MOCK_PORT --bind 127.0.0.1 --directory /var/empty
Restart=always
[Install]
WantedBy=multi-user.target
UNIT
mkdir -p /var/empty
systemctl enable wezdeck-lab-mock.service >/dev/null 2>&1 || ln -sf /etc/systemd/system/wezdeck-lab-mock.service /etc/systemd/system/multi-user.target.wants/
EOF
}

cmd_create() {
  [[ -n "$LOCATION" ]] || { printf 'set WEZTERM_WSL_LAB_LOCATION first\n' >&2; exit 2; }
  if registered; then
    printf 'lab %s already registered; provisioning only\n' "$LAB"
  else
    printf 'installing %s as %s at %s (cap %s)\n' "$IMAGE" "$LAB" "$LOCATION" "$VHD_SIZE"
    wslx --install "$IMAGE" --name "$LAB" --location "$LOCATION" --vhd-size "$VHD_SIZE" --no-launch
    registered || { printf 'install finished but %s is not registered\n' "$LAB" >&2; exit 1; }
    # .wslconfig `sparseVhd=true` makes new disks sparse; the main disk is not,
    # and sparse disks refuse manual compaction (docs/host-disk.md). Match main.
    # A distro that has run keeps its disk attached to the utility VM after
    # --terminate; --compact ejects it on exit (it fails on a sparse disk, which
    # is fine), so the conversion needs no `wsl --shutdown` of the main distro.
    wslx --terminate "$LAB" >/dev/null 2>&1 || true
    wslx --manage "$LAB" --compact >/dev/null 2>&1 || true
    wslx --manage "$LAB" --set-sparse false
  fi
  provision_script | wslx -d "$LAB" -u root -- bash -s
  wslx --terminate "$LAB" >/dev/null # apply wsl.conf (systemd, default user)

  local exe
  exe="$(launcher)"
  [[ -n "$exe" ]] || { printf 'cannot find the main keepalive launcher\n' >&2; exit 1; }
  windows_run_powershell_command_utf8 "
    \$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
    \$action = New-ScheduledTaskAction -Execute $(ps_quote "$exe") -Argument $(ps_quote "keepalive $LAB") -WorkingDirectory \$env:SystemRoot
    \$principal = New-ScheduledTaskPrincipal -UserId \$user -LogonType Interactive -RunLevel Limited
    \$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $(ps_quote "$TASK") -Action \$action -Principal \$principal -Settings \$settings -Description 'Keep the WezDeck lab distro running during rehearsals (no trigger).' -Force | Out-Null
  " >/dev/null
  cmd_status
}

cmd_status() {
  printf 'lab=%s task=%s vhdx=%s\n' "$LAB" "$TASK" "$WSL_TARGET_VHDX_WIN"
  if ! registered; then printf 'registered=no\n'; return 0; fi
  local vhdx_wsl
  vhdx_wsl="$(wslpath -u "$WSL_TARGET_VHDX_WIN" 2>/dev/null || true)"
  printf 'registered=yes vhdx_bytes=%s\n' "$(stat -c %s "$vhdx_wsl" 2>/dev/null || echo '?')"
  wslx -d "$LAB" -- bash -c "printf 'cap_bytes=%s used_bytes=%s systemd=%s mock=%s\n' \
    \$(df -B1 --output=size / | tail -1) \$(df -B1 --output=used / | tail -1) \
    \$(systemctl is-system-running 2>/dev/null || true) \
    \$(curl -fsS -o /dev/null -w ok http://127.0.0.1:$MOCK_PORT/ 2>/dev/null || python3 -c 'import urllib.request;urllib.request.urlopen(\"http://127.0.0.1:$MOCK_PORT/\");print(\"ok\")' 2>/dev/null || echo down)" | tr -d '\r'
}

cmd_destroy() {
  windows_run_powershell_command_utf8 "Unregister-ScheduledTask -TaskName $(ps_quote "$TASK") -Confirm:\$false -ErrorAction SilentlyContinue" >/dev/null || true
  if registered; then wslx --unregister "$LAB"; fi
  printf 'lab %s removed\n' "$LAB"
}

case "${1:-}" in
  create) cmd_create ;;
  status) cmd_status ;;
  destroy) cmd_destroy ;;
  *) sed -n '2,20p' "$0" | sed 's/^# \{0,1\}//'; exit 2 ;;
esac
