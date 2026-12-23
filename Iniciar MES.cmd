@echo off
rem Abre la pantalla de calidad del MES (base de PRUEBAS). Dejar esta ventana abierta mientras se usa.
chcp 65001 >nul
cd /d "%~dp0"
node scripts/iniciar.js
if errorlevel 1 pause
