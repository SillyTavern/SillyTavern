$ErrorActionPreference = 'Stop'
$rpRoot = Split-Path -Parent $PSScriptRoot
$rpBackupDirectory = Join-Path $rpRoot 'sauvegardes-rp'
New-Item -ItemType Directory -Path $rpBackupDirectory -Force | Out-Null
$rpArchive = Join-Path $rpBackupDirectory ('SillyTavern-RP-' + (Get-Date -Format 'yyyyMMdd-HHmmss-fff') + '.zip')
Compress-Archive -LiteralPath @((Join-Path $rpRoot 'data'), (Join-Path $rpRoot 'config.yaml')) -DestinationPath $rpArchive -CompressionLevel Optimal
Write-Output "Sauvegarde créée : $rpArchive"
