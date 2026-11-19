@echo off
rem Genera dist\MorseVibe.exe (no requiere Node en el PC donde se ejecute el .exe)
cd /d "%~dp0"
call npm install
call npm run build:exe
if errorlevel 1 (
  echo Fallo la compilacion.
  pause
  exit /b 1
)
echo.
echo Listo: %~dp0dist\MorseVibe.exe
echo Doble clic para iniciar. El archivo config.json se crea junto al .exe.
pause
