@echo off
rem Workdeck: remove autostart task and shortcuts, stop the server (files and data are kept)
powershell.exe -NoProfile -ExecutionPolicy Bypass -File "%~dp0install.ps1" -Remove
echo.
pause
