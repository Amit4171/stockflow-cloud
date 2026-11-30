# Installs the StockFlow Tally Bridge as a Windows scheduled task that starts
# with the PC and restarts itself if it stops. Run from an *administrator*
# PowerShell in the bridge folder, after pairing:
#
#   node src\index.js pair --server https://your-stockflow-address --code ABCD-EFGH
#   powershell -ExecutionPolicy Bypass -File installer\install-task.ps1
#
# Uses only what ships with Windows (Task Scheduler, icacls). Not yet tried on
# a real Windows PC - see docs/integrations/tally.md, "What still needs a
# real TallyPrime".

$ErrorActionPreference = 'Stop'
$TaskName = 'StockFlow Tally Bridge'
$BridgeDir = Split-Path -Parent $PSScriptRoot
$Node = (Get-Command node -ErrorAction Stop).Source
$DataDir = Join-Path $env:ProgramData 'StockFlow\TallyBridge'

if (-not (Test-Path (Join-Path $DataDir 'config.json'))) {
  throw "The bridge is not paired yet. Run: node src\index.js pair --server <address> --code <code>"
}

# Only Administrators and SYSTEM may read the settings (they hold the token,
# itself protected with Windows DPAPI).
icacls $DataDir /inheritance:r /grant:r 'Administrators:(OI)(CI)F' 'SYSTEM:(OI)(CI)F' | Out-Null

$Action = New-ScheduledTaskAction -Execute $Node -Argument "`"$BridgeDir\src\index.js`" run" -WorkingDirectory $BridgeDir
$Trigger = New-ScheduledTaskTrigger -AtStartup
$Settings = New-ScheduledTaskSettingsSet -RestartCount 999 -RestartInterval (New-TimeSpan -Minutes 1) -ExecutionTimeLimit ([TimeSpan]::Zero) -StartWhenAvailable
$Principal = New-ScheduledTaskPrincipal -UserId 'SYSTEM' -LogonType ServiceAccount -RunLevel Highest

Register-ScheduledTask -TaskName $TaskName -Action $Action -Trigger $Trigger -Settings $Settings -Principal $Principal -Force | Out-Null
Start-ScheduledTask -TaskName $TaskName
Write-Host "Installed and started '$TaskName'. Log: $DataDir\bridge.log"
