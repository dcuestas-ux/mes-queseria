# Guía técnica del MES

**Estado: programadas las fases 1 a 6 y, de la 7, el intercambio B2MML; falta que las prueben las personas y que Calidad confirme las reglas.** Lo obligatorio que falta está en la sección 7.2 del diseño. Hay importación sin duplicar, base de datos
con reglas, pantalla de calidad con retenciones automáticas, «Peso y plata», tiempos de los lotes en el empaque y el recorrido de los **tres
quesos** de la leche al despacho: correcciones, vencimiento, limpieza de equipos, silos y cámaras con su temperatura, consumos, condiciones de
cada paso, rendimiento, suero y la orden de cada lote. La fase 5, la conexión con el SCADA, empezó: **el MES escucha su broker, le acusa recibo de cada informe de turno y puede enviarle órdenes y paros** (el 26-nov se comprobó que las órdenes y los paros llegan al SCADA).

## Probar

Doble clic en `Probar el MES.cmd`. Corre las pruebas e importa dos veces los registros **simulados** del SCADA.
No toca el SCADA. Las pruebas de la base levantan un PostgreSQL **temporal y aparte**
y lo borran al terminar: no usan el instalado ni piden clave. Sin PostgreSQL se saltan.

## Crear las bases (una vez)

Doble clic en `Crear la base del MES.cmd`. Pide la clave del usuario `postgres` y crea:

- `mes_pruebas`, con cinco personas inventadas (una por rol);
- `mes`, la «real», que **no admite datos simulados**;
- el usuario `mes_app`, que usa el MES. Su clave queda en `config/mes.local.json` (no va a git).

No borra nada y se puede repetir.

## Copia de las bases

Si el SCADA activa las claves de su broker, doble clic en `Clave del broker del MES.cmd` y escribe en esa ventana la clave del usuario `mes`.

**Para exponer:** `Demostración del MES.cmd` abre el MES con una historia simulada en una base temporal (no toca tus datos, ni el SCADA, ni su broker). El recorrido está en `docs/manual/Guion_demostracion_MES.pdf`.

Doble clic en `Copiar el MES.cmd`, **una vez al día**. Saca las dos bases y enseguida prueba la copia restaurándola en un PostgreSQL temporal;
solo sirve si al final dice «La copia sirve». Quedan en la carpeta `MES_copias` de tu usuario de Windows, fuera de OneDrive (variable
`MES_COPIAS` para otra). **Una vez a la semana pasa una a una memoria u otro disco.** No se borran solas y llevan todos los datos: guárdalas con
cuidado. No incluyen la carpeta `config`.

Para volver a una copia, cierra el MES y escribe:

```
node scripts/copia.js restaurar "C:\Users\TU_USUARIO\MES_copias\2026-11-28_080000" pruebas
```

Pide la clave de `postgres`. La base que había no se borra: queda guardada con otro nombre. En un computador nuevo, corre primero
`Crear la base del MES.cmd`.

## Guardar los registros de prueba

Doble clic en `Importar a la base de pruebas.cmd`. Se puede repetir: no duplica. La historia no se puede borrar desde el MES.

## Abrir la pantalla de calidad

Doble clic en `Iniciar MES.cmd` y deja la ventana abierta. La primera vez pide escoger la contraseña de los usuarios
de prueba (`jq.prueba`, `op.prueba`, `ca.prueba`, `mt.prueba`, `co.prueba`); se cambia con `Usuarios del MES.cmd`.
La pantalla queda en http://127.0.0.1:1882/dashboard/calidad: **solo en este computador** y con la base de pruebas.
**El MES se apaga cerrando su ventana negra, no el navegador.** Si quedó abierto uno anterior a un cambio, `Iniciar MES.cmd` lo avisa y pregunta si
lo cierra; con una S lo cierra y abre el nuevo.
Lo que se decida ahí queda en la historia, que el MES no permite borrar.

Si el MES dice que la base está en una versión anterior, corre `Crear la base del MES.cmd`: la actualiza sin borrar nada.

## De la leche al despacho

