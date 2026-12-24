@echo off
rem Starts ClinicQueue with fresh demo data (data\demo). Every start is a new demo morning at 10:45 am.
rem The logins are in DEMO.md. Use "start-demo.bat wifi" to also open it from a phone on the same Wi-Fi.
title ClinicQueue - demo
cd /d "%~dp0"
if not exist web\dist\index.html (
  echo Run setup.bat first.
  pause
  exit /b 1
)
if not defined PORT set PORT=8080
set DATA_DIR=%~dp0data\demo
if /i "%~1"=="wifi" (set HOST=0.0.0.0) else (set HOST=127.0.0.1)
echo Making fresh demo data. This takes about 20 seconds.
node tools\seed-demo.ts --fresh
if errorlevel 1 (
  echo The demo data could not be made. Is another ClinicQueue window still open? Close it and try again.
  pause
  exit /b 1
)
rem open the browser once the server has had time to start
start /b "" cmd /c "ping -n 4 127.0.0.1 >nul & start http://localhost:%PORT%"
node server\main.ts
pause
