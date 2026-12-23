param([switch]$SansNavigateur)
$ErrorActionPreference = 'Stop'
$rpRoot = Split-Path -Parent $PSScriptRoot
$rpUrl = 'http://127.0.0.1:8000'
$rpRuntime = Join-Path $PSScriptRoot '.runtime'
New-Item -ItemType Directory -Path $rpRuntime -Force | Out-Null

function Test-RpServer {
    try {
        $version = Invoke-RestMethod -Uri "$rpUrl/version" -TimeoutSec 2
        return ($version.pkgVersion -and $version.agent -like 'SillyTavern:*')
    } catch { return $false }
}

if (-not (Test-RpServer)) {
    $listener = Get-NetTCPConnection -LocalPort 8000 -State Listen -ErrorAction SilentlyContinue
    if ($listener) { throw 'Le port 8000 est occupé par une autre application. Aucun processus arrêté.' }
    $rpNode = (Get-Command node.exe -ErrorAction Stop).Source
    if (-not (Test-Path -LiteralPath (Join-Path $rpRoot 'node_modules/express/package.json'))) {
        throw 'Dépendances absentes. Lance Start.bat pour les installer.'
    }
    $rpServerFile = Join-Path $rpRoot 'server.js'
    $rpProcess = Start-Process -FilePath $rpNode -ArgumentList @(('"' + $rpServerFile + '"'), '--browserLaunchEnabled', 'false') -WorkingDirectory $rpRoot -WindowStyle Hidden -RedirectStandardOutput (Join-Path $rpRuntime 'server.log') -RedirectStandardError (Join-Path $rpRuntime 'server-error.log') -PassThru
    $rpProcess.Id | Set-Content -LiteralPath (Join-Path $rpRuntime 'server.pid') -Encoding ASCII
    $ready = $false
    for ($attempt = 0; $attempt -lt 60; $attempt++) {
        if (Test-RpServer) { $ready = $true; break }
        $rpProcess.Refresh()
        if ($rpProcess.HasExited) { break }
        Start-Sleep -Milliseconds 1000
    }
    if (-not $ready) { throw "SillyTavern ne répond pas. Consulte les journaux dans $rpRuntime." }
}
if (-not $SansNavigateur) { Start-Process $rpUrl }
Write-Output "SillyTavern prêt : $rpUrl"