1. Calidad aprueba en «Leche y tina» la receta de cada queso (**versión 4**, la que pide las condiciones de cada paso). **Revisa antes los pasos
   y los rangos:** aprobada ya no se cambia. Al abrir un lote se anota cuánto se usó de cada insumo, y al terminar cada paso, lo que ese paso pide.
2. **Antes de verificar una tina hay que anotar su limpieza (CIP)**, conforme y posterior a su último uso, y la tina no puede tenerla otro lote sin cortar.
   Se anota la leche (y a qué silo entra), los insumos, el lote de tina (de qué silo sale) y sus pasos. Después de cortar, el queso y el suero. En doble crema y mozzarella, al acidificar se anotan el pH y la elasticidad,
   y en el doble crema la crema. Campesino y doble crema se unen con el lote empacado que contó el SCADA (**sin esa unión Calidad no puede liberarlo**; tampoco sin las pruebas del detector y del expulsor hechas antes de empezar el lote, con su hora real); el empaque de la mozzarella (E17) se anota en el MES.
3. En «Silos y cámaras» se anotan las temperaturas, se guarda cada lote empacado en una cámara y se pasa a un silo la leche que no entró al recibirla.
4. En «Rastreo y despacho» se ve de qué salió cada lote, a dónde fue y cuánto tardó, y se anota el despacho.

**Lo escrito en papel:** si no se pudo anotar en el momento, en «Producción → Hojas de papel» abre la hoja (su número, por qué hubo papel y quién
la llenó) y anota cada dato en su pantalla de siempre, **con la hora que dice la hoja**. Todo queda marcado; al acabar, toca «Terminé la hoja».
Pasadas 24 h se carga igual y queda como tarde. Reglas en la sección 4.4 del diseño.

**Costo por lote:** en «Informes → Costo por lote» está cuánto costó cada lote de tina en leche, insumos, empaque y, si entró, crema, frente al estándar de la
receta, y cuánto vale lo empacado. Los precios son los del modelo financiero de la quesería; cada cifra dice cuál usó y de dónde sale, y lo que no se sabe sale «no disponible». **Costos**
(`co.prueba`) puede registrar un precio nuevo: no cambia lo ya calculado. Es una estimación: el costo contable es del ERP.

**Páginas:** cinco secciones (Hoy, Calidad, Producción, Trazabilidad e Informes). «Hoy» es la hoja de la reunión diaria, con sus acciones.

**Informe del mes:** en «Informes → Informe del mes». Traduce el mes de planta para el negocio (qué hay para vender, qué se perdió, qué se
decidió y qué tendría que hacer el ERP), arma el **documento en PDF** para archivar y firmar («Preparar el informe en PDF»; usa el Edge o
Chrome del equipo) y entrega los archivos para el ERP en CSV y JSON. Espera 2 turnos al día de lunes a sábado (parámetro `turnos_por_dia`).

**Cerrar el mes:** en «Informes → Informe del mes», panel «Cierre del mes» (jefatura o gerencia). Muestra lo pendiente, pide el motivo y
guarda el PDF y los archivos de ese momento; no se borran, y un error se corrige con otra revisión. Un mes sin terminar solo se cierra en la
base de pruebas, como ensayo.

**B2MML (con el ERP, en archivos):** el desempeño del mes sale con los archivos del «Informe del mes». Un programa de producción se carga en
«Producción → Órdenes y paros»: se revisa contra el esquema oficial y queda como propuesta para el formulario; no se envía solo. Para probarlo:
`datos_prueba\b2mml\programa_erp_ejemplo.xml`. *The Business To Manufacturing Markup Language (B2MML) is used courtesy of MESA International.*

**Indicadores y Power BI:** en «Informes → Indicadores» está la ficha de cada indicador y, para quien ve la plata, el botón «Preparar los datos
para Power BI». Después se abre `tableros\Queseria.pbip` y se toca «Actualizar». El 26-nov se abrió en Power BI una copia con datos simulados y se vio bien. Power BI no
deja guardar un `.pbip` dentro de OneDrive: si pasa, guárdalo como `.pbix` o copia la carpeta `tableros` fuera de OneDrive.

