$ErrorActionPreference = 'Stop'
$rpRoot = Split-Path -Parent $PSScriptRoot
$rpPidFile = Join-Path $PSScriptRoot '.runtime/server.pid'
if (-not (Test-Path -LiteralPath $rpPidFile)) { Write-Output 'Aucun serveur lancé par le raccourci RP.'; exit 0 }
$rpProcessId = [int](Get-Content -LiteralPath $rpPidFile)
$rpProcess = Get-CimInstance Win32_Process -Filter "ProcessId = $rpProcessId" -ErrorAction SilentlyContinue
$rpServerFile = Join-Path $rpRoot 'server.js'
if ($rpProcess) {
    if ($rpProcess.Name -ne 'node.exe' -or -not $rpProcess.CommandLine.Contains($rpServerFile)) {
        throw 'Le processus ne correspond pas à cette installation de SillyTavern. Arrêt annulé.'
    }
    Stop-Process -Id $rpProcessId
    Write-Output 'SillyTavern arrêté.'
} else { Write-Output 'SillyTavern est déjà arrêté.' }
Remove-Item -LiteralPath $rpPidFile
