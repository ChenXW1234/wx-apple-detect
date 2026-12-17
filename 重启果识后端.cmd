@echo off
chcp 936 >nul
title 重启果识后端 - 8788
net session >nul 2>&1
if errorlevel 1 (
  echo 需要管理员权限来结束旧后端、放行手机访问并启动正确后端。
  echo 正在请求管理员权限，请在弹出的窗口点“是”...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
echo 已获得管理员权限。
netsh advfirewall firewall add rule name="Guoshi Backend 8788" dir=in action=allow protocol=TCP localport=8788 profile=any >nul 2>&1
echo 已检查/放行 TCP 8788 端口（手机可访问）。
cd /d "%~dp0server"
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8788" ^| findstr "LISTENING"') do (
  echo 结束占用 8788 的旧后端 PID %%a
  taskkill /PID %%a /F >nul 2>&1
)
timeout /t 2 /nobreak >nul
echo.
echo 正在用项目 .venv 启动正确后端（端口 8788）...
echo 请保持本窗口开启；关闭窗口即停止后端。语音播报/识别需要这样从桌面启动。
echo ============================================
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server\start.ps1" -Port 8788
echo.
echo 后端已停止。若上方提示 8788 仍被占用：请重启电脑后，再双击本文件（右键以管理员身份运行）。
pause
