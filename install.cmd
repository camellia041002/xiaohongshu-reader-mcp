@echo off
setlocal
cd /d "%~dp0"
where node.exe >nul 2>&1
if errorlevel 1 (
  echo Please install Node.js 22 or 24 LTS from https://nodejs.org/ and try again.
  pause
  exit /b 1
)
node setup.mjs
set "result=%errorlevel%"
pause
exit /b %result%