**Aprobar el turno:** en «Informes», abre el turno, mira la revisión y fírmalo con `jq.prueba`.

**Conexión con el SCADA:** al abrirse, el MES **escucha** el broker de este computador (`127.0.0.1:1883`) y por su cuenta solo publica el
**acuse de recibo** de cada informe de turno, después de guardarlo (el SCADA muestra «MES recibió a las…»). Se ve
en «Informes → Conexión con el SCADA». Entra como `mes-fuquene-pruebas` con sesión persistente: el broker le guarda lo que llegue mientras
está cerrado (hasta que el broker se reinicie). Variables de entorno: `MES_MQTT` (`no` para no conectarse, o `equipo:puerto`) y
`MES_ACUSE=no` (escuchar sin acusar). Hoy se conecta sin usuario.

**Órdenes y paros** («Producción → Órdenes y paros»): el **envío arranca apagado** cada vez que se abre el MES y solo lo enciende el jefe de
quesería. Cada orden, paro o solicitud se revisa y se envía con un clic; nada se reenvía solo. El SCADA actual no arranca órdenes solo.
**Ojo:** la práctica con simulador y los flujos antiguos tienen un modo automático con el que una orden puede **arrancar la línea y el
robot**, y el MES no puede saber cuál está corriendo. La primera prueba va con ese modo apagado o inexistente, sin equipos reales (o con las personas de P1 y P2 presentes) y con un **lote de prueba**. Para quitar el envío: `MES_ORDENES=no`.
Las reglas están en la sección 5.2 del diseño.

**Si el SCADA se reinicia, pierde las órdenes y los paros, y el MES no lo sabe.** Revisa en el SCADA y, en esa misma página, toca «El SCADA la
perdió…»: puedes **volver a enviarla** (la hace completa, desde cero) o **cerrarla en el MES** diciendo qué pasó, sin enviarle nada.

**Avisos por correo:** el MES prepara los correos que piden algo (aprobar el turno, decidir sobre retenidos) y los guarda en la carpeta
`salida_correo` como archivos `.eml`; se ven en «Informes → Avisos y correos». **No envía nada** hasta que exista `config/correo.local.json`
con `"enviar": true` (copia `config/correo.ejemplo.json` y llénalo tú; la contraseña de Gmail es una de aplicación). Antes de encenderlo,
apaga el correo del SCADA. Para apagar los avisos: variable de entorno `MES_AVISOS=no`.

**Informes de turno:** llegan solos, con su PDF, desde la carpeta `informes` del SCADA (solo para leer; solo en la base de
pruebas). Para usar otra carpeta o apagarlo: variable de entorno `MES_SCADA_INFORMES` (una ruta, o `no`).

**Dónde está el SCADA:** el MES busca una carpeta `scada-termoformadora` (o `P3_SCADA`) alrededor de la suya (no tiene que ser vecina) y al arrancar dice en su ventana
cuál encontró, o que no la encontró. Si la guardas lejos o hay más de una copia, escribe la ruta completa en una sola línea en
`config/carpeta_scada.txt` (o en la variable de entorno `SCADA_DIR`) y vuelve a abrir el MES.

**Si mueves la carpeta del MES,** Power BI deja de actualizar: en Power BI, «Transformar datos → Editar parámetros → CarpetaDatos», pon la
carpeta `tableros\datos` nueva (o corre `node tools/generar_tableros.js`, que rehace el tablero y reemplaza lo que hayas cambiado en él).

Para verlo sin escribir todo, en la base de pruebas hay un botón que **inventa** la historia de un lote simulado. Queda marcada como SIMULADA.
**Si algo quedó mal escrito:** en «Rastreo y despacho», escoge la partida o el lote y usa «Corregir un dato». Lo hacen Calidad o la jefatura,
según el dato. Nada se borra y corregir nunca levanta una retención.

## Librerías

