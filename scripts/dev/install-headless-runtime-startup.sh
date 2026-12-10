#!/usr/bin/env bash
set -euo pipefail

repo_root="$(cd "$(dirname "${BASH_SOURCE[0]}")/../.." && pwd)"
source "$repo_root/scripts/runtime/windows-shell-lib.sh"
: "${WSL_DISTRO_NAME:?Run this installer from the target WSL distribution}"

script_win="$(wslpath -w "$repo_root/scripts/dev/install-headless-runtime-startup.ps1")"

if [[ "${1-}" != --boot ]]; then
  windows_run_powershell_script_utf8 "$script_win" -Distro "$WSL_DISTRO_NAME"
  exit 0
fi

# --boot registers the before-sign-in task. Task Scheduler only accepts that
# from an elevated token, so this raises one UAC prompt and reads the result
# back from a file (the elevated child's console is not ours).
q() { windows_powershell_quote "$1"; }
windows_run_powershell_command_utf8 "
\$log = Join-Path \$env:LOCALAPPDATA 'wezterm-runtime\\watchdog\\boot-install.log'
New-Item -ItemType Directory -Path (Split-Path \$log) -Force | Out-Null
Remove-Item -LiteralPath \$log -ErrorAction SilentlyContinue
\$argv = '-NoProfile -ExecutionPolicy Bypass -File \"' + $(q "$script_win") + '\" -Distro ' + $(q "$WSL_DISTRO_NAME") + ' -Boot -LogPath \"' + \$log + '\"'
try {
  \$p = Start-Process -FilePath (Join-Path \$PSHOME 'powershell.exe') -Verb RunAs -WindowStyle Hidden -Wait -PassThru -ArgumentList \$argv
} catch {
  Write-Output ('elevation declined or failed: ' + \$_.Exception.Message); exit 1
}
if (Test-Path -LiteralPath \$log) { Get-Content -LiteralPath \$log -Encoding UTF8 | Where-Object { \$_ } }
exit \$p.ExitCode
"
