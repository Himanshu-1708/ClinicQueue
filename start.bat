@echo off
rem Starts ClinicQueue with your own, empty database (data). The first start creates the platform admin and
rem writes its password to data\ADMIN_PASSWORD.txt.
title ClinicQueue
cd /d "%~dp0"
if not exist web\dist\index.html (
  echo Run setup.bat first.
  pause
  exit /b 1
)
if not defined PORT set PORT=8080
rem open the browser once the server has had time to start
start /b "" cmd /c "ping -n 4 127.0.0.1 >nul & start http://localhost:%PORT%"
node server\main.ts
pause
