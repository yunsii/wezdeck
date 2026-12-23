#Requires -Version 5.1
param(
  [Parameter(Mandatory = $true)]
  [string]$Distro,
  [string]$TaskName = 'WezDeck Runtime',
  [switch]$Boot,
  [string]$LogPath
)

$ErrorActionPreference = 'Stop'
$ensure = Join-Path $env:USERPROFILE '.wezterm-x\scripts\ensure-wezdeck-runtime.ps1'
if (-not (Test-Path -LiteralPath $ensure -PathType Leaf)) {
  throw "Runtime ensure script missing: $ensure. Run sync-runtime.sh first."
}

$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited
$root = Join-Path $env:LOCALAPPDATA 'wezterm-runtime\watchdog'
New-Item -ItemType Directory -Path $root -Force | Out-Null
$source = Join-Path $PSScriptRoot 'WezDeckBackgroundProcess.cs'
$version = (Get-FileHash -LiteralPath $source -Algorithm SHA256).Hash.Substring(0,16)
$launcher = Join-Path $root "wezdeck-background-$version.exe"
if (-not (Test-Path -LiteralPath $launcher)) {
  $temp = Join-Path $root "build-$PID.exe"
  try {
    Add-Type -Path $source -OutputAssembly $temp -OutputType WindowsApplication
    Move-Item -LiteralPath $temp -Destination $launcher
  } finally {
    Remove-Item -LiteralPath $temp -ErrorAction SilentlyContinue
  }
}

if ($Distro -notmatch '\A[A-Za-z0-9_.-]+\z') { throw 'Invalid WSL distribution name' }
$bootTaskName = 'WezDeck WSL Boot'
if ($Boot) {
  # The UAC child has no console the WSL caller can read, so results go to a file.
  function Write-BootResult([string]$line) {
    Write-Output $line
    if ($LogPath) { Add-Content -LiteralPath $LogPath -Encoding UTF8 -Value $line }
  }
  if ($LogPath) { Set-Content -LiteralPath $LogPath -Encoding UTF8 -Value '' }
  try {
    $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    if (-not $admin) { throw 'Registering a task that runs before sign-in needs an elevated PowerShell.' }
    # S4U runs before anyone signs in and stores no password, so a password change cannot break it.
    # It gets no desktop; the keepalive needs none, and relay / tmux restore start from WSL systemd.
    # RunLevel Limited does not filter an S4U token, so Windows programs WSL starts over this route
    # are elevated until the watchdog switches the default route at sign-in (wsl-interop-route.sh).
    $bootTrigger = New-ScheduledTaskTrigger -AtStartup
    # A short delay lets the WSL and network services settle; the task does not retry a failed launch.
    $bootTrigger.Delay = 'PT1M'
    $bootPrincipal = New-ScheduledTaskPrincipal -UserId $user -LogonType S4U -RunLevel Limited
    $bootAction = New-ScheduledTaskAction -Execute $launcher -Argument "keepalive $Distro" -WorkingDirectory $env:SystemRoot
    $bootSettings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
    Register-ScheduledTask -TaskName $bootTaskName -Action $bootAction -Trigger $bootTrigger -Principal $bootPrincipal -Settings $bootSettings -Description 'Start the WezDeck WSL distribution at Windows boot, before anyone signs in.' -Force | Out-Null
    Start-ScheduledTask -TaskName $bootTaskName
    Start-Sleep -Seconds 5
    $info = Get-ScheduledTaskInfo -TaskName $bootTaskName
    $state = (Get-ScheduledTask -TaskName $bootTaskName).State
    Write-BootResult "$bootTaskName registered for $user (S4U, at startup +1m); state=$state last_result=$($info.LastTaskResult)"
    if ($state -ne 'Running') { exit 1 }
  } catch {
    Write-BootResult ('error: ' + ($_.Exception.Message -replace '\s+', ' '))
    exit 1
  }
  return
}

