# Stops and removes the StockFlow Tally Bridge task. Settings and the log in
# %ProgramData%\StockFlow\TallyBridge are kept; delete that folder too to
# remove the pairing from this PC (and revoke the bridge in StockFlow).
$ErrorActionPreference = 'Stop'
$TaskName = 'StockFlow Tally Bridge'
if (Get-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue) {
  Stop-ScheduledTask -TaskName $TaskName -ErrorAction SilentlyContinue
  Unregister-ScheduledTask -TaskName $TaskName -Confirm:$false
  Write-Host "Removed '$TaskName'."
} else {
  Write-Host "'$TaskName' is not installed."
}
