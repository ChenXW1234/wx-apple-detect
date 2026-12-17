@echo off
chcp 936 >nul
title 放行手机访问 8788（需管理员）
net session >nul 2>&1
if errorlevel 1 (
  echo 需要管理员权限，正在请求提权，请在弹出的窗口点“是”...
  powershell -NoProfile -ExecutionPolicy Bypass -Command "Start-Process -FilePath '%~f0' -Verb RunAs"
  exit /b
)
netsh advfirewall firewall add rule name="Guoshi Backend 8788" dir=in action=allow protocol=TCP localport=8788 profile=any >nul
if errorlevel 1 (
  echo 添加防火墙规则失败，请截图本窗口内容。
  pause
  exit /b 1
)
echo.
echo 已放行 TCP 8788（专用/公用网络均允许）。
echo 现在用手机浏览器（与电脑同一 WiFi）打开：http://电脑当前IP:8788/api/health
echo 电脑当前 IP 可在后端黑窗口的 “LAN:” 一行看到，或在 cmd 里运行 ipconfig 查看。
echo.
pause