| Carpeta | Librería (versión fija) | Descarga |
|---|---|---|
| raíz | `pg` 8.23.1, conexión con PostgreSQL | 14 paquetes, 459 KB; MIT e ISC |
| raíz | `nodemailer` 10.6.1, arma y envía los correos | 1 paquete sin dependencias, 1,8 MB instalado; MIT-0 |
| `node-red` | `@flowfuse/node-red-dashboard` 1.30.2, el panel | 177 paquetes, 106 MB; MIT, Apache-2.0, ISC, BSD y similares |

Se instalaron con `--ignore-scripts` (`nodemailer` no trae programas de instalación). En otro computador, `npm ci --ignore-scripts` en cada carpeta instala las mismas,
verificadas con su `package-lock.json`. Node-RED 5.0.0 es el que ya está instalado para el SCADA.

Nota: de cada registro del SCADA se guarda todo el contenido, pero no sus espacios ni el orden de sus campos.

## Qué hay

| Ruta | Qué es |
|---|---|
| `docs/Requisitos_y_diseno_MES.md` | Requisitos, decisiones y plan por fases |
| `docs/manual/` · `tools/capturar_manual.js` | **Manual operativo** (`Manual_operativo_MES.tex` y su PDF) y la herramienta que toma sus capturas desde una demostración |
| `db/esquema.sql` | Tablas y reglas que la base hace cumplir |
| `db/crear_bases.ps1` | Prepara las bases |
| `pruebas/base.test.js` | Pruebas de la base |
| `src/conexion.js` | Entra a la base de pruebas o a la real, y comprueba que sea la que dice |
| `src/almacen_pg.js` | Guarda y lee en PostgreSQL |
| `pruebas/almacen_pg.test.js` | No duplicar, base caída, base equivocada |
| `src/pantalla.js` · `src/calidad.js` · `src/acceso.js` | Pantalla de calidad: qué atiende, qué se decide y quién entra |
| `tools/` · `node-red/` · `scripts/` | Plantilla y generador del flujo, Node-RED del MES, arranque y usuarios |
| `db/migraciones/` | Actualizaciones numeradas de la base |
| `pruebas/calidad.test.js` · `arranque.test.js` · `pantalla_archivos.test.js` | Pruebas de la pantalla y del arranque |
| `pruebas/condiciones.test.js` | Pruebas de consumos y condiciones de cada paso |
| `src/depositos.js` · `pruebas/depositos.test.js` | Silos (mezcla), cámaras, sus temperaturas y lo que retienen; pruebas de eso y del suero |
| `src/comun.js` | Lo que comparten producción y depósitos: permisos, revisar datos y anotar |
| `src/informes.js` · `pruebas/informes.test.js` | Historial de informes de turno, con sus versiones y lo que el MES sabe de cada uno |
| `src/traer_scada.js` · `pruebas/llegada.test.js` | Trae solos los informes y sus PDF de la carpeta del SCADA (solo lee) |
| `src/hoy.js` · `pruebas/hoy.test.js` | Resumen del día para la reunión diaria y sus acciones |
| `src/mes_negocio.js` · `src/exportar_erp.js` · `pruebas/mes_negocio.test.js` | Informe del mes para el negocio y archivos para el ERP |
| `src/documento_mes.js` · `src/pdf.js` · `pruebas/documento_mes.test.js` | El informe del mes como documento A4 en PDF |
| `src/b2mml.js` · `scripts/validar_b2mml.ps1` · `esquemas/b2mml/` · `pruebas/b2mml.test.js` | B2MML con el ERP y su validación con los XSD oficiales |
| `src/cierre.js` · `pruebas/cierre.test.js` | Cerrar el mes: qué queda pendiente, lo que se guarda y qué cambió después |
| `src/fichas.js` · `src/tableros.js` · `pruebas/tableros.test.js` | Fichas de los indicadores y archivos que lee Power BI |
| `tools/generar_tableros.js` · `tableros/` | Arma el proyecto de Power BI (no se edita a mano); `tableros/datos/` no va a git |
| `src/aprobacion.js` · `pruebas/aprobacion.test.js` | Aprobar el turno: revisión, reglas y firmas |
| `src/avisos.js` · `pruebas/avisos.test.js` | Avisos a cada cargo, bandeja de correos y envío (apagado) |
| `config/correo.ejemplo.json` | Modelo para encender el envío por correo |
| `src/escucha_scada.js` · `pruebas/escucha.test.js` · `acuse.test.js` | Qué se hace con cada mensaje del broker del SCADA y cuándo se acusa recibo |
| `pruebas/escucha_broker.test.js` | Con un Mosquitto temporal y Node-RED: sin que nadie pida nada solo publica acuses, se reconecta y no pierde cierres |
| `src/costos.js` · `src/tarifas.js` · `pruebas/costos.test.js` | Costo estimado por lote y precios con historia |
| `src/papel.js` · `src/papel_contexto.js` · `pruebas/papel.test.js` | Pasar lo escrito en papel: las hojas y qué queda marcado |
| `src/pedidos.js` · `pruebas/pedidos.test.js` | Órdenes, paros y solicitudes al SCADA: el interruptor, qué se envía y qué quiere decir cada respuesta |
| `pruebas/pedidos_broker.test.js` | De la pantalla al SCADA de mentira y de vuelta, con un Mosquitto temporal |
| `pruebas/scada_de_mentira.js` · `panel_de_prueba.js` | Ejecutan las funciones reales del SCADA (solo las leen) y hacen de navegador en las pruebas |
| `src/rendimiento.js` · `pruebas/vencimiento.test.js` | Rendimiento (Van Slyke); pruebas de vencimiento, limpieza, silo y rendimiento |
| `src/produccion.js` · `src/rastreo.js` | Leche, insumos, lote de tina, pasos y despacho; rastreo y recorrido con sus tiempos |
| `src/servicio_produccion.js` · `src/simular_aguas_arriba.js` | Datos de esas dos pestañas; historia inventada para pruebas |
| `pruebas/produccion.test.js` · `pasta_hilada.test.js` | Pruebas de la leche al despacho; doble crema y mozzarella |
| `src/correcciones.js` · `pruebas/correcciones.test.js` | Corregir datos mal escritos: qué puede corregir cada quien y qué se retiene |
| `src/tiempos.js` · `src/servicio_tiempos.js` | Reparto de la duración, comparación, causas de paro y explicaciones |
| `src/reglas.js` | Cuándo el MES retiene solo: falla de una prueba del detector o del expulsor, conteos que no cuadran, límite de la orden y regla de peso |
| `src/peso.js` | Qué se puede afirmar del peso y cuánto vale cada opción |
| `src/registros.js` | Valida lo que llega del SCADA |
| `src/importador.js` | Guarda sin duplicar y decide cuándo acusar recibo |
| `src/proyeccion.js` | Turnos, órdenes, lotes, paros y totales |
| `src/almacen_memoria.js` | Almacén en memoria, para pruebas rápidas; misma interfaz que el de PostgreSQL |
| `pruebas/importacion.test.js` | Pruebas de la importación |
| `src/copia.js` · `scripts/copia.js` · `pruebas/copia.test.js` | Copia de las bases, su prueba restaurándola aparte y la restauración |
| `pruebas/verificar_ordenes_scada.js` | Ejecuta las funciones del SCADA (solo lectura) y muestra qué pasa con cada orden |
| `datos_prueba/scada_simulado/` | Copia de registros simulados. **No son datos de planta** |
| `analisis/` | Cálculos de duración de lotes y peso |

## Pantalla: cómo está hecha

El flujo se genera con `node tools/generar_flujo.js` a partir de `tools/plantillas/` y `tools/funciones/`; no se edita en Node-RED
(el editor está apagado). Para probarla sin tocar tu base: `node pruebas/demo_temporal.js <archivo>`.

Dos cosas que **no** se deben quitar:
- `ui-template` en `acceptsClientConfig`: sin eso, cada respuesta llega a todos los navegadores abiertos.
- El script de la pantalla empieza por `export default`: con algo antes, sale en blanco.
