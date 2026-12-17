@echo off
chcp 936 >nul
title 果识后端 - 8788（请勿关闭此窗口）
cd /d "%~dp0server"
echo ============================================
echo   果识后端启动中（端口 8788）
echo   请保持此窗口开启；关闭窗口即停止后端
echo   语音播报/识别需要从桌面这样启动
echo   手机连接需同一 WiFi 并放行 8788 端口；
echo   首次请右键“放行手机访问-8788.cmd”以管理员身份运行
echo ============================================
echo.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0server\start.ps1" -Port 8788
echo.
echo 后端已停止。若启动失败：请检查 8788 是否被旧后端占用，或重启电脑后再试。
pause
