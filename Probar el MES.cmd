@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo Pruebas del MES (datos simulados)
echo Las de la base usan un PostgreSQL temporal aparte: no tocan el tuyo ni piden clave.
echo.
node --test pruebas/importacion.test.js pruebas/base.test.js pruebas/almacen_pg.test.js pruebas/calidad.test.js pruebas/pantalla_archivos.test.js pruebas/arranque.test.js pruebas/peso.test.js pruebas/retencion.test.js pruebas/tiempos.test.js pruebas/produccion.test.js pruebas/correcciones.test.js pruebas/pasta_hilada.test.js pruebas/vencimiento.test.js pruebas/condiciones.test.js pruebas/depositos.test.js pruebas/informes.test.js pruebas/llegada.test.js pruebas/hoy.test.js pruebas/aprobacion.test.js pruebas/avisos.test.js pruebas/escucha.test.js pruebas/escucha_broker.test.js pruebas/acuse.test.js pruebas/mes_negocio.test.js pruebas/pedidos.test.js pruebas/pedidos_broker.test.js pruebas/papel.test.js pruebas/costos.test.js pruebas/documento_mes.test.js pruebas/tableros.test.js pruebas/cierre.test.js pruebas/b2mml.test.js pruebas/copia.test.js pruebas/donde_scada.test.js
echo.
node src/importar_carpeta.js datos_prueba/scada_simulado
echo.
pause
