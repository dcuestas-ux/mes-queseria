@echo off
rem Guarda en la base de PRUEBAS los registros simulados del SCADA. Se puede repetir: no duplica.
chcp 65001 >nul
cd /d "%~dp0"
node src/importar_carpeta.js datos_prueba/scada_simulado --guardar
echo.
pause
