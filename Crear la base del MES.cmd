@echo off
rem Prepara las bases del MES en PostgreSQL. Pide la clave del usuario postgres. No borra nada.
powershell -NoProfile -ExecutionPolicy Bypass -File "%~dp0db\crear_bases.ps1"
echo.
pause
