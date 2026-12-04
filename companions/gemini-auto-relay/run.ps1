$ErrorActionPreference = 'Stop'
$relayConfig = Get-Content -LiteralPath (Join-Path $PSScriptRoot 'runtime/config.private.json') -Raw | ConvertFrom-Json
$relayInfo = New-Object System.Diagnostics.ProcessStartInfo
$relayInfo.FileName = $relayConfig.nodePath
$relayInfo.Arguments = '"{0}"' -f (Join-Path $PSScriptRoot 'main.mjs')
$relayInfo.WorkingDirectory = $PSScriptRoot
$relayInfo.UseShellExecute = $false
$relayInfo.CreateNoWindow = $true
$relayProcess = [System.Diagnostics.Process]::Start($relayInfo)
try { $relayProcess.WaitForExit(); exit $relayProcess.ExitCode } finally { $relayProcess.Dispose() }
