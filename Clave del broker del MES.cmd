@echo off
rem Usuario y clave con que el MES entra al broker, cuando el SCADA activa las claves.
chcp 65001 >nul
cd /d "%~dp0"
node scripts/clave_broker.js
echo.
pause
