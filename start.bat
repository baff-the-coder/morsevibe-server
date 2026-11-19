@echo off
rem MorseVibe Server - ejecucion para desarrollo (requiere Node.js 18+)
cd /d "%~dp0"
where node >nul 2>nul
if errorlevel 1 (
  echo Node.js no esta instalado. Descargalo en https://nodejs.org
  pause
  exit /b 1
)
if not exist node_modules (
  echo Instalando dependencias...
  call npm install --omit=dev
)
node server.js
pause
