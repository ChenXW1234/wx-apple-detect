@echo off
chcp 936 >nul
setlocal
cd /d "%~dp0server"
set "PORT=%~1"
if "%PORT%"=="" set "PORT=8788"
title 果识后端 %PORT%（普通权限，请勿关闭）
if not exist "..\.venv\Scripts\python.exe" (
  echo 找不到项目 .venv\Scripts\python.exe，请确认项目目录完整。
  pause
  exit /b 1
)
echo ============================================
echo   果识后端启动中：http://0.0.0.0:%PORT%
echo   模型会自动加载 server\models\apple_ripeness_best.pt
echo   请保持本窗口开启；关闭窗口即停止后端
echo   语音播报/识别需要从桌面这样启动
echo ============================================
echo.
"..\.venv\Scripts\python.exe" -m uvicorn app:app --host 0.0.0.0 --port %PORT%
echo.
echo 后端已停止。若启动失败：请确认 %PORT% 端口没有被旧后端占用，或重启电脑后再试。
pause
