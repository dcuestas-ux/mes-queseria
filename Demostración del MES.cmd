@echo off
rem El MES con datos simulados en una base temporal, para exponer. No toca tu base ni usa el SCADA.
chcp 65001 >nul
cd /d "%~dp0"
title Demostracion del MES
set MES_DEMO_PRESENTAR=1
set MES_DEMO_ENVIA=
set MES_MQTT=no
set MES_MQTT_CLAVES=no
set MES_SCADA_INFORMES=no
node pruebas\demo_temporal.js %*
echo.
echo La demostracion se cerro.
pause
