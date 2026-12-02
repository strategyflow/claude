# Keeps the agents running on this Windows PC: starts them when you sign in, starts them again if they stop, and
# keeps the PC awake while they run (the agents do that themselves; the screen can still turn off).
#
#   powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1              install and start
#   powershell -ExecutionPolicy Bypass -File scripts\install-windows.ps1 -Uninstall   stop and remove
param([switch]$Uninstall)
$ErrorActionPreference = "Stop"

$TaskName = "Strategyflow agents"
$Dir = Split-Path -Parent $PSScriptRoot

if ($Uninstall) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
  Get-CimInstance Win32_Process -Filter "Name = 'bun.exe'" | Where-Object { $_.CommandLine -like "*src/main.ts*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
  Write-Host "Stopped and removed. Your data in $Dir\.aoa is kept."
  exit 0
}

$Bun = (Get-Command bun -ErrorAction SilentlyContinue).Source
if (-not $Bun -and (Test-Path "$env:USERPROFILE\.bun\bin\bun.exe")) { $Bun = "$env:USERPROFILE\.bun\bin\bun.exe" }
if (-not $Bun) { Write-Host 'Bun is not installed. Run: powershell -c "irm bun.sh/install.ps1 | iex"'; exit 1 }
if (-not (Test-Path "$Dir\.env")) { Write-Host "No .env yet. Run: copy .env.example .env, then fill it in."; exit 1 }
if (-not (Test-Path "$Dir\node_modules")) { Push-Location $Dir; & $Bun install; Pop-Location }

New-Item -ItemType Directory -Force -Path "$Dir\.aoa\logs" | Out-Null
$Log = "$Dir\.aoa\logs\agents.log"

# A hidden PowerShell runs Bun, appends everything it prints to the log, and starts it again 30 seconds after it stops.
$BunQ = $Bun -replace "'", "''"
$LogQ = $Log -replace "'", "''"
$Command = "while (`$true) { & '$BunQ' src/main.ts *>> '$LogQ'; Start-Sleep -Seconds 30 }"
$Action = New-ScheduledTaskAction -Execute "powershell.exe" -Argument "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -Command `"$Command`"" -WorkingDirectory $Dir
$Trigger = New-ScheduledTaskTrigger -AtLogOn -User "$env:USERDOMAIN\$env:USERNAME"
$Settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -StartWhenAvailable `
  -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
$Principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited

# Replace any copy that is already running.
Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false -ErrorAction SilentlyContinue
Get-CimInstance Win32_Process -Filter "Name = 'bun.exe'" | Where-Object { $_.CommandLine -like "*src/main.ts*" } | ForEach-Object { Stop-Process -Id $_.ProcessId -Force }
Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Settings $Settings -Principal $Principal `
  -Description "Always-on agents (inbox triage, coding, meeting prep, brief, follow-ups, weekly review)." | Out-Null
Start-ScheduledTask -TaskName $TaskName
Start-Sleep -Seconds 5

$Port = if ($env:DASHBOARD_PORT) { $env:DASHBOARD_PORT } else { "4777" }
Write-Host "Agents are running and will start again every time you sign in."
Write-Host "Dashboard: http://127.0.0.1:$Port"
Write-Host "Log: $Log"
if (Test-Path $Log) { Get-Content $Log -Tail 12 }
