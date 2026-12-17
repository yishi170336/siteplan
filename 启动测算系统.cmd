@echo off
setlocal
cd /d "%~dp0"
chcp 65001 >nul
title 站点部署测算
set "runner=runtime\python.exe"
if not exist "%runner%" set "runner=.venv\Scripts\python.exe"
if not exist "%runner%" (
    echo 请先按 README.md 完成部署。
    pause
    exit /b 1
)
"%runner%" -X utf8 -u "%~dp0start.py" %*
if errorlevel 1 pause
