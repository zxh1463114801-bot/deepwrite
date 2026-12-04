$ErrorActionPreference = 'Stop'
$relayConfig = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'runtime/config.private.json') -Raw | ConvertFrom-Json
$relayMain = Join-Path $PSScriptRoot 'main.mjs'
$relayPidFile = Join-Path $PSScriptRoot 'runtime/service.pid'
if (Test-Path -LiteralPath $relayPidFile) {
    $relaySavedPid = [IO.File]::ReadAllText($relayPidFile).Trim()
    if ($relaySavedPid -match '^\d+$') {
        $relayExisting = Get-CimInstance Win32_Process -Filter "ProcessId=$relaySavedPid" -ErrorAction SilentlyContinue
        if ($relayExisting -and $relayExisting.ExecutablePath -eq $relayConfig.nodePath -and $relayExisting.CommandLine.Contains(('"{0}"' -f $relayMain))) { Write-Output 'Auto relay is already running.'; exit 0 }
    }
}
if (Get-NetTCPConnection -LocalPort $relayConfig.port -State Listen -ErrorAction SilentlyContinue) { throw 'Local relay port is occupied; no process was stopped.' }
& (Join-Path $PSScriptRoot 'build-host.ps1')
Start-Process -FilePath (Join-Path $PSScriptRoot 'runtime/supervisor-host.exe') -ArgumentList ('"{0}"' -f (Join-Path $PSScriptRoot 'run.ps1')) -WorkingDirectory $PSScriptRoot -WindowStyle Hidden
Write-Output 'Auto relay launch requested.'
