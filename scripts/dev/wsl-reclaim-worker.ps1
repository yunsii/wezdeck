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
  [string]$TaskId = '',
  [string]$TargetDevice = '',
  [switch]$TrimGuest,
  [switch]$Simulate,
  [switch]$RestartOnly,
  [switch]$PreflightOnly,
  # One-downtime cap shrink (docs/host-disk.md#shrink-the-virtual-cap):
  # compact -> verified backup -> wsl --manage --resize -> compact again.
  [string]$ResizeTo = '',
  [string]$BackupDir = '',
  # Shrink without the full vhdx copy (a critical-file backup is the safety
  # net instead). A disk that fails its check is then left stopped.
  [switch]$NoBackup,
  # main: relay + Web session list; lab: the lab's mock service only.
  [ValidateSet('main', 'lab')][string]$VerifyProfile = 'main',
  # Lab rehearsal only: restore the backup even when the resized disk is fine.
  [switch]$ForceRestore,
  # Lab rehearsal only: treat the resized disk as failed under NoBackup.
  [switch]$RehearseDiskFailure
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
  if ($ResizeTo) { Assert-ResizePlan }
}
$GiB = [int64]1073741824
$resizeBytes = [int64]0
$script:measureFloor = $false
function Assert-ResizePlan {
  # WSL reads GB as GiB: the lab's `--resize 56GB` produced a 56 GiB disk.
  if ($ResizeTo -notmatch '^([1-9][0-9]{0,4})GB$') { throw "ResizeTo must look like 260GB: $ResizeTo" }
  $script:resizeBytes = [int64]$Matches[1] * $GiB
  $status.resize_target_bytes = $script:resizeBytes
  if ($RestartOnly) { throw 'ResizeTo needs the compaction path, not RestartOnly' }
  if ($ForceRestore -and $VerifyProfile -ne 'lab') { throw 'ForceRestore is a lab rehearsal switch' }
  if ($NoBackup -and ($BackupDir -or $ForceRestore)) { throw 'NoBackup excludes BackupDir and ForceRestore' }
  if ($RehearseDiskFailure -and ($VerifyProfile -ne 'lab' -or -not $NoBackup)) { throw 'RehearseDiskFailure is a lab NoBackup switch' }
  if (-not $NoBackup -and -not $BackupDir) { throw 'ResizeTo needs BackupDir or NoBackup' }
  $vhdxDrive = (Split-Path -Qualifier $Vhdx).TrimEnd(':')
  $length = (Get-Item -LiteralPath $Vhdx).Length
  if (-not $NoBackup) {
    $backupDrive = (Split-Path -Qualifier $BackupDir).TrimEnd(':')
    if ($vhdxDrive -eq $backupDrive) { throw 'BackupDir must be on another volume than the VHDX' }
    $backupFree = (Get-PSDrive -Name $backupDrive).Free
    if ($backupFree -lt $length + 2 * $GiB) { throw "Backup volume ${backupDrive}: has $backupFree bytes free, needs $($length + 2 * $GiB)" }
  }
  # Moving blocks below the cut grows the vhdx before the second compact.
  $need = [math]::Max([int64]0, $script:resizeBytes - $length) + 5 * $GiB
  $vhdxFree = (Get-PSDrive -Name $vhdxDrive).Free
  if ($vhdxFree -lt $need) { throw "VHDX volume ${vhdxDrive}: has $vhdxFree bytes free, needs $need during the resize" }
  if ($script:measureFloor) {
    # resize2fs refuses a size under its own estimate, leaving the disk as is;
    # checking here keeps that refusal from costing a downtime.
    $floor = Invoke-Wsl @('--distribution', $Distro, '--user', 'root', '--exec', '/bin/sh', '-c',
      'n=$(resize2fs -P $(findmnt -no SOURCE /) 2>/dev/null | sed -n s/.*filesystem:.//p); echo $((n * $(stat -f -c %S /)))')
    $floorBytes = [int64]0
    if ($floor.Exit -ne 0 -or -not [int64]::TryParse($floor.Output, [ref]$floorBytes) -or $floorBytes -le 0) {
      throw "resize2fs -P failed: $($floor.Output)"
    }
    $status.resize_floor_bytes = $floorBytes
    if ($script:resizeBytes -lt [int64]($floorBytes * 1.05)) {
      throw "ResizeTo $ResizeTo is under the resize2fs floor plus 5% ($floorBytes bytes)"
    }
  }
}
# The watchdog and the runtime's WslHealWatcher both honour this unix-ms
# deadline (docs/development-environment-troubleshooting.md); the watchdog's
# own maintenance check only knows the `compacting` phase, so the backup and
# resize phases hold it here, refreshed from Publish.
$suppressPath = Join-Path $env:LOCALAPPDATA 'wezterm-runtime\state\wsl-heal\suppress-until'
$script:suppressOn = $false
$script:suppressValue = ''
$script:suppressAt = [datetime]::MinValue
function Update-HealSuppress {
  if (-not $script:suppressOn -or ((Get-Date) - $script:suppressAt).TotalSeconds -lt 60) { return }
  $script:suppressAt = Get-Date
  $value = [DateTimeOffset]::Now.AddMinutes(10).ToUnixTimeMilliseconds()
  try {
    $existing = [int64]0
    if ((Test-Path -LiteralPath $suppressPath) -and
      [int64]::TryParse((Get-Content -LiteralPath $suppressPath -Raw).Trim(), [ref]$existing) -and
      $existing -gt $value -and "$existing" -ne $script:suppressValue) { return }
    New-Item -ItemType Directory -Force -Path (Split-Path -Parent $suppressPath) | Out-Null
    [System.IO.File]::WriteAllText($suppressPath, "$value")
    $script:suppressValue = "$value"
  } catch {
    $status.suppress_error = $_.Exception.Message
  }
}
function Clear-HealSuppress {
  $script:suppressOn = $false
  try {
    if ($script:suppressValue -and (Test-Path -LiteralPath $suppressPath) -and
      (Get-Content -LiteralPath $suppressPath -Raw).Trim() -eq $script:suppressValue) {
      Remove-Item -LiteralPath $suppressPath -Force
    }
  } catch {
    $status.suppress_error = $_.Exception.Message
  }
}
function Publish {
  $status.updated_at = (Get-Date).ToString('o')
  if ($status.last_phase -ne $status.phase) {
    $status.history += @{ phase = $status.phase; at = $status.updated_at }
    $status.last_phase = $status.phase
  }
  $status.duration_seconds = [math]::Round(((Get-Date) - [datetime]$status.started_at).TotalSeconds, 1)
  Update-HealSuppress
  $temp = "$StatusPath.tmp.$PID"
  [System.IO.File]::WriteAllText($temp, ($status | ConvertTo-Json -Depth 4), [System.Text.UTF8Encoding]::new($false))
  # Readers (the relay over /mnt/c, the watchdog) hold the file open while WSL
  # runs. Move-Item -Force deletes then moves, and a delete pending behind a
  # reader turns the move into "file already exists" (lab, 2026-12-02), which
  # killed a backup halfway. Replace in place and retry; a missed progress
  # write is not worth failing the job.
  for ($attempt = 1; $attempt -le 10; $attempt++) {
    try {
      if (Test-Path -LiteralPath $StatusPath) {
        [System.IO.File]::Replace($temp, $StatusPath, [NullString]::Value)
      } else {
        [System.IO.File]::Move($temp, $StatusPath)
      }
      return
    } catch {
      Start-Sleep -Milliseconds 100
    }
  }
  $script:publishErrors++
  Remove-Item -LiteralPath $temp -Force -ErrorAction SilentlyContinue
}
$script:publishErrors = 0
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
# Read-DiskProbe: the mount= / size= lines of the post-resize probe. wsl.exe
# mixes its own warnings into the output (2026-12-02: "Failed to start the
# systemd user session for 'root'" came first and a line-position parse
# failed a healthy disk), so only the marked lines count.
function Read-DiskProbe([string]$Text) {
  $mount = ''
  $size = [int64]0
  foreach ($line in ($Text -split "`r?`n")) {
    if ($line.Trim() -match '^mount=(\S+)$') { $mount = $Matches[1] }
    elseif ($line.Trim() -match '^size=([0-9]+)$') { $size = [int64]$Matches[1] }
  }
  return [pscustomobject]@{ Mount = $mount; Size = $size }
}
# Streams Source through SHA256 (and into Destination when given), publishing
# progress. The source is opened share-read only, so a WSL relaunch cannot
# attach the disk mid-copy; the attach fails instead of changing the bytes.
function Copy-FileWithHash([string]$Source, [string]$Destination, [string]$ProgressKey, [System.IO.FileMode]$Mode = 'CreateNew') {
  $sha = [System.Security.Cryptography.SHA256]::Create()
  $in = [System.IO.File]::Open($Source, 'Open', 'Read', 'Read')
  $out = $null
  try {
    if ($Destination) { $out = [System.IO.File]::Open($Destination, $Mode, 'Write', 'None') }
    $buffer = New-Object byte[] (8MB)
    $done = [int64]0
    $last = Get-Date
    while (($n = $in.Read($buffer, 0, $buffer.Length)) -gt 0) {
      [void]$sha.TransformBlock($buffer, 0, $n, $null, 0)
      if ($out) { $out.Write($buffer, 0, $n) }
      $done += $n
      if (((Get-Date) - $last).TotalSeconds -ge 2) { $status[$ProgressKey] = $done; Publish; $last = Get-Date }
    }
    [void]$sha.TransformFinalBlock($buffer, 0, 0)
    $status[$ProgressKey] = $done
    return ([BitConverter]::ToString($sha.Hash) -replace '-', '')
  } finally {
    $in.Dispose()
    if ($out) { $out.Dispose() }
    $sha.Dispose()
  }
}
# wsl.exe --manage runs for minutes; poll it so status stays fresh.
function Invoke-WslLong([string]$Arguments, [string]$ElapsedKey) {
  $startInfo = [System.Diagnostics.ProcessStartInfo]::new()
  $startInfo.FileName = Join-Path $env:SystemRoot 'System32\wsl.exe'
  $startInfo.Arguments = $Arguments
  $startInfo.WorkingDirectory = $env:SystemRoot
  $startInfo.UseShellExecute = $false
  $startInfo.CreateNoWindow = $true
  $startInfo.RedirectStandardOutput = $true
  $startInfo.RedirectStandardError = $true
  $startInfo.EnvironmentVariables['WSL_UTF8'] = '1'
  $startInfo.StandardOutputEncoding = [System.Text.Encoding]::UTF8
  $startInfo.StandardErrorEncoding = [System.Text.Encoding]::UTF8
  $process = [System.Diagnostics.Process]::new()
  $process.StartInfo = $startInfo
  if (-not $process.Start()) { throw "wsl.exe $Arguments did not start" }
  $stdout = $process.StandardOutput.ReadToEndAsync()
  $stderr = $process.StandardError.ReadToEndAsync()
  $started = Get-Date
  while (-not $process.WaitForExit(2000)) {
    $status[$ElapsedKey] = [math]::Round(((Get-Date) - $started).TotalSeconds, 1)
    Publish
  }
  $process.WaitForExit()
  $status[$ElapsedKey] = [math]::Round(((Get-Date) - $started).TotalSeconds, 1)
  return [pscustomobject]@{ Output = ($stdout.Result + $stderr.Result).Trim(); Exit = $process.ExitCode }
}
function Restore-Backup {
  $status.phase = 'restoring'; Publish
  Stop-ScheduledTask -TaskName $KeepaliveTask -ErrorAction SilentlyContinue
  [void](Invoke-Wsl @('--terminate', $Distro))
  # --compact ejects the disk from the utility VM even when it fails, which
  # is what lets the file be overwritten without `wsl --shutdown`.
  $eject = Invoke-WslLong "--manage $Distro --compact" 'restore_eject_seconds'
  $status.restore_eject_exit = $eject.Exit
  $restored = Copy-FileWithHash $status.backup_path $Vhdx 'restore_copied_bytes' 'Create'
  if ($restored -ne $status.backup_sha256) { throw "restore read back $restored, backup is $($status.backup_sha256)" }
  $status.restored = $true
  Start-ScheduledTask -TaskName $KeepaliveTask
}
function Read-WebSessionList {
  # the local entry (wezdeck-host local in WSL), reached over mirrored loopback
  $base = 'http://127.0.0.1:35793/api/v1'
  $health = Invoke-RestMethod "$base/health" -TimeoutSec 4
  if ($health.ready -ne $true) { throw 'local entry (wezdeck-host local) not ready' }
  $list = Invoke-RestMethod "$base/remote/sessions" -TimeoutSec 8
  if ($list.ok -ne $true -or $null -eq $list.sessions) { throw 'Web session list unavailable' }
  return @($list.sessions | Where-Object { $_.id })
}
function Test-Recovery {
  if ($VerifyProfile -eq 'lab') {
    $verify = Invoke-Wsl @('--distribution', $Distro, '--user', 'root', '--exec', '/bin/systemctl', 'is-active', 'wezdeck-lab-mock.service')
    $status.verify_output = "lab_mock=$($verify.Output)"
    $status.verify_exit = $verify.Exit
    return ($verify.Exit -eq 0)
  }
  $verify = Invoke-Wsl @('--distribution', $Distro, '--user', $WslUser, '--exec', '/bin/bash', $VerifyScript, $WebOrigin)
  $status.verify_output = $verify.Output
  $status.verify_exit = $verify.Exit
  if ($verify.Exit -ne 0) { return $false }
  try {
    $sessions = @(Read-WebSessionList)
    $status.web_sessions_ordinary = @($sessions | Where-Object { -not $_.pinned_at }).Count
    $present = @{}
    foreach ($session in $sessions) { $present[[string]$session.id] = $session }
    # A live session the tmux snapshot already lacked cannot come back by
    # itself; preflight records it (web_sessions_missing_in_snapshot) and
    # restart-only refuses to start. Waiting for it here only turns a
    # healthy recovery into a 4-minute timeout, so report it instead.
    $unrestorable = @($status.web_sessions_missing_in_snapshot | Where-Object { $_ })
    $status.web_sessions_missing = @($status.web_sessions_before | Where-Object { $_ -notin $unrestorable } | Where-Object {
      $current = $present[[string]$_]
      !$current -or ($liveSessionIds.ContainsKey([string]$_) -and !$current.tmux_pane)
    } | Where-Object { $_ })
    if ($status.web_sessions_missing.Count) {
      throw "Web sessions missing or unbound: $($status.web_sessions_missing -join ', ')"
    }
  } catch {
    $status.verify_output += "`nweb_sessions=failed: $($_.Exception.Message)"
    $status.verify_exit = 1
    return $false
  }
  $status.verify_output += "`nweb_sessions=ok ordinary=$($status.web_sessions_ordinary) not_in_snapshot=$($unrestorable.Count)"
  return $true
}
if ($PreflightOnly) {
  $script:measureFloor = $true
  Assert-Preflight
  if ($TrimGuest) {
    $rootCheck = Invoke-Wsl @('--distribution', $Distro, '--user', 'root', '--exec', '/usr/bin/id', '-u')
    if ($rootCheck.Exit -ne 0 -or $rootCheck.Output -ne '0') { throw 'WSL root fstrim capability unavailable' }
  }
  if ($ResizeTo) { Write-Output "resize_target_bytes=$($status.resize_target_bytes) resize_floor_bytes=$($status.resize_floor_bytes)" }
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
  $baseline = @()
  if ($VerifyProfile -eq 'main') { $baseline = @(Read-WebSessionList) }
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
  if ($ResizeTo) { $script:suppressOn = $true }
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
  $resizeFailed = $false
  if ($ResizeTo -and -not $NoBackup) {
    New-Item -ItemType Directory -Force -Path $BackupDir | Out-Null
    $stamp = Get-Date -Format 'yyyyMMddTHHmmss'
    $status.backup_path = Join-Path $BackupDir "ext4-$stamp.vhdx"
    $status.phase = 'backing_up'; Publish
    $status.backup_source_sha256 = Copy-FileWithHash $Vhdx $status.backup_path 'backup_copied_bytes'
    $status.phase = 'verifying_backup'; Publish
    $status.backup_sha256 = Copy-FileWithHash $status.backup_path '' 'backup_verified_bytes'
    if ($status.backup_sha256 -ne $status.backup_source_sha256) { throw 'backup hash mismatch; the disk was not resized' }
    $status.backup_complete = $true
    [System.IO.File]::WriteAllText("$($status.backup_path).sha256", "$($status.backup_sha256)  ext4-$stamp.vhdx`n")
  }
  if ($ResizeTo) {
    $status.phase = 'resizing'; Publish
    $resize = Invoke-WslLong "--manage $Distro --resize $ResizeTo" 'resize_elapsed_seconds'
    $status.resize_exit = $resize.Exit
    $status.resize_output = $resize.Output
    $status.after_vhdx_bytes = (Get-Item -LiteralPath $Vhdx).Length
    if ($resize.Exit -ne 0) {
      # A refused resize leaves the disk as it was (lab, 2026-12-02); the
      # disk check after the restart decides whether the backup goes back.
      $resizeFailed = $true
    } else {
      $status.phase = 'compacting'; Publish
      $second = Invoke-WslLong "--manage $Distro --compact" 'second_compact_seconds'
      $status.second_compact_exit = $second.Exit
      $status.after_vhdx_bytes = (Get-Item -LiteralPath $Vhdx).Length
    }
  }
  $status.phase = 'restarting'; Publish

  $task = Get-ScheduledTask -TaskName $KeepaliveTask -ErrorAction SilentlyContinue
  if (-not $task) { throw "Keepalive task missing: $KeepaliveTask" }
  if ($task.State -ne 'Running') { Start-ScheduledTask -TaskName $KeepaliveTask }

  if ($ResizeTo) {
    $status.phase = 'checking_disk'; Publish
    $probe = Invoke-Wsl @('--distribution', $Distro, '--user', 'root', '--exec', '/bin/sh', '-c',
      'printf ''mount=%s\nsize=%s\n'' $(findmnt -no OPTIONS / | cut -d, -f1) $(df -B1 --output=size / | tail -1)')
    $status.disk_probe = $probe.Output
    $disk = Read-DiskProbe $probe.Output
    $diskOk = $probe.Exit -eq 0 -and $disk.Mount -eq 'rw' -and $disk.Size -gt 0
    if ($diskOk) { $status.guest_size_bytes = $disk.Size }
    if ($RehearseDiskFailure) { $diskOk = $false }
    if (-not $diskOk -and $NoBackup) {
      # Nothing to restore. Keep WSL down for hands-on repair (e2fsck from
      # `wsl --mount --vhd`) instead of letting keepalive and the watchdog
      # relaunch a damaged disk.
      $status.disk_failed = $true
      Stop-ScheduledTask -TaskName $KeepaliveTask -ErrorAction SilentlyContinue
      [void](Invoke-Wsl @('--terminate', $Distro))
      New-Item -ItemType Directory -Force -Path (Split-Path -Parent $suppressPath) | Out-Null
      [System.IO.File]::WriteAllText($suppressPath, "$([DateTimeOffset]::Now.AddHours(24).ToUnixTimeMilliseconds())")
      $script:suppressOn = $false
      $script:suppressValue = ''
      throw "the resized disk failed its check and there is no backup; WSL left stopped, watchdog suppressed 24h: $($probe.Output)"
    }
    if ($ForceRestore -or -not $diskOk) { Restore-Backup }
  }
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
  if ($ResizeTo) {
    if ($status.restored -and $ForceRestore) { throw "rehearsal: restored $($status.backup_path) as asked (-ForceRestore)" }
    if ($status.restored) { throw "the resized disk failed its check; restored $($status.backup_path)" }
    if ($resizeFailed) { throw "wsl --resize failed ($($status.resize_exit)): $($status.resize_output)" }
    if ($status.guest_size_bytes -gt $resizeBytes) { throw "guest still reports $($status.guest_size_bytes) bytes, above $ResizeTo" }
  }
  Clear-HealSuppress
  $status.publish_errors = $script:publishErrors
  $status.after_free_bytes = (Get-PSDrive -Name $drive).Free
  $status.after_vhdx_bytes = (Get-Item -LiteralPath $Vhdx).Length
  $status.phase = 'complete'; Publish
} catch {
  $originalError = $_.Exception.Message
  if ($stopAttempted -and -not $status.disk_failed) {
    try {
      $task = Get-ScheduledTask -TaskName $KeepaliveTask -ErrorAction SilentlyContinue
      if ($task -and $task.State -ne 'Running') { Start-ScheduledTask -TaskName $KeepaliveTask }
      $restart = Invoke-Wsl @('--distribution', $Distro, '--user', $WslUser, '--exec', '/bin/true')
      $status.restart_attempt_exit = $restart.Exit
    } catch {
      $status.restart_error = $_.Exception.Message
    }
  }
  Clear-HealSuppress
  # A half-written backup is useless and may hold a lot of the other volume.
  if ($status.backup_path -and -not $status.backup_complete) {
    Remove-Item -LiteralPath $status.backup_path -Force -ErrorAction SilentlyContinue
    $status.backup_removed = $true
  }
  $status.publish_errors = $script:publishErrors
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