$wslTaskName = 'WezDeck WSL Keepalive'
$wslAction = New-ScheduledTaskAction -Execute $launcher -Argument "keepalive $Distro" -WorkingDirectory $env:SystemRoot
$existing = Get-ScheduledTask -TaskName $wslTaskName -ErrorAction SilentlyContinue
if ($existing) {
  Set-ScheduledTask -TaskName $wslTaskName -Action $wslAction | Out-Null
} else {
  $wslSettings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $wslTaskName -Action $wslAction -Trigger $trigger -Principal $principal -Settings $wslSettings -Description 'Keep the WezDeck WSL distribution running without a terminal.' | Out-Null
}
# Copied next to the watchdog, so it keeps working when this checkout moves. Not embedded:
# the launcher passes watch.ps1 as one -EncodedCommand, which must fit a 32767-char command line.
$routeSource = Join-Path (Split-Path -Parent $PSScriptRoot) 'runtime\wsl-interop-route.sh'
Copy-Item -LiteralPath $routeSource -Destination (Join-Path $root 'wsl-interop-route.sh') -Force
$watchdog = '$distro = ' + "'" + $Distro + "'" + [Environment]::NewLine + @'
$ErrorActionPreference = 'Stop'
$state = Join-Path $env:LOCALAPPDATA 'wezterm-runtime\state'
$reclaim = Join-Path $state 'disk-reclaim\status.json'
$suppress = Join-Path $state 'wsl-heal\suppress-until'
function Test-Maintenance {
  $now = [DateTimeOffset]::Now
  $reclaimFile = Get-Item -LiteralPath $reclaim -ErrorAction SilentlyContinue
  if ($reclaimFile -and ($now.UtcDateTime - $reclaimFile.LastWriteTimeUtc).TotalMinutes -lt 2) {
    $maintenance = Get-Content -LiteralPath $reclaim -Raw -Encoding UTF8 | ConvertFrom-Json
    if ($maintenance.phase -eq 'compacting' -and ($now - [DateTimeOffset]$maintenance.updated_at).TotalMinutes -lt 2) {
      return $true
    }
  }
  if (Test-Path -LiteralPath $suppress) {
    $value = (Get-Content -LiteralPath $suppress -Raw).Trim()
    $epoch = 0L
    $until = [DateTimeOffset]::MinValue
    if ([long]::TryParse($value, [ref]$epoch)) {
      if ($epoch -gt $now.ToUnixTimeMilliseconds()) { return $true }
    } elseif ([DateTimeOffset]::TryParse($value, [ref]$until) -and $until -gt $now) {
      return $true
    }
  }
  return $false
}
function Get-RuntimeReady {
  try {
    return (Invoke-RestMethod 'http://127.0.0.1:35791/api/v1/health' -TimeoutSec 4).ready -eq $true
  } catch { return $false }
}
function Write-Check([string]$message) {
  $path = Join-Path $env:LOCALAPPDATA 'wezterm-runtime\watchdog\health.log'
  if ((Test-Path -LiteralPath $path) -and (Get-Item -LiteralPath $path).Length -ge 1MB) {
    Move-Item -LiteralPath $path -Destination "$path.1" -Force
  }
  Add-Content -LiteralPath $path -Encoding UTF8 -Value "$([DateTimeOffset]::Now.ToString('o')) category=wsl_watchdog $message"
}
function Get-RunningDistro {
  $start = New-Object Diagnostics.ProcessStartInfo
  $start.FileName = Join-Path ([Environment]::SystemDirectory) 'wsl.exe'
  $start.Arguments = '--list --running --quiet'
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $process = [Diagnostics.Process]::Start($start)
  try {
    $stdout = $process.StandardOutput.ReadToEndAsync()
    $stderr = $process.StandardError.ReadToEndAsync()
    if (!$process.WaitForExit(5000)) {
      $process.Kill()
      throw 'WSL status query timed out'
    }
    $names = (($stdout.Result -replace '\x00|\uFEFF', '') -split '\r?\n').Trim()
    if ($process.ExitCode -ne 0) { return 'unknown' }
    return $names -contains $distro
  } finally { $process.Dispose() }
}
# The boot task's WSL route carries an administrator token; see wsl-interop-route.sh.
# /run/WSL belongs to root, which wsl.exe grants the distribution's own user.
function Update-InteropRoute {
  $start = New-Object Diagnostics.ProcessStartInfo
  $start.FileName = Join-Path ([Environment]::SystemDirectory) 'wsl.exe'
  $start.Arguments = '--distribution ' + $distro + ' --user root --cd / --exec /bin/sh -s'
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $start.RedirectStandardInput = $true
  $start.RedirectStandardOutput = $true
  $start.RedirectStandardError = $true
  $process = [Diagnostics.Process]::Start($start)
  try {
    $stdout = $process.StandardOutput.ReadToEndAsync()
    $stderr = $process.StandardError.ReadToEndAsync()
    # Raw bytes: the StreamWriter may put a BOM in front of the script.
    $bytes = [IO.File]::ReadAllBytes((Join-Path $env:LOCALAPPDATA 'wezterm-runtime\watchdog\wsl-interop-route.sh'))
    $process.StandardInput.BaseStream.Write($bytes, 0, $bytes.Length)
    $process.StandardInput.BaseStream.Flush()
    $process.StandardInput.Close()
    if (!$process.WaitForExit(20000)) {
      $process.Kill()
      return 'interop=unknown action=timeout'
    }
    $line = ($stdout.Result -replace '\s+', ' ').Trim()
    if ($line -notmatch '^interop=') { return "interop=unknown action=error exit=$($process.ExitCode)" }
    return $line
  } catch {
    return 'interop=unknown action=error detail=' + ($_.Exception.Message -replace '\s+', ' ')
  } finally { $process.Dispose() }
}
function Invoke-EnsureRuntime {
  # The existing ensure script uses exit, so invoke a separate console-free child.
  $ensure = Join-Path $env:USERPROFILE '.wezterm-x\scripts\ensure-wezdeck-runtime.ps1'
  $start = New-Object Diagnostics.ProcessStartInfo
  $start.FileName = Join-Path $PSHOME 'powershell.exe'
  $start.Arguments = '-NoProfile -NonInteractive -ExecutionPolicy Bypass -File "' + $ensure + '"'
  $start.UseShellExecute = $false
  $start.CreateNoWindow = $true
  $process = [Diagnostics.Process]::Start($start)
  try {
    if (!$process.WaitForExit(20000)) {
      $process.Kill()
      throw 'Runtime ensure timed out'
    }
    if ($process.ExitCode -ne 0) { throw "Runtime ensure exited $($process.ExitCode)" }
  } finally { $process.Dispose() }
}

