@echo off
rem One-time setup: installs the packages inside this folder and builds the web app.
title ClinicQueue - setup
cd /d "%~dp0"

node -e "const [a,b]=process.versions.node.split('.').map(Number); process.exit(a>22||(a===22&&b>=18)?0:1)" >nul 2>nul
if errorlevel 1 (
  echo Node.js 22.18 or newer was not found. Install it from https://nodejs.org and run this again.
  goto :failed
)

echo [1/2] Installing packages
call npm ci --no-audit --no-fund
if errorlevel 1 goto :failed

echo [2/2] Building the web app
call npm run build
if errorlevel 1 goto :failed

echo.
echo Setup finished. Double-click start-demo.bat to try the demo.
if not "%~1"=="nopause" pause
exit /b 0

:failed
echo.
echo Setup did not finish. Read the message above, fix it, then run setup.bat again.
if not "%~1"=="nopause" pause
exit /b 1
