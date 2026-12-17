@echo off
REM One-click test runner (works around the default PowerShell execution policy).
REM Usage: run_tests.cmd [-Filter <expr>]
setlocal
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0run_tests.ps1" %*
endlocal
