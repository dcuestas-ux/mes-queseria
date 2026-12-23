@echo off
rem Pone o cambia la contraseña de los usuarios de prueba del MES.
chcp 65001 >nul
cd /d "%~dp0"
node scripts/usuarios.js
echo.
pause