try {
  # One row per sign-in shows whether the boot task had WSL up before anyone signed in.
  $windowsBoot = (Get-CimInstance Win32_OperatingSystem).LastBootUpTime
  $bootTask = Get-ScheduledTask -TaskName 'WezDeck WSL Boot' -ErrorAction SilentlyContinue
  if ($bootTask) {
    $bootInfo = Get-ScheduledTaskInfo -TaskName 'WezDeck WSL Boot'
    Write-Check "outcome=started windows_boot=$($windowsBoot.ToString('o')) boot_task=$($bootTask.State) boot_task_last_run=$($bootInfo.LastRunTime.ToString('o')) boot_task_result=$($bootInfo.LastTaskResult)"
  } else {
    Write-Check "outcome=started windows_boot=$($windowsBoot.ToString('o')) boot_task=missing"
  }
} catch {
  Write-Check ('outcome=error detail=' + ($_.Exception.Message -replace '\s+', ' '))
}
# At sign-in nothing else starts the Runtime, so waiting for two misses would leave
# desktop actions down for the first minute.
try {
  if (!(Test-Maintenance) -and !(Get-RuntimeReady)) {
    $timer = [Diagnostics.Stopwatch]::StartNew()
    Invoke-EnsureRuntime
    Write-Check "outcome=runtime_started_at_signin runtime_ready=$(Get-RuntimeReady) elapsed_ms=$($timer.ElapsedMilliseconds)"
  }
} catch {
  Write-Check ('outcome=error detail=' + ($_.Exception.Message -replace '\s+', ' '))
}
# The sign-in keepalive starts alongside this monitor, so its route may need a few seconds.
try {
  for ($attempt = 1; $attempt -le 6; $attempt++) {
    if ((Test-Maintenance) -or (Get-RunningDistro) -ne $true) { break }
    $interop = Update-InteropRoute
    if ($interop -match '^interop=desktop ' -or $attempt -eq 6) {
      Write-Check "outcome=interop_at_signin attempt=$attempt $interop"
      break
    }
    Start-Sleep -Seconds 5
  }
} catch {
  Write-Check ('outcome=error detail=' + ($_.Exception.Message -replace '\s+', ' '))
}
$runtimeMisses = 0
$wslMisses = 0
$lastRepair = [DateTimeOffset]::MinValue
while (Get-Process -Id ([int]$env:WEZDECK_WATCH_PARENT_PID) -ErrorAction SilentlyContinue) {
  $timer = [Diagnostics.Stopwatch]::StartNew()
  try {
    if (Test-Maintenance) {
      $runtimeMisses = $wslMisses = 0
      Write-Check 'outcome=paused'
    } else {
      $ready = Get-RuntimeReady
      $distroRunning = Get-RunningDistro
      $keepalive = (Get-ScheduledTask -TaskName 'WezDeck WSL Keepalive').State
      if ($ready) { $runtimeMisses = 0 } else { $runtimeMisses++ }
      if ($keepalive -eq 'Ready') { $wslMisses++ } else { $wslMisses = 0 }
      # Only while WSL is up: this call would otherwise start a stopped distribution.
      $interop = 'interop=skipped'
      if ($distroRunning -eq $true -and !(Test-Maintenance)) { $interop = Update-InteropRoute }
      Write-Check "outcome=checked runtime_ready=$ready wsl_running=$distroRunning keepalive=$keepalive $interop elapsed_ms=$($timer.ElapsedMilliseconds)"
      if (([DateTimeOffset]::Now - $lastRepair).TotalMinutes -ge 2 -and ($wslMisses -ge 2 -or $runtimeMisses -ge 2) -and !(Test-Maintenance)) {
        $lastRepair = [DateTimeOffset]::Now
        if ($wslMisses -ge 2 -and (Get-ScheduledTask -TaskName 'WezDeck WSL Keepalive').State -eq 'Ready') {
          Start-ScheduledTask -TaskName 'WezDeck WSL Keepalive'
          Write-Check 'outcome=keepalive_start_requested'
        }
        if ($runtimeMisses -ge 2) {
          Invoke-EnsureRuntime
          Write-Check "outcome=runtime_rechecked runtime_ready=$(Get-RuntimeReady)"
        }
      }
    }
  } catch {
    Write-Check ('outcome=error detail=' + ($_.Exception.Message -replace '\s+', ' '))
  }
  Start-Sleep -Milliseconds ([Math]::Max(1000, 60000 - $timer.ElapsedMilliseconds))
}
'@
# The launcher turns watch.ps1 into UTF-16 base64 on its command line; past the limit it dies before logging anything.
$encodedLength = 4 * [Math]::Ceiling(2 * $watchdog.Length / 3) + 100
if ($encodedLength -gt 32000) { throw "watch.ps1 is too long for the launcher's command line ($encodedLength chars encoded); move code out of it." }
$script = Join-Path $root 'watch.ps1'
[IO.File]::WriteAllText($script, $watchdog)
$action = New-ScheduledTaskAction -Execute $launcher -Argument ('watch "' + $script + '"') -WorkingDirectory $env:SystemRoot
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable -RestartCount 3 -RestartInterval (New-TimeSpan -Minutes 1)
if ((Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue).State -eq 'Running') {
  Stop-ScheduledTask -TaskName $TaskName
}
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger $trigger -Principal $principal -Settings $settings -Description 'Monitor WezDeck Runtime and WSL Keepalive without a terminal.' -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Write-Output "$TaskName and $wslTaskName ready for $user"
if (-not (Get-ScheduledTask -TaskName $bootTaskName -ErrorAction SilentlyContinue)) {
  Write-Output "$bootTaskName missing: WSL waits for sign-in after a reboot. Run install-headless-runtime-startup.sh --boot once (UAC prompt)."
}
