$ErrorActionPreference = 'Stop'
$relayConfig = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'runtime/config.private.json') -Raw | ConvertFrom-Json
$relayMain = Join-Path $PSScriptRoot 'main.mjs'
$relayPidFile = Join-Path $PSScriptRoot 'runtime\service.pid'
if (-not (Test-Path -LiteralPath $relayPidFile)) { Write-Output 'Auto relay is not running.'; exit 0 }
$relaySavedPid = [IO.File]::ReadAllText($relayPidFile).Trim()
if ($relaySavedPid -notmatch '^\d+$') { throw 'Invalid PID file; nothing was stopped.' }
$relayExisting = Get-CimInstance Win32_Process -Filter "ProcessId=$relaySavedPid" -ErrorAction SilentlyContinue
if (-not $relayExisting) { Write-Output 'Recorded auto relay process has exited.'; exit 0 }
if ($relayExisting.ExecutablePath -ne $relayConfig.nodePath -or -not $relayExisting.CommandLine.Contains(('"{0}"' -f $relayMain))) {
    throw 'PID belongs to another process; nothing was stopped.'
}
Stop-Process -Id ([int]$relaySavedPid)
Write-Output ('Stopped only auto relay PID ' + $relaySavedPid)
