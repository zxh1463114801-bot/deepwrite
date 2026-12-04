$ErrorActionPreference = 'Stop'
$relayRuntime = Join-Path $PSScriptRoot 'runtime'
$relayHost = Join-Path $relayRuntime 'supervisor-host.exe'
if (-not (Test-Path -LiteralPath $relayHost)) {
    $relayCompiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework64/v4.0.30319/csc.exe'
    if (-not (Test-Path -LiteralPath $relayCompiler)) { $relayCompiler = Join-Path $env:WINDIR 'Microsoft.NET/Framework/v4.0.30319/csc.exe' }
    if (-not (Test-Path -LiteralPath $relayCompiler)) { throw 'Install the Windows .NET Framework compiler first.' }
    & $relayCompiler /nologo /target:winexe "/out:$relayHost" (Join-Path $PSScriptRoot 'supervisor-host.cs')
    if ($LASTEXITCODE -ne 0) { throw 'GUI host compilation failed.' }
}
