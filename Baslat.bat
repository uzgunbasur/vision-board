@echo off
chcp 65001 >nul
title Vision Board
cd /d "%~dp0"
set HOST=0.0.0.0
start "" /min cmd /c "timeout /t 2 >nul & start http://localhost:4870"
node server.js
pause
