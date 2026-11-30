# Windows-owned worker. All state after CompactVirtualDisk begins stays on NTFS.
param(
  [Parameter(Mandatory)][string]$Distro,
  [Parameter(Mandatory)][string]$Vhdx,
  [Parameter(Mandatory)][string]$KeepaliveTask,
  [Parameter(Mandatory)][string]$WslUser,
  [Parameter(Mandatory)][string]$VerifyScript,
  [Parameter(Mandatory)][string]$WebOrigin,
  [Parameter(Mandatory)][string]$StatusPath,
  [string]$StartSignalPath,
  [int]$ActiveAttention = 0,
  [int]$SnapshotWindows = 0,
  [string]$SnapshotIds = "[]",
  [string]$BlankWindows = "[]",
  [string]$TaskId = '',
  [string]$TargetDevice = '',
  [switch]$TrimGuest,
  [switch]$Simulate,
  [switch]$RestartOnly,
  [switch]$PreflightOnly
)
$ErrorActionPreference = 'Stop'
# Start-Process inherits the WSL caller's \\wsl.localhost cwd. That path
# vanishes during --compact, so every later wsl.exe launch needs a native cwd.
Set-Location -LiteralPath $env:SystemRoot
$status = [ordered]@{
  phase = 'preflight'; started_at = (Get-Date).ToString('o'); distro = $Distro; vhdx = $Vhdx
  active_attention = $ActiveAttention; snapshot_windows = $SnapshotWindows
  task_id = $TaskId; target_device = $TargetDevice
  history = @(); last_phase = ''
  windows_cwd = (Get-Location).Path
}
$stopAttempted = $false
function Assert-Preflight {
  if (-not (Test-Path -LiteralPath $Vhdx -PathType Leaf)) { throw "VHDX not found: $Vhdx" }
  $registered = @(Get-ChildItem 'HKCU:\Software\Microsoft\Windows\CurrentVersion\Lxss' |
    Get-ItemProperty | Where-Object { $_.DistributionName -eq $Distro })
  if ($registered.Count -ne 1) { throw "WSL distro not uniquely registered: $Distro" }
  $base = $registered[0].BasePath
  if ($base.StartsWith('\\?\')) { $base = $base.Substring(4) }
  $expected = Join-Path $base 'ext4.vhdx'
  if (-not [string]::Equals($expected, $Vhdx, [StringComparison]::OrdinalIgnoreCase)) {
    throw "VHDX does not match registered distro path: $expected"
  }
  $task = Get-ScheduledTask -TaskName $KeepaliveTask -ErrorAction SilentlyContinue
  if (-not $task) { throw "Keepalive task missing: $KeepaliveTask" }
}
function Publish {
  $status.updated_at = (Get-Date).ToString('o')
  if ($status.last_phase -ne $status.phase) {
    $status.history += @{ phase = $status.phase; at = $status.updated_at }
    $status.last_phase = $status.phase
  }
  $status.duration_seconds = [math]::Round(((Get-Date) - [datetime]$status.started_at).TotalSeconds, 1)
  $temp = "$StatusPath.tmp.$PID"
  [System.IO.File]::WriteAllText($temp, ($status | ConvertTo-Json -Depth 4), [System.Text.UTF8Encoding]::new($false))
  Move-Item -LiteralPath $temp -Destination $StatusPath -Force
}
function Invoke-Wsl([string[]]$Arguments) {
  # PowerShell 5.1 turns native stderr into terminating ErrorRecords under
  # Stop. Capture both streams and the native exit code before restoring it.
  $previous = $ErrorActionPreference
  $ErrorActionPreference = 'Continue'
  try {
    $output = & wsl.exe @Arguments 2>&1 | Out-String
    $exitCode = $LASTEXITCODE
    return [pscustomobject]@{ Output = $output.Trim(); Exit = $exitCode }
  } finally {
    $ErrorActionPreference = $previous
  }
}
function Read-WebSessionList {
  $base = 'http://127.0.0.1:35791/api/v1'
  $health = Invoke-RestMethod "$base/health" -TimeoutSec 4
  if ($health.ready -ne $true) { throw 'Windows Runtime not ready' }
  $list = Invoke-RestMethod "$base/remote/sessions" -TimeoutSec 8
  if ($list.ok -ne $true -or $null -eq $list.sessions) { throw 'Web session list unavailable' }
  return @($list.sessions | Where-Object { $_.id })
}
function Test-Recovery {
  $verify = Invoke-Wsl @('--distribution', $Distro, '--user', $WslUser, '--exec', '/bin/bash', $VerifyScript, $WebOrigin)
  $status.verify_output = $verify.Output
  $status.verify_exit = $verify.Exit
  if ($verify.Exit -ne 0) { return $false }
  try {
    $sessions = @(Read-WebSessionList)
    $status.web_sessions_ordinary = @($sessions | Where-Object { -not $_.pinned_at }).Count
    $present = @{}
    foreach ($session in $sessions) { $present[[string]$session.id] = $session }
    $status.web_sessions_missing = @($status.web_sessions_before | Where-Object {
      $current = $present[[string]$_]
      !$current -or ($liveSessionIds.ContainsKey([string]$_) -and !$current.tmux_pane)
    } | Where-Object { $_ })
    if ($status.web_pending_windows.Count) {
      $windows = Invoke-RestMethod 'http://127.0.0.1:35791/api/v1/remote/windows' -TimeoutSec 8
      $restoredWindows = @($windows | ForEach-Object { "$($_.tmux_session)|$($_.name)" })
      $status.web_pending_windows_missing = @($status.web_pending_windows | Where-Object { $_ -notin $restoredWindows })
      if ($status.web_pending_windows_missing.Count) { throw 'A blank Web session window was not restored' }
    }
    if ($status.web_sessions_missing.Count) {
      throw "Web sessions missing or unbound: $($status.web_sessions_missing -join ', ')"
    }
  } catch {
    $status.verify_output += "`nweb_sessions=failed: $($_.Exception.Message)"
    $status.verify_exit = 1
    return $false
  }
  $status.verify_output += "`nweb_sessions=ok ordinary=$($status.web_sessions_ordinary)"
  return $true
}
if ($PreflightOnly) {
  Assert-Preflight
  if ($TrimGuest) {
    $rootCheck = Invoke-Wsl @('--distribution', $Distro, '--user', 'root', '--exec', '/usr/bin/id', '-u')
    if ($rootCheck.Exit -ne 0 -or $rootCheck.Output -ne '0') { throw 'WSL root fstrim capability unavailable' }
  }
  Write-Output 'windows_preflight=ok'
  exit 0
}
try {
  Assert-Preflight
  $drive = (Split-Path -Qualifier $Vhdx).TrimEnd(':')
  $status.before_free_bytes = (Get-PSDrive -Name $drive).Free
  $status.before_vhdx_bytes = (Get-Item -LiteralPath $Vhdx).Length
  Publish

  if (-not $StartSignalPath) { throw 'start signal path missing' }
  $signalDeadline = (Get-Date).AddSeconds(30)
  while (-not (Test-Path -LiteralPath $StartSignalPath)) {
    if ((Get-Date) -ge $signalDeadline) { throw 'start signal timed out; WSL was not stopped' }
    Start-Sleep -Milliseconds 250
  }
  Remove-Item -LiteralPath $StartSignalPath -Force
  if ($TrimGuest -and -not $Simulate) {
    $status.phase = 'trimming'; Publish
    $trim = Invoke-Wsl @('--distribution', $Distro, '--user', 'root', '--exec', '/sbin/fstrim', '-av')
    $status.trim_output = $trim.Output
    $status.trim_exit = $trim.Exit
    if ($trim.Exit -ne 0) { throw "WSL fstrim failed: $($trim.Exit)" }
  }
  $baseline = @(Read-WebSessionList)
  $blankSnapshotWindows = ConvertFrom-Json -InputObject $BlankWindows
  $status.web_pending_windows = @($baseline | ForEach-Object {
    $window = "$($_.tmux_session)|$($_.window)"
    if ($_.id -match '^pending-[0-9a-f-]+$' -and !$_.transcript -and $_.tmux_pane -and $window -in $blankSnapshotWindows) {
      $window
    }
  } | Sort-Object -Unique)
  $baseline = @($baseline | Where-Object {
    !($_.id -match '^pending-[0-9a-f-]+$' -and !$_.transcript -and "$($_.tmux_session)|$($_.window)" -in $status.web_pending_windows)
  })
  $status.web_sessions_before = @($baseline | ForEach-Object { $_.id } | Sort-Object -Unique)
  $liveSessionIds = @{}
  foreach ($session in $baseline) {
    if ($session.tmux_pane) { $liveSessionIds[[string]$session.id] = $true }
  }
  $savedIds = ConvertFrom-Json -InputObject $SnapshotIds
  $status.web_sessions_missing_in_snapshot = @($liveSessionIds.Keys | Where-Object { $_ -notin $savedIds } | Sort-Object)
  Publish
  if ($RestartOnly -and !$Simulate -and $status.web_sessions_missing_in_snapshot.Count) {
    throw "Live Web sessions missing from tmux snapshot: $($status.web_sessions_missing_in_snapshot -join ', ')"
  }
  if ($Simulate) {
    $status.phase = 'verifying'; Publish
    if (-not (Test-Recovery)) { throw 'smoke verification failed' }
    $status.after_free_bytes = (Get-PSDrive -Name $drive).Free
    $status.after_vhdx_bytes = (Get-Item -LiteralPath $Vhdx).Length
    $status.reclaimed_bytes = $status.after_free_bytes - $status.before_free_bytes
    $status.vhdx_reduced_bytes = $status.before_vhdx_bytes - $status.after_vhdx_bytes
    $status.phase = 'complete'; Publish
    exit 0
  }
  # Give the caller time to print the handoff result and exit WSL.
  Start-Sleep -Seconds 5
  $status.phase = 'compacting'; Publish
  $stopAttempted = $true
  if ($RestartOnly) {
    $stop = Invoke-Wsl @('--terminate', $Distro)
    if ($stop.Exit -ne 0) { throw "WSL terminate failed: $($stop.Output)" }
  } else {
    $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
    $startInfo.FileName = Join-Path $env:SystemRoot 'System32\wsl.exe'
    $startInfo.Arguments = "--manage $Distro --compact"
    $startInfo.WorkingDirectory = $env:SystemRoot
    $startInfo.UseShellExecute = $false
    $startInfo.CreateNoWindow = $true
    $startInfo.RedirectStandardOutput = $true
    $startInfo.RedirectStandardError = $true
    $compact = [System.Diagnostics.Process]::new()
    $compact.StartInfo = $startInfo
    if (-not $compact.Start()) { throw 'WSL compact process did not start' }
    $stdout = $compact.StandardOutput.ReadToEndAsync()
    $stderr = $compact.StandardError.ReadToEndAsync()
    $compactStarted = Get-Date
    while (-not $compact.WaitForExit(2000)) {
      $status.compact_elapsed_seconds = [math]::Round(((Get-Date) - $compactStarted).TotalSeconds, 1)
      try {
        $status.after_vhdx_bytes = (Get-Item -LiteralPath $Vhdx).Length
        $status.after_free_bytes = (Get-PSDrive -Name $drive).Free
        $status.vhdx_reduced_bytes = $status.before_vhdx_bytes - $status.after_vhdx_bytes
        $status.reclaimed_bytes = $status.after_free_bytes - $status.before_free_bytes
      } catch {
        $status.measure_error = $_.Exception.Message
      }
      Publish
    }
    $compact.WaitForExit()
    $status.compact_output = ($stdout.Result + $stderr.Result).Trim()
    $status.compact_exit = $compact.ExitCode
    $status.compact_elapsed_seconds = [math]::Round(((Get-Date) - $compactStarted).TotalSeconds, 1)
    $status.after_free_bytes = (Get-PSDrive -Name $drive).Free
    $status.after_vhdx_bytes = (Get-Item -LiteralPath $Vhdx).Length
    $status.reclaimed_bytes = $status.after_free_bytes - $status.before_free_bytes
    $status.vhdx_reduced_bytes = $status.before_vhdx_bytes - $status.after_vhdx_bytes
    if ($compact.ExitCode -ne 0) { throw "WSL compact failed: $($compact.ExitCode)" }
  }
  $status.phase = 'restarting'; Publish

  $task = Get-ScheduledTask -TaskName $KeepaliveTask -ErrorAction SilentlyContinue
  if (-not $task) { throw "Keepalive task missing: $KeepaliveTask" }
  if ($task.State -ne 'Running') { Start-ScheduledTask -TaskName $KeepaliveTask }

  $status.phase = 'verifying'; Publish
  $deadline = (Get-Date).AddMinutes(4)
  $reconciled = $false
  do {
    Start-Sleep -Seconds 5
    $healthy = Test-Recovery
    if (!$healthy -and !$reconciled -and $status.web_sessions_missing.Count) {
      $reconciled = $true
      $reconcile = Invoke-Wsl @('--distribution', $Distro, '--user', $WslUser, '--exec', '/bin/bash', $VerifyScript, $WebOrigin, '--reconcile')
      $status.session_reconcile_exit = $reconcile.Exit
      $status.session_reconcile_output = $reconcile.Output
    }
    Publish
  } until ($healthy -or (Get-Date) -ge $deadline)
  if (-not $healthy) { throw 'WSL services or Web session list did not recover within 4 minutes' }
  $status.keepalive_state = (Get-ScheduledTask -TaskName $KeepaliveTask).State.ToString()
  if ($status.keepalive_state -ne 'Running') { throw 'WSL keepalive task did not remain running' }
  $status.after_free_bytes = (Get-PSDrive -Name $drive).Free
  $status.after_vhdx_bytes = (Get-Item -LiteralPath $Vhdx).Length
  $status.phase = 'complete'; Publish
} catch {
  $originalError = $_.Exception.Message
  if ($stopAttempted) {
    try {
      $task = Get-ScheduledTask -TaskName $KeepaliveTask -ErrorAction SilentlyContinue
      if ($task -and $task.State -ne 'Running') { Start-ScheduledTask -TaskName $KeepaliveTask }
      $restart = Invoke-Wsl @('--distribution', $Distro, '--user', $WslUser, '--exec', '/bin/true')
      $status.restart_attempt_exit = $restart.Exit
    } catch {
      $status.restart_error = $_.Exception.Message
    }
  }
  $status.failed_stage = $status.phase
  $status.phase = 'failed'
  $status.error = $originalError
  if ($status.before_free_bytes -ne $null) {
    try {
      $status.after_free_bytes = (Get-PSDrive -Name $drive).Free
      $status.after_vhdx_bytes = (Get-Item -LiteralPath $Vhdx).Length
      $status.reclaimed_bytes = $status.after_free_bytes - $status.before_free_bytes
      $status.vhdx_reduced_bytes = $status.before_vhdx_bytes - $status.after_vhdx_bytes
    } catch {
      $status.measure_error = $_.Exception.Message
    }
  }
  Publish
  exit 1
}
