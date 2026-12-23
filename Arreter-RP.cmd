@echo off
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0rp-tools\Arreter-RP.ps1"
if errorlevel 1 pause
