#Requires -Version 5.1
param(
  [Parameter(Mandatory = $true)]
  [string]$Distro,
  [string]$TaskName = 'WezDeck Runtime'
)

$ErrorActionPreference = 'Stop'
$ensure = Join-Path $env:USERPROFILE '.wezterm-x\scripts\ensure-wezdeck-runtime.ps1'
if (-not (Test-Path -LiteralPath $ensure -PathType Leaf)) {
  throw "Runtime ensure script missing: $ensure. Run sync-runtime.sh first."
}

$user = [Security.Principal.WindowsIdentity]::GetCurrent().Name
$powershell = Join-Path $env:SystemRoot 'System32\WindowsPowerShell\v1.0\powershell.exe'
$trigger = New-ScheduledTaskTrigger -AtLogOn -User $user
$principal = New-ScheduledTaskPrincipal -UserId $user -LogonType Interactive -RunLevel Limited

$wslTaskName = 'WezDeck WSL Keepalive'
if (-not (Get-ScheduledTask -TaskName $wslTaskName -ErrorAction SilentlyContinue)) {
  $wslCommand = '$p = Start-Process -FilePath wsl.exe -ArgumentList ''--distribution ' +
    $Distro.Replace("'", "''") +
    ' --exec /bin/sleep infinity'' -WindowStyle Hidden -Wait -PassThru; exit $p.ExitCode'
  $encodedWslCommand = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($wslCommand))
  $wslAction = New-ScheduledTaskAction -Execute $powershell -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand $encodedWslCommand"
  $wslSettings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries
  Register-ScheduledTask -TaskName $wslTaskName -Action $wslAction -Trigger $trigger -Principal $principal -Settings $wslSettings -Description 'Keep the WezDeck WSL distribution running without a WezTerm window.' | Out-Null
}
$watchdog = @'
$ErrorActionPreference = 'Stop'
$state = Join-Path $env:LOCALAPPDATA 'wezterm-runtime\state'
$reclaim = Join-Path $state 'disk-reclaim\status.json'
$suppress = Join-Path $state 'wsl-heal\suppress-until'
$now = [DateTimeOffset]::Now
$reclaimFile = Get-Item -LiteralPath $reclaim -ErrorAction SilentlyContinue
if ($reclaimFile -and ($now.UtcDateTime - $reclaimFile.LastWriteTimeUtc).TotalMinutes -lt 2) {
  $maintenance = Get-Content -LiteralPath $reclaim -Raw -Encoding UTF8 | ConvertFrom-Json
  if ($maintenance.phase -eq 'compacting' -and ($now - [DateTimeOffset]$maintenance.updated_at).TotalMinutes -lt 2) {
    exit 0
  }
}
if (Test-Path -LiteralPath $suppress) {
  $value = (Get-Content -LiteralPath $suppress -Raw).Trim()
  $epoch = 0L
  $until = [DateTimeOffset]::MinValue
  if ([long]::TryParse($value, [ref]$epoch)) {
    if ($epoch -gt $now.ToUnixTimeMilliseconds()) { exit 0 }
  } elseif ([DateTimeOffset]::TryParse($value, [ref]$until) -and $until -gt $now) {
    exit 0
  }
}
if ((Get-ScheduledTask -TaskName 'WezDeck WSL Keepalive').State -eq 'Ready') {
  Start-ScheduledTask -TaskName 'WezDeck WSL Keepalive'
}
try {
  $health = Invoke-RestMethod 'http://127.0.0.1:35791/api/v1/health' -TimeoutSec 4
  if ($health.ready -eq $true) { exit 0 }
} catch {
  # The ensure script records failures and checks the current helper PID.
}
& (Join-Path $env:USERPROFILE '.wezterm-x\scripts\ensure-wezdeck-runtime.ps1')
$health = Invoke-RestMethod 'http://127.0.0.1:35791/api/v1/health' -TimeoutSec 4
if ($health.ready -ne $true) { throw 'WezDeck Runtime health check failed' }
'@
$encodedWatchdog = [Convert]::ToBase64String([Text.Encoding]::Unicode.GetBytes($watchdog))
$action = New-ScheduledTaskAction -Execute $powershell -Argument "-NoProfile -NonInteractive -WindowStyle Hidden -EncodedCommand $encodedWatchdog" -WorkingDirectory $env:SystemRoot
$periodic = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(1)
$periodic.Repetition = New-CimInstance -ClientOnly -Namespace 'Root/Microsoft/Windows/TaskScheduler' -ClassName MSFT_TaskRepetitionPattern -Property @{ Interval = 'PT1M' }
$settings = New-ScheduledTaskSettingsSet -ExecutionTimeLimit (New-TimeSpan -Minutes 1) -MultipleInstances IgnoreNew -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable
Register-ScheduledTask -TaskName $TaskName -Action $action -Trigger @($trigger, $periodic) -Principal $principal -Settings $settings -Description 'Check WezDeck Runtime and WSL Keepalive every minute in the signed-in user session.' -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Write-Output "$TaskName and $wslTaskName ready for $user"
