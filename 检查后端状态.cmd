@echo off
chcp 936 >nul
title 检查果识后端状态
echo 正在检查 http://127.0.0.1:8788/api/health ...
powershell -NoProfile -ExecutionPolicy Bypass -Command "try { $r = Invoke-WebRequest -UseBasicParsing -Uri 'http://127.0.0.1:8788/api/health' -TimeoutSec 6; $r.Content } catch { '无法访问后端：' + $_.Exception.Message }"
echo.
echo 如果上面显示 ok=true、models 有信息、voice=ok，则检测与语音服务正常。
echo 如果显示 ModuleNotFoundError: ultralytics，请关闭旧后端并双击 重启果识后端.cmd。
pause
