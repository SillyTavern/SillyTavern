@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0rp-tools\Lancer-RP.ps1"
if errorlevel 1 pause
