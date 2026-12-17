@echo off
REM One-click launcher (works around the default PowerShell execution policy).
REM Usage: start.cmd [port] e.g.  start.cmd 8788
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0start.ps1" %*
endlocal
