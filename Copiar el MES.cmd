@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Copia del MES: se saca y se prueba restaurandola aparte. No cambia nada del MES.
echo.
node scripts/copia.js
echo.
pause
