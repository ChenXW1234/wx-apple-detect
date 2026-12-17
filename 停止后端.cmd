@echo off
chcp 936 >nul
title 停止果识后端 8788
for /f "tokens=5" %%a in ('netstat -ano ^| findstr ":8788" ^| findstr "LISTENING"') do (
  echo 结束占用 8788 的进程 PID %%a
  taskkill /PID %%a /F >nul 2>&1
)
echo 已尝试停止 8788 后端。若仍提示占用，请右键本文件以管理员身份运行，或重启电脑。
pause
