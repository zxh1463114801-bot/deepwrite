$ErrorActionPreference = 'Stop'
$relayTaskName = 'DeepWrite Gemini Auto Relay'
& (Join-Path $PSScriptRoot 'build-host.ps1')
$relayGuiHost = Join-Path $PSScriptRoot 'runtime/supervisor-host.exe'
$relayRunScript = Join-Path $PSScriptRoot 'run.ps1'
$relayTaskArguments = '"{0}"' -f $relayRunScript
if (-not (Test-Path -LiteralPath $relayGuiHost)) { throw 'Console-free GUI host is missing.' }
$relayRegistered = Get-ScheduledTask -TaskName $relayTaskName -TaskPath '\' -ErrorAction SilentlyContinue
if ($relayRegistered) {
    $relayActions = @($relayRegistered.Actions)
    if ($relayActions.Count -ne 1 -or $relayActions[0].Execute -ne $relayGuiHost -or $relayActions[0].Arguments -ne $relayTaskArguments) {
        throw 'Task name belongs to another configuration; nothing was changed.'
    }
    Write-Output 'Auto relay login task is already installed.'
    exit 0
}
$relayCurrentUser = [System.Security.Principal.WindowsIdentity]::GetCurrent().Name
$relayAction = New-ScheduledTaskAction -Execute $relayGuiHost -Argument $relayTaskArguments -WorkingDirectory $PSScriptRoot
$relayTrigger = New-ScheduledTaskTrigger -AtLogOn -User $relayCurrentUser
$relayPrincipal = New-ScheduledTaskPrincipal -UserId $relayCurrentUser -LogonType Interactive -RunLevel Limited
$relaySettings = New-ScheduledTaskSettingsSet -MultipleInstances IgnoreNew -StartWhenAvailable -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero)
[void](Register-ScheduledTask -TaskName $relayTaskName -TaskPath '\' -Action $relayAction -Trigger $relayTrigger -Principal $relayPrincipal -Settings $relaySettings -Description 'Passive DeepWrite task discovery for the Gemini browser extension. No console and no application autostart.')
Write-Output 'Installed console-free auto relay login task.'
