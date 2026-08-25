@echo off
cd /d "%~dp0"
if not exist node_modules ( echo Installing dependencies... && call npm install --omit=dev )
echo.
echo   FC26 Online starting - open http://localhost:3000
echo.
node server.js
pause
