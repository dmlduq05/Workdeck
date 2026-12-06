@echo off
rem Workdeck: run in this window (Ctrl+C to stop). Do not use together with the autostart task.
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1" %*
pause
