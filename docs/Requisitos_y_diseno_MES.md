# MES de la quesería · Lácteos Fúquene S.A.S.
## Requisitos y diseño (antes de programar)

Versión 3 · 28 de noviembre de 2026 (la 2 es del 25) · **Tecnología escogida: Node-RED + PostgreSQL + Power BI. Programadas las fases 1 a 6 y, de la 7, el intercambio B2MML.** Lo obligatorio que falta está en 7.2.

> **Dos avisos que valen para todo el documento**
>
> 1. **Todos los registros del SCADA son simulados.** Los pesos los inventa el gemelo digital o el simulador. Sirven para diseñar y probar el MES, **no** para concluir nada sobre la planta.
> 2. **El diseño se hizo sin el texto de las normas ISA.** El 28-nov se pudieron leer ANSI/ISA-95.00.01-2000 (solo la parte 1), ANSI/ISA-88.01-1995 y, en las partes que importan, ANSI/ISA-18.2-2009; son ediciones anteriores. La comparación, con lo que no se había tenido en cuenta, está en una revisión interna. Lo que se atribuye a las demás partes y normas sigue saliendo de conocimiento general y de los documentos del equipo: **confírmalo con la norma o con el profesor antes de citarlo.** Además, ISA-95 **no fija "requisitos mínimos de un MES"** (en la parte leída): describe qué actividades existen y qué información circula. El mínimo de la sección 3 es un **criterio mío**, y digo en qué me baso.

---

## 0. Resumen en una página

**Qué es el MES aquí:** el sistema que dice **qué lote se hace, con qué receta, en qué tina y cuándo**; guarda **qué pasó de verdad** con cada lote; decide con las personas **qué se hace con su calidad**; explica **por qué se demoró**; y traduce todo eso a **plata**. No maneja equipos (eso es del PLC y del SCADA) ni compra, vende o hace contabilidad (eso es del ERP).

**Lo que encontré y cambia el diseño** (detalle en las secciones indicadas):

| # | Hallazgo | Por qué importa |
|---|---|---|
| H1 | **Los documentos tienen reglas de peso distintas**: «peso ≥ declarado» (desglose del proceso), «se rechaza lo que pesa menos de lo declarado» (P&ID), «declarado menos la tolerancia» (casos de decisión), **495 g** (inspección y SCADA) y, en una orden de demostración, **500 g**. | El MES no puede decidir calidad sin **una** regla. **Ya hay una propuesta de regla** (4.2). |
| H2 | **Qué conviene hacer con el peso depende de qué pasa con la pieza rechazada.** Con los datos simulados, subir el promedio de 505 a 523 g **solo conviene si de una pieza rechazada se recupera menos del 57 %** de su precio. Si se recupera más, subirlo **pierde plata**. | Es la decisión económica central y hoy falta el dato que la define. (4.3) |
| H3 | La meta del modelo financiero (bajar el sobrepeso de 1,0 a 0,5 %, es decir, promedio 502,5 g) **no es compatible con rechazar bajo 495 g si la variación sigue en 7 g**: se rechazaría cerca del **14 %**. Se logra bajando la variación (≈ 2,5 g) o cambiando el límite interno. | El MES mediría un beneficio que, con esa combinación, sale negativo. (4.3) |
| H4 | **Un "lote" del SCADA es un número de piezas; un lote real es el queso que salió de una tina.** El tamaño cambia según el documento (1.085, 1.098 o 1.099 piezas) y según el rendimiento real. Si el peso promedio subiera a 523 g, los mismos 549 kg darían unas **1.050** piezas: el SCADA seguiría esperando 48 que no existen. | Afecta la trazabilidad, la duración y el costo por lote. (4.5) |
| H5 | Hoy se puede separar **cuánto** de la demora de un lote en el empaque fue línea parada y cuánto fue ir lento. **No** se puede saber **por qué** fue lento ni la **causa** de cada paro. | Es lo que hay que pedirle al SCADA, o registrar a mano. (4.4) |
| H6 | Si el MES está apagado cuando se cierra un turno, **puede perder reportes**: el broker solo conserva el último. Si el SCADA se reinicia, pierde la cola de órdenes y lo que se le mandó apagado. | Son requisitos del MES desde el primer día. (5.2) |

### 0.1 Lo que quedó decidido el 25 de noviembre

| Tema | Decisión | Quién la tomó |
|---|---|---|
| Tecnología | **Node-RED + PostgreSQL + Power BI** para el MES; el SCADA se queda en Node-RED | Tú |
| Forma de trabajo | Como en el SCADA; la mayor parte del código la estructuro yo | Tú |
| Plazo | Referencia: entrega del **11 de diciembre**. **No se recorta el alcance por la fecha**; el avance depende de las horas que le dediques | Tú |
| Alcance | Lo **mínimo y lo opcional**; primero lo mínimo | Tú |
| Regla de peso | Rechazo por pieza bajo **495 g**; el lote solo se libera si el **promedio es de 500 g o más**; además, la verificación legal | Me la delegaste (4.2) |
| Rechazo por metal | No se vende ni se reprocesa. Se aísla, se investiga y se destruye con registro | Propuesta mía, apoyada en 4.2 |
| Rechazo por bajo peso | No sale como pieza de 500 g. El MES permite **reprocesar** (con aprobación de Calidad), vender con su peso real o destruir | Propuesta mía; **la valida Calidad** |
| Documentos vigentes | **Lo que está en Git** (rama principal compartida del equipo) | Tú (1.2) |
| Tamaño de lote y receta | Tamaño **por receta**; doble crema con **RM-Q2-v3**, la que dice Git | Tú y Git |
| Pruebas | **Tres computadores**, con P1 y P2 reales | Tú |
| ERP | Primero el MES. Después decides si el ERP lo haces tú u otra persona | Tú |
| Parámetros técnicos | Los escogí y quedan marcados como supuestos (4.8) | Me los delegaste |
| Órdenes del MES | Cada una, el SCADA debe poder cumplirla y lograr que los equipos de abajo le hagan caso (5.4). **Todavía no pasa con todas** | Tú |

---

---

## 1. Antes de empezar

### 1.1 Qué es un MES, en pocas palabras

| Nivel | Sistema | Pregunta que responde | Plazo |
|---|---|---|---|
| 4 · Empresa | ERP | ¿Qué hay que producir, comprar, vender y cuánto cuesta? | días a meses |
| **3 · Producción** | **MES** | **¿Qué lote se hace ahora, cómo salió y qué hacemos con él?** | minutos a un turno |
| 2 · Supervisión | SCADA | ¿Qué está pasando en la línea y qué hago ya? | segundos |
| 1 y 0 | PLC, robot, sensores | Mover y medir | milisegundos |

### 1.2 En qué me basé

| Fuente | Qué usé |
|---|---|
| SCADA (carpeta `P3_SCADA`, solo lectura) | Contrato de tópicos, B2MML, reparto SCADA/MES, seguridad, cumplimiento ISA, código de cierre de turno, órdenes, cola, solicitudes y paros |
| Registros generados | Turnos y órdenes de `informes/`, los tres turnos de demostración, el día típico y la clave de respuestas |
| Git compartido del equipo, rama principal (cambio `25ce5d6`, 8 nov) | Documento del caso, desglose del proceso, VSM antes y después, casos de decisión, medidas organizacionales, propuesta, minuta, P&ID y modelo financiero |
| README del equipo y de sus módulos | ISA-88, recetas, arquitectura, celda robotizada y las 27 situaciones de decisión por niveles |
| Curso | Enunciado del proyecto integrador, diapositivas MES/ERP, indicadores de gestión, correos del 21 y 30 de octubre |
| Otros | Dos evaluaciones anteriores del SCADA para un MES (en Descargas) y el resumen de los módulos 3 y 4 |

De los informes del SCADA analicé los JSON de turnos y órdenes; de los PDF abrí uno (turno `…-1946`) para ver qué le muestra y le recomienda a la persona, y no revisé los demás uno por uno. De los documentos largos leí las partes que tocan quesería, MES, calidad, peso e interfaces, no todas sus páginas. Las lecturas generales del curso y el material de la celda robotizada (salvo su resumen) no los usé.

**Documentos vigentes: lo que está en Git.** Es lo que tiene todo el equipo. La primera versión de este documento usó copias del 13 de noviembre que **solo están en tu computador**, sin subir a Git. Comparé las cifras y afirmaciones que usa el MES:

| Tema | En Git (vigente) | En tus copias sin subir |
|---|---|---|
| Celda robotizada de carga de la termoformadora | Se **compra en la etapa 3**, solo si está firmado el contrato de exportación y se cumplen otras dos condiciones (compuerta de diciembre de 2027) | Integrada en las etapas 0 a 2 |
| Inversión total | $1.590 M | $1.600 M |
| Cuánto vale un punto de OEE (84 piezas al día, unos $36 M al año) | **No lo encontré**; lo quité | Está en el modelo financiero |
| Diseño del ERP, evaluación de la celda y planos DWG | **No están** | Están. Quité lo que había tomado del diseño del ERP |
| Precios de venta y costos que usa la sección 4.7, licencias de Ignition, tamaños de lote | Sin cambios en lo que usa el MES | — |

- Nos contaste que las copias del 13 de noviembre son **trabajo tuyo más reciente que aún no subes**. Yo no subí ni cambié nada. Cuando estén en Git, repaso esta tabla. Lo programado en la fase 1 no depende de esas diferencias.
- Para comparar descargué la rama principal en una carpeta temporal; tu repositorio quedó igual.
- El `Modelo_financiero_queseria_nuevo.xlsx` de Descargas y las carpetas `APM\documentos` y `primer entrega` no son la referencia.

---

## 2. Alcance funcional para toda la quesería

### 2.1 Qué entra

- **Productos:** Q1 campesino 500 g, Q2 doble crema 500 g, Q3 mozzarella 2,5 kg.
- **Recorrido:** desde que llega la leche hasta que el queso liberado sale en el camión, más CIP, suero y mantenimiento de la quesería.
- **Fuera:** yogur y UHT. El modelo de datos no debe impedir agregarlos después.

> **Diferencia que debes conocer:** la minuta del contrato dice que el «MES ligero» (lotes, recetas, consumos y calidad) **no incluye inventarios ni programación de la producción**. Los casos de decisión y el VSM sí le dan al MES el programa del día. **Decidido:** se construye lo mínimo (secuencia del día y existencias por lote para trazabilidad) y también lo marcado como opcional, incluida la programación optimizada. **Siguen fuera** el inventario contable y las compras, que son del ERP.

### 2.2 Apoyado en ISA-95: las 8 actividades por 4 áreas

ISA-95 parte 3 describe la gestión de operaciones en cuatro áreas (producción, calidad, mantenimiento, inventario) con ocho actividades que se repiten (**la parte 3 no se tiene: esta tabla no se pudo comprobar**; la parte 1 lista las actividades del nivel 3 de otra forma, en 5.1.2). **M** = mínimo · **O** = opcional (**también se construye**, después) · **—** = no se hace.

| Actividad | Producción | Calidad | Mantenimiento | Inventario (lotes) |
|---|---|---|---|---|
| 1. Definiciones | **M** productos y recetas con versión | **M** especificaciones y plan de muestreo | O tareas preventivas | **M** materiales y unidades |
| 2. Recursos | **M** equipos y personas · O competencias | O instrumentos y calibración | O horas de marcha | **M** tinas, cámaras, cuarentena |
| 3. Programación detallada | **M** secuencia del día por tina y línea · O optimizada | O muestreos del día | O ventanas de preventivo | — (ERP) |
| 4. Despacho | **M** enviar órdenes y paros al SCADA | **M** pedir muestras al cerrar lote | O órdenes de trabajo | **M** asignar partidas a un lote |
| 5. Ejecución | **M** estado y fases de cada lote | **M** liberar, retener, disponer | O cierre de órdenes | **M** movimientos entre unidades |
| 6. Recolección de datos | **M** SCADA automático; el resto a mano o simulado | **M** inspección y laboratorio | **M** paros con causa | **M** consumos y producción reales |
| 7. Seguimiento | **M** historia completa del lote | **M** estado de calidad e historial | O historia por equipo | **M** genealogía hacia atrás y adelante |
| 8. Análisis de desempeño | **M** OEE, duración y variación del lote | **M** rechazos, peso, capacidad | O tiempo medio entre fallas y de reparación | **M** rendimiento queso/leche |

### 2.3 Por etapa del proceso

«Origen» dice de dónde saldría el dato **en el prototipo**. Fuera de la línea E16 y su inspección **no encontré ninguna fuente automática lista para conectar al MES** (ver P10): será **captura a mano en pantallas del MES** o **datos simulados**, siempre marcados como tales.

| Etapa | Qué registra el MES | Decisión que apoya | Origen en el prototipo | Nivel |
|---|---|---|---|---|
| E01–E02 Recepción y silos | Partida de leche: ruta, productor, litros, temperatura, acidez, densidad, grasa, proteína, antibióticos; hora de entrada al silo | Aceptar o rechazar la ruta; repartir la leche entre quesos | Manual / simulado | M |
| E03 Estandarización | Grasa objetivo y real | Corregir remezcla; costo de la grasa regalada | Manual / simulado | O |
| E04 Pasteurización | Temperatura y desvío (punto crítico); huecos en el registro | **Retener** las partidas y lotes de la ventana afectada | Simulado (en planta: historiador cada 5 s) | M |
| E05–E07 Tinas | Orden, lote, receta y versión, litros, ingredientes y sus partidas, inicio y fin de cada fase, quién confirmó el corte | Autorizar la fase siguiente; explicar demoras | Manual / simulado | M |
| E08–E10 Salado, prensa, oreo (Q1) | Tiempos, temperatura del centro, **kg de queso obtenidos** | Cuándo pasa a empaque; rendimiento | Manual / simulado | M |
| E11–E12 Acidificación (Q2, Q3) | pH, hora de muestra, prueba de elasticidad | Autorizar el hilado | Manual / simulado | M |
| E13–E15 Hilado, frío, salmuera | Temperaturas, kg, crema y sal, concentración de salmuera | Disputa por la hiladora; cuándo pasa a empaque | Manual / simulado | M |
| **E16 Termoformadora y robot (Q1, Q2)** | Órdenes, lotes, producción, paros, línea de tiempo | Despacho, paros, desempeño | **SCADA (real o su simulador)** | M |
| E17 Empacadora y túnel (Q3) | Piezas, paros, tiempos | Igual que E16 | Manual / simulado | O |
| **E18 Codificación, peso y metales** | Resultado y peso; estadística y tendencia | **Calidad del lote** | **SCADA** (resumen por turno) | M |
| E19–E20 Encajado y estiba | Cajas por lote | Vincular cajas y lote | Manual | O |
| E21 Cámaras | Existencia por lote, estado de calidad, vencimiento, temperatura | No despachar retenidos; sale primero lo que vence primero | Manual / simulado | M |
| E22 Despacho | Lote, cliente, remisión | Retiro de producto | Manual / simulado (cliente y remisión vienen del ERP) | M |
| CIP | Ciclo, equipo, resultado de limpieza | ¿Equipo disponible y limpio para el lote? | Manual; en E16 como paro programado | M |
| Suero y subproductos | kg por lote y destino | Cerrar el balance de masa | Manual | O |
| Mantenimiento | Fallas, causa, duración; órdenes preventivas | Qué reparar primero | SCADA (E16) + manual | M paros · O órdenes |

### 2.4 Qué hace cada sistema

| Tema | SCADA | MES | ERP |
|---|---|---|---|
| Arrancar, parar, comandos | **Sí** (decide el operador) | Solo **pide** | No |
| Alarmas de la línea | **Sí** | Las recibe como historia | No |
| Programa | Ejecuta la orden vigente y la cola | **Secuencia del día** y envío de órdenes | Pedidos, plan semanal, órdenes de producción |
| Recetas | Muestra el nombre | **Versión aprobada** y registro del lote | Lista de materiales para costear |
| Límite de rechazo por peso | Muestra; **no lo puede cambiar** | **Define la especificación** y avisa si la línea aplica otra | Peso declarado del producto |
| Peso y Cpk | Del turno en curso | Por lote, entre turnos, tendencias | No |
| **Liberar o retener un lote** | No | **Sí** (solo Calidad libera) | Bloquea el inventario |
| Trazabilidad | No | **Genealogía del lote** | Lotes en compras y remisiones |
| OEE | Del turno en curso | Historia por turnos, semanas y líneas | No |
| Costos | No | Cantidades reales y **estimación** por lote | **Costo contable**, precios, compras |
| Inventario | No | Existencia y estado por lote en planta | Inventario valorado, reorden |

Regla ya acordada con el SCADA: **el MES pide, el operador decide.** La seguridad de la celda no es de ninguno de los dos.

### 2.5 ISA-88: recetas y lotes

ISA-88 sirve para no mezclar **equipos**, **procedimiento** y **receta**.

| Concepto | En la quesería | ¿Quién lo tiene? |
|---|---|---|
| Modelo físico | Planta Ubaté → área quesos → celda de proceso → unidades: TQ-301 (Q1), TQ-302 (Q2), TQ-303 (Q3), prensa, mesas de acidificación, hiladora, salmuera | MES (catálogo de equipos) |
| Modelo procedimental | Procedimiento → procedimiento de unidad → operación → fase (verificar, cargar, ajustar temperatura, dosificar, coagular y cortar, acidificar e hilar, empacar y liberar) | El PLC **ejecuta** las fases; el MES **registra** inicio, fin y confirmaciones |
| Receta maestra | RM-Q1, RM-Q2, RM-Q3 con versión, cantidades, condiciones y **tiempos estándar** | MES, aprobada por Calidad |
| Receta de control | Copia de una versión para **un lote**, con su equipo y sus partidas | MES; no cambia aunque luego cambie la maestra |
| Registro de lote | Todo lo que pasó con ese lote | MES |

**Cuatro "lotes" que no son lo mismo** (de aquí sale la trazabilidad):

```
partida de leche ──▶ lote de tina (material) ──▶ lote de producto empacado ──▶ cajas / remisión
                                   ▲
                     lote programado (el que el SCADA cuenta en piezas)
```

El **lote programado** es una meta. El **lote de material** es el queso que existe. El MES guarda ambos y los relaciona; no supone que son iguales.

**Cadena de producción única:** los mismos identificadores en MES y ERP (`OP-…` orden, `B-Q1-…` lote, `RM-…` receta, `TQ-…` unidad, `Q1/Q2/Q3` producto).

---

## 3. Requisitos

### 3.1 Cómo separé mínimo de opcional

Es **mínimo (M)** lo que cumple al menos una de estas condiciones:
1. Se necesita para tus dos funciones obligatorias: **calidad** y **variación de duración de lotes**.
2. Lo exige la trazabilidad (cliente, exportación) o un registro sanitario.
3. Es un criterio de aceptación del contrato para el MES.
4. Sin eso, los datos del MES quedan mal (duplicados, perdidos, mezclados con datos de prueba).

**O** = opcional: **también se construye** (tu decisión), después de lo mínimo. **P** = solo para operar en una planta real; en el prototipo se documenta, no se construye.

### 3.2 Requisitos funcionales

| ID | Requisito | Nivel | Cómo se prueba | ISA-95 |
|---|---|---|---|---|
| F-01 | Catálogo de productos, equipos, materiales, personas y roles, con identificadores únicos | M | Ningún mensaje necesita tabla de equivalencias | Definiciones, recursos |
| F-02 | Recetas maestras con versión y aprobación; copia de control por lote con tiempos estándar | M | Cambiar la maestra no cambia lotes ya hechos; una receta sin aprobar no se despacha | Definiciones |
| F-03 | Órdenes y lotes con estados y secuencia del día | M | Una orden en lotes enteros llega al SCADA y se ve su acuse | Programación, despacho |
| F-04 | Registro de fases por lote (inicio, fin, valor, unidad, quién, origen del dato) | M | Un lote muestra su línea de tiempo completa | Ejecución, datos |
| F-05 | Consumos reales por lote con la partida usada | M | Leche y cuajo de un lote se rastrean a su partida | Datos |
| F-06 | **Genealogía** hacia atrás y hacia adelante | M | Del queso empacado a la leche recibida en **menos de 5 min** (contrato). El caso E11 de los casos de decisión (queja o retiro) pide la trazabilidad en menos de 4 h | Seguimiento |
| F-07 | **Estados de calidad** del lote y retención automática por reglas (4.2) | M | El turno de demostración C queda retenido y dice por qué | Calidad |
| F-08 | **Solo Calidad libera o dispone**, con motivo, nombre y hora; no libera un lote empacado sin tina conocida | M | Otro rol no puede; no se puede borrar la decisión; sin unión con su tina no se libera ni se despacha | Calidad |
| F-09 | Un lote retenido **no se puede despachar** | M | Intentarlo falla siempre | Inventario, calidad |
| F-10 | Análisis de peso por lote y orden: promedio, variación, capacidad, regla legal, sobrepeso y **simulador de opciones en plata** | M | Reproduce la tabla de 4.3 | Desempeño |
| F-11 | **Explicación de la duración** de cada lote, por fases y, en E16, por tipo de pérdida, con la parte «sin explicar» a la vista | M | Reproduce la tabla de 4.4; las partes suman el total | Desempeño |
| F-12 | Paros con **causa** de la lista fija de los procedimientos del equipo: falla mecánica, falla eléctrica, falta de material, limpieza, cambio de referencia, espera de calidad, falta de personal u otra (a mano mientras el SCADA no la mande) | M | Todo paro de más de 5 min queda con causa; «otra» no pasa del 5 % de los paros; lo pendiente se ve como «sin clasificar» | Datos, mantenimiento |
| F-13 | Rendimiento por lote (kg de queso por 100 L) | M | Cada lote lo muestra | Desempeño |
| F-14 | Eficiencia frente a **Van Slyke**, grasa y proteína al suero y alerta fuera de banda | M por contrato | La alerta salta con un lote de prueba. *No encontré en los documentos la fórmula y los coeficientes; la de arranque está en 4.8* | Desempeño |
| F-15 | OEE e historia por turno, orden y semana, **sumando cantidades y tiempos, nunca promediando porcentajes** | M | Los totales cuadran con los registros | Desempeño |
| F-16 | Recibir e interpretar los registros del SCADA (turno y orden) sin duplicar | M | Cargar dos veces todo el archivo da los mismos totales | Datos |
| F-17 | Mandar órdenes, paros programados, solicitudes y acuses | M | Prueba conectada (sección 7) | Despacho |
| F-18 | **Valor económico** de merma, sobrepeso, rendimiento y tiempo, con la tarifa y su versión | M | Un precio nuevo no cambia valores ya calculados; un dato desconocido sale «no disponible», no cero | Desempeño |
| F-19 | Cierre de turno: revisar, completar y aprobar | M | Un cierre provisional no se puede aprobar | Desempeño |
| F-20 | **Captura a mano y simulador** de las etapas sin fuente automática, marcados como tales | M | Ningún dato simulado se mezcla en un indicador sin marca | Datos |
| F-21 | Capacidad disponible y paros activos listos para el ERP | O (el contrato la pide con menos de 5 min) | El mensaje sale correcto; conectarlo se prueba cuando se decida el ERP | Desempeño |
| F-22 | Consumos, producción, horas y estado de calidad listos para el ERP | O | 100 mensajes sin pérdida ni duplicado contra un receptor de prueba | Datos |
| F-23 | Órdenes de mantenimiento preventivo y correctivo; solicitud de repuesto | O | — | Mantenimiento |
| F-24 | Tableros de tendencias y Pareto de paros y rechazos | O | — | Desempeño |
| F-25 | Entrada de programa y salida de desempeño en **B2MML** | O | Validar contra los esquemas oficiales (pendiente también en el SCADA) | ISA-95 partes 2 y 5 |
| F-26 | Mezcla óptima de quesos (programación lineal) | O | Reproduce el modelo financiero | Programación |
| F-27 | Matriz de competencias y asignación de personal | O | — | Recursos |
| F-28 | **Ficha de cada indicador** (nombre, objetivo, definición, responsable, recurso, frecuencia, referencia y forma de mostrarlo), como pide el material de indicadores del curso | M | Ningún indicador aparece en pantalla sin ficha | Desempeño |
| F-29 | Vista para las reuniones: **diaria de turno** (OEE anterior, tres primeras causas de paro, lotes fuera de banda y retenidos; sale una acción con responsable); semanal de mantenimiento y mensual de ventas y operaciones | M la diaria · O las demás | La diaria se prepara sin armar nada a mano | Desempeño |
| F-31 | **Ninguna orden se da por cumplida sin comprobarlo:** cada una termina como hecha (leído del equipo), rechazada, fallida o sin respuesta; si el SCADA o un equipo no puede cumplirla, el MES lo dice antes de enviarla | M | Con un equipo apagado, la orden queda «sin respuesta» y no «hecha» | Despacho, ejecución |
| F-30 | **Destinos permitidos según la causa** del rechazo o la retención; el reproceso queda en la genealogía del lote que lo recibe; lo **devuelto por defectos** y lo **vencido** no se pueden reprocesar | M | Intentar un destino no permitido falla siempre | Calidad |

### 3.3 Requisitos no funcionales

| ID | Requisito | Prototipo | Planta |
|---|---|---|---|
| N-01 Integridad | Mensajes repetidos no duplican; todo guarda su origen (SCADA, persona, simulado, calculado) | M | M |
| N-02 Auditoría | Cada registro lleva usuario y hora, **sin usuarios compartidos**; nada se borra: se corrige con motivo y queda el original; calidad revisa cada día la pasteurización y las liberaciones | M | M |
| N-03 Datos de prueba | **Base de datos de pruebas separada** de la «real» y marca visible en pantalla. Ojo: `datos_de_ensayo` **solo** marca el modo ensayo del flujo de P2; **los datos del simulador del SCADA no vienen marcados** | M | M |
| N-04 Acceso | Usuarios y roles; Calidad es el único que libera | M | M |
| N-05 Broker | Conectarse con usuario `mes` y sus permisos. El MES ya puede (28-nov, probado con un broker temporal); el del SCADA **todavía acepta a cualquiera** | M probar con claves | M + TLS |
| N-06 Respaldo | Copia diaria y **restauración probada** | M (copia con un comando) | M, además copia semanal fuera de la planta y conservar 3 años |
| N-07 Independencia | Si cae el MES, la línea sigue; si cae el ERP, el MES guarda y reenvía (24 h) | M primero | M ambos |
| N-13 Respaldo en papel | Si cae el MES o la red, el lote sigue en formato numerado y se carga en 24 h con el motivo (el MES debe permitir esa carga y marcarla) | M la carga marcada | M |
| N-08 Hora | Guardar en UTC, mostrar en hora de Bogotá | M | M, con relojes sincronizados |
| N-09 Datos personales | Guardar de las personas solo lo necesario (Ley 1581 de 2012) | M | M |
| N-10 Pantallas | En español, sin códigos ni detalles internos del proyecto; solo la marca del cliente | M | M |
| N-11 Red | Zonas separadas planta/oficinas (IEC 62443) | P | M |
| N-12 Servidor | Equipo dedicado, UPS, soporte | P | M |

### 3.4 Normas que aplican

| Norma | Para qué la uso | Estado |
|---|---|---|
| ANSI/ISA-95 (IEC 62264), partes 1 a 5 | Niveles, actividades, objetos y mensajes entre MES y ERP | Base del diseño. Leída la parte 1 (edición 2000) el 28-nov; las partes 2 a 5, no |
| ANSI/ISA-88, partes 1 y 4 | Modelos físico y procedimental, recetas y registro de lote | Base del diseño. Leída la parte 1 (edición 1995) el 28-nov; la parte 4, no. Brechas en una revisión interna |
| B2MML (MESA International) | ISA-95 escrito en XML | El MES y el SCADA lo usan. El 26-nov pasó la validación con los XSD oficiales (5.5) |
| ANSI/ISA-101 y 18.2 | Pantallas y alarmas | 101 como guía de pantallas, sin leer. 18.2 (edición 2009), leída en parte el 28-nov: las alarmas siguen en el SCADA |
| ISA/IEC 62443 | Seguridad de red | Zonas y permisos |
| ISO 22400 (no es ISA) | Definiciones de indicadores | Referencia opcional; no leída |
| **Res. 2674 de 2013** (buenas prácticas de manufactura) | Metales y reproceso (4.2) | Leí el art. 18, numerales 8 y 11, y el art. 28, numeral 6, en una [copia publicada por el INS](https://www.ins.gov.co/Normatividad/Resoluciones/RESOLUCION%202674%20DE%202013.pdf) (impresa en 2023). No verifiqué cambios posteriores |
| **Ley 9 de 1979**, arts. 304 y 305 | Alimentos no aptos para consumo (4.2) | Texto consultado en el [normograma de la Cancillería](https://cancilleria.gov.co/sites/default/files/Normograma/docs/ley_0009_1979_pr006.htm) |
| Decreto 616 de 2006 | Leche y pasteurización | Citado por los documentos del equipo; no lo leí |
| **Res. 32209 de 2020 (contenido neto)** | **Regla de peso de los preempacados** | Leída en la [compilación del Invima](https://normograma.invima.gov.co/compilacion/docs/resolucion_superindustria_32209_2020.htm) (4.2). No verifiqué si tuvo cambios después |
| FSMA 204 (EE. UU.) | Trazabilidad para exportar | El caso la fija desde julio de 2028; no la verifiqué |

---

## 4. Catálogo de decisiones

### 4.1 Reglas generales y roles

1. **El MES calcula, avisa y puede frenar; las personas liberan.** Retener es automático porque es seguro y reversible. **Liberar, destruir, reprocesar o vender con descuento siempre lo decide una persona.**
2. El MES **nunca** cambia consignas ni mueve equipos.
3. Todo umbral es un **parámetro con versión**. Los que propongo son de arranque y se calibran con una línea base.
4. Si falta un dato, la respuesta es **«pendiente»**, no un supuesto silencioso.

**Roles** (tomados de la matriz de responsabilidades del equipo): Jefe de quesería (JQ) · Operador/quesero (OP) · Calidad (CA) · Mantenimiento (MT) · Costos (CO) · Ventas y planeación (VP) · Sistemas · Gerencia (GE). Esa matriz da a OP abrir y cerrar el lote y registrar paros, y **solo a Calidad** liberar o retener. Regla ya escrita: **un lote terminado queda retenido hasta que Calidad registra sus resultados**; en este documento eso es «pendiente de calidad».

En las tablas, «Pide al SCADA»: **✔** ya lo entrega · **✚ Sn** falta (lista en 5.3) · **—** no depende del SCADA.

### 4.2 CALIDAD: qué hacer con un lote

#### Estados del lote

```
EN PROCESO ─▶ PENDIENTE DE CALIDAD ─┬─▶ LIBERADO ─▶ despachable
                                    └─▶ RETENIDO ─┬─▶ LIBERADO CON CONCESIÓN (motivo y firma)
                                                  ├─▶ REPROCESO
                                                  ├─▶ VENTA CON DESCUENTO / OTRO DESTINO
                                                  └─▶ DESTRUIDO
```

**Sin tina no se libera (28-nov).** Un lote empacado no pasa a liberado ni a concesión, ni se despacha, si no está unido a un lote de tina: sin esa unión no tiene antecesores, así que la leche o un insumo bloqueado no lo frenaba. Lo hace cumplir la base (migración 021). Lo decidió el usuario, sin excepciones.

Una retención puede entrar **en cualquier momento**, incluso después de liberar (queja o resultado tardío). La disposición puede ser **por parte del lote** (por ejemplo, solo la ventana afectada), siempre que se pueda identificar qué piezas son. Los destinos permitidos para cada causa están más abajo; son una propuesta que **confirma Calidad**.

#### La regla de peso

La Resolución 32209 de 2020, para un contenido declarado de **500 g**, pide por lote (cumpliendo las tres):

| Condición | Valor para 500 g |
|---|---|
| El **promedio** real no es menor que lo declarado | ≥ 500 g |
| Pocas piezas con faltante mayor que la tolerancia T (3 % = 15 g) | no más de 2,5 % bajo **485 g** |
| Ninguna con faltante mayor que 2T | ninguna bajo **470 g** |

La norma se verifica por **muestreo** (por ejemplo, para un lote de 500 unidades, muestra de 81 y máximo 4 bajo 485 g). No soy abogado y no verifiqué cambios posteriores. Además, **exportar a EE. UU. tiene sus propias reglas de peso**, que no revisé.

Por eso el MES maneja **tres límites separados** y no uno.

**La regla que propongo** (me la delegaste). Recoge lo que querías: mínimo 500 g, con 5 g de tolerancia en la línea.

| Límite | Regla | Qué pasa si no se cumple |
|---|---|---|
| **De rechazo en línea** (cada pieza) | Se expulsa la que pese **menos de 495 g** (500 menos 5 g de tolerancia) | Va al flujo de rechazadas |
| **Del lote** (compromiso propio) | El **promedio** de las piezas aceptadas es de **500 g o más** | El lote queda **retenido** y decide Calidad |
| **Legal** (red de seguridad) | Además del promedio: no más de 2,5 % bajo 485 g y ninguna bajo 470 g | Retenido. Con la línea rechazando bajo 495 g, ninguna aceptada debería caer ahí: si pasa, **la inspección falló** |

- **Por qué el mínimo de 500 no es por pieza:** el peso siempre varía. Con los datos simulados (promedio 505 g, variación 7 g), rechazar toda pieza bajo 500 g botaría cerca del **24 %**, frente al 7,7 % con 495 g.
- **Coincide con el caso E10** que está en Git: la estación de peso expulsa lo que está por debajo del peso declarado menos la tolerancia, y Calidad verifica el contenido declarado de cada lote.
- **En las órdenes**, el MES manda `peso_minimo_g: 495`, igual que la línea. Si una orden lleva 500, el SCADA avisa que no coincide.
- **El peso objetivo** (a cuánto apuntar al moldear) **no se fija todavía:** depende de la variación real. Se calcula con los datos que entregue P1; los de hoy los inventa el simulador y son más dispersos o distintos de lo que dará el proyecto.
- Los tres números son **parámetros**: se cambian sin tocar el programa y queda registrado quién y cuándo.

**Falta confirmar con P1:** si el peso de la inspección es **neto** o **incluye el empaque**. El MES supondrá neto, con un campo de tara en cero para corregirlo. Si incluye empaque y no se resta, todo el análisis queda corrido.

#### Decisiones de calidad

| ID | Dato que llega | Decisión | Decide | Pide al SCADA |
|---|---|---|---|---|
| C-01 | Detección de metal (`rechazos_por_causa`) | La pieza expulsada: **destrucción**. **Retener** si falla la prueba del detector o del expulsor (desde la última prueba buena) o si no cuadran los conteos de rechazos; una detección expulsada deja alerta | MES retiene · CA dispone | ✔ conteo · ✚ S1 hora y lote · ✚ S9 verificaciones (mientras tanto se anotan en el MES) |
| C-02 | `aceptadas_bajo_limite_orden` > 0 o `especificaciones_sincronizadas: false` | **Retener** las órdenes de ese tramo: pasaron piezas que incumplen la especificación. En el turno C: **205** piezas | MES retiene · CA dispone | ✔ por turno · ✚ S2 por lote |
| C-03 | Límite de la orden distinto del de la línea (acuse `ACEPTADA_CON_AVISO`) | Corregir **antes** de producir: cambiar la orden o pedir a ingeniería el ajuste en P1 | MES avisa · JQ y CA | ✔ acuse (el SCADA no puede cambiar P1) |
| C-04 | Peso del lote: promedio, variación, % bajo cada límite | Verificar la regla de 4.2 (y la del cliente, si la orden pide algo más estricto); retener si no cumple | MES evalúa · CA dispone | ✚ S1/S2. Hoy solo hay estadística por turno y bloques de 30 min |
| C-05 | Tendencia del peso hacia el límite. En el turno C baja de 508,7 a 496,3 g y los rechazos por peso suben de 4 a 87 por bloque | Aviso para ajustar el corte del moldeo **durante** el turno. Disparo inicial: promedio reciente a menos de 1 desviación del límite, o 3 bloques seguidos bajando | MES avisa · OP ajusta · CA sigue | ✔ al cierre · ✚ **S1 en vivo** (sin esto el aviso llega tarde) |
| C-06 | Capacidad baja (Cpk). Simulado: 505 g y 7 g de variación → Cpk 0,48 y ~7,7 % bajo 495 g, **aunque el OEE pase de 90 %** | Abrir una mejora de proceso. Un OEE alto no significa calidad bien | CA + JQ | ✔ |
| C-07 | Pieza rechazada (bajo peso, metal, pedido del operador) | Asignar **destino** entre los permitidos para la causa y registrar kg y valor recuperado | CA | ✔ causas · ✚ S2 por lote |
| C-08 | Pasteurización bajo 72 °C o **hueco** en el registro | **Retener** partidas y lotes de la ventana; pedir fosfatasa si pasó leche bajo el límite | MES retiene · CA libera | — |
| C-09 | pH o elasticidad fuera de receta (Q2, Q3) | No autorizar el hilado; esperar o desviar | OP · CA | — |
| C-10 | Humedad, grasa o muestra fuera de especificación | Retener | CA | — |
| C-11 | Lote cerrado y sin resultados | Queda **pendiente**: no es despachable | MES | ✔ cierre |
| C-12 | `datos_turno_completos: false` | Cierre **provisional**: no aprobar el turno ni cerrar sus indicadores; pedir responsable y trabajadores | MES · JQ completa | ✔ |
| C-13 | `datos_de_ensayo: true` | **Excluir** de todo indicador, costo y lote | MES | ✔ (no cubre el simulador, N-03) |
| C-14 | Producción `sin_orden` | Dejar «pendiente de asignación»: asignar a un lote con evidencia o retener | JQ + CA | ✔ cantidad · ✚ S1 hora |
| C-15 | `excedente` (piezas sobre el lote) | Decidir a qué lote físico pertenecen | JQ | ✔ |
| C-16 | Rechazos concentrados en una partida de empaque o insumo | Bloquear la partida | CA | ✚ S1 (hora de cada rechazo) |
| C-17 | Queja o retiro con el lote impreso | Rastrear y bloquear lo que quede | CA · comité | — |
| C-18 | Orden `REEMPLAZADA`, `RETIRADA` o `CERRADA_INCOMPLETA` con lote a medias (en la demostración, B-Q1-0235 quedó con 648 buenas y 31 rechazadas) | El queso producido existe: crear su lote de material y pasarlo a calidad | MES · CA | ✔ |

#### Qué se puede hacer con cada rechazo

| Causa | Destinos que el MES permite | Lo que no permite |
|---|---|---|
| **Metal** | Destrucción, después de aislar la pieza y registrar qué se encontró | Venta, reempaque y reproceso |
| **Bajo peso** (rechazada en la línea) | **Hoy solo destrucción**, porque sale por el mismo lado que el metal. Cuando salga aparte: **reproceso** con aprobación de Calidad · venta **con su peso real** y bien rotulada · destrucción | Salir como pieza de 500 g |
| Pedido del operador | Queda retenida hasta que Calidad registre el motivo; luego, los destinos de esa causa | Destino sin motivo |
| Falla de pasteurización | Liberar solo con evidencia de que toda la leche cumplió; si no, destrucción | Reprocesar el queso |
| pH, humedad u otra especificación | Concesión firmada · reproceso · otro canal · destrucción | Liberar sin motivo ni firma |
| **Devuelto** por un cliente por defectos que afecten inocuidad y calidad, o **vencido** | Aislar, registrar y dar destino final distinto de alimento | **Reproceso, sin excepción** |

**Sobre el metal.** No encontré una norma que diga con esas palabras «botar la pieza». La Ley 9 de 1979 dice que un alimento **contaminado** no es apto para consumo humano y prohíbe tenerlo para consumo o venderlo (arts. 304 y 305), y la Resolución 2674 manda proteger el alimento de la contaminación por metales, por ejemplo con detectores (art. 18, num. 8). Por eso propongo que el MES la trate siempre como no apta. El detector puede dar falsas alarmas; aun así, en esta primera versión el MES **no ofrece** devolverla a la venta. Cambiarlo es decisión de Calidad. No soy abogado.

**Sobre el bajo peso: ¿se puede recuperar?**
- **En el diseño del equipo está la idea, no el proceso.** El caso E10 dice que Calidad decide reprocesar los rechazos. Buscando por palabras clave en los PDF, los README y el modelo financiero de Git, **no encontré** equipo, paso del proceso, balance de masa ni valor en el modelo financiero para hacerlo.
- **Norma:** los dos artículos de la Resolución 2674 que prohíben reprocesar hablan de productos **devueltos** a la empresa (por defectos que afecten inocuidad y calidad) o vencidos (art. 18, num. 11, y art. 28, num. 6). Según mi lectura (no es un concepto jurídico), una pieza expulsada en la línea no es ninguna de las dos cosas. En el texto que revisé de esa resolución solo encontré esas dos prohibiciones de reproceso, pero eso **no es una autorización**: debe cumplir las buenas prácticas y Calidad debe aprobar cómo se hace.
- **Por dónde empezaría:** devolver el **doble crema** al hilado del lote siguiente, porque ese paso usa calor. **No he comprobado** que baste para la inocuidad. Para el campesino no veo un paso natural; habría que validarlo aparte.
- **Condiciones mínimas que propongo** (las fija Calidad): sin salir de la cadena de frío, plazo máximo, quitar el empaque, porcentaje máximo en el lote que lo recibe y registro como una partida más de ese lote.
- **Cuánto hay en juego (simulado):** cerca de 84 piezas, unos 41 kg, por lote de campesino. Con un lote diario y 294 días son unas **12 toneladas al año**, del orden de **$235 M** a precio de distribuidor. No es ganancia recuperable completa: hay que restar empaque, trabajo y lo que pierda de valor. Con datos reales puede ser muy distinto.
- **Valor agregado para la planta:** el MES registra el destino y lo recuperado de cada rechazo. Con esos datos se decide si vale la pena montar el proceso.

#### Lo que el MES ya hace (fase 2, 25-nov)

El SCADA no dice a qué hora ni de qué lote fue cada problema. El MES retiene **lo que coincide en el tiempo** con él: puede retener de más. Cada motivo queda anotado una sola vez: lo que Calidad libera conociéndolo no vuelve a retenerse por lo mismo; un motivo nuevo, o el mismo con datos distintos, sí retiene.

| Regla programada | Qué retiene |
|---|---|
| C-01 conteo | Lo producido en un turno donde no coinciden los rechazos que cuenta el controlador y los que informa la inspección (tolerancia: parámetro, hoy 0) |
| C-01 prueba | Lo producido desde la última prueba buena del detector o del expulsor hasta la siguiente que pase |
| C-02 límite de la orden | Los lotes que coinciden con el rato en que la orden pedía un mínimo distinto del que aplicaba la línea |
| C-04 línea | Lo producido si la línea rechazaba por debajo de 495 g |
| C-04 promedio o legal | Solo cuando el histograma del turno **demuestra** que no se cumple. Si no se puede saber, no retiene |
| C-13 ensayo | Los turnos de ensayo no crean lotes ni retienen |

**Todavía no:** aviso en vivo de la deriva (C-05, necesita S1), los huecos en el registro de pasteurización (parte de C-08) y las muestras de laboratorio (C-10). Ya se hace en la fase 4: la pasteurización bajo el mínimo y el pH o la elasticidad fuera de receta retienen. Tampoco asignar la producción sin orden y el excedente (C-14 y C-15).

**Cómo quedó el metal (decidido el 25-nov).** La línea tiene un actuador que saca lo rechazado (visto en la simulación de NX; en el flujo de P1 es la señal `Reject_Req`). Por eso **una detección que se expulsa ya no retiene el turno**: el lote queda pendiente de calidad, con la alerta a la vista, y no se despacha sin que Calidad lo libere. La primera versión retenía con una sola detección; con los datos simulados retenía los 8 lotes, porque P1 inventa metal en el 1 % de las piezas.

- La falla de una prueba se anota en la pantalla «Pruebas del detector». La puede anotar cualquiera; que una prueba **pasó**, solo Calidad. Sin ninguna prueba buena anterior se retiene todo lo anterior.
- El expulsor pasa cuando la pieza de prueba **llega al depósito de rechazo**.
- **Devoluciones (28-nov, migración 023).** Cada una dice de qué despacho vuelve y cuántas piezas. Lo devuelto sigue contando como despachado (no vuelve a la venta) y ese despacho ya no se anula ni se corrige. **Lo que del lote siga en la planta queda retenido y Calidad decide** (lo decidió el usuario; antes cualquier devolución condenaba el lote entero). Nada de un lote con devolución vuelve a proceso, y usado como material de otro lo bloquea.
- **Sin pruebas que lo cubran no se libera ni se despacha (28-nov, migración 022).** Campesino y doble crema piden, del detector y del expulsor, que la última prueba hecha antes de empezar el lote haya pasado y tenga como mucho 7 h (parámetro `prueba_detector_vigencia_h`, **por confirmar**), y que no haya una falla posterior que lo alcance sin repetir con éxito. La hora de la prueba es obligatoria. Lo decidió el usuario después de ver que se podía liberar sin ninguna prueba y que una hora mal puesta dejaba sin retener un lote. No se comprueba que la hora escrita sea cierta ni se sabe de los ajustes del equipo. La mozzarella queda por fuera hasta saber si pasa por el detector.
- **Queda pendiente** retener por detecciones repetidas (el caso E9 parte de dos en diez minutos): P1 sí manda la hora de cada pieza, pero el registro del SCADA solo guarda la cantidad (S1).
- El criterio sobre una sola detección es una propuesta que **debe aprobar Calidad**. Las [guías de proveedores](https://www.mt.com/au/en/home/library/know-how/product-inspection/PI-Guides/metal-detection-guide/metal-detection-wiki.html) que consulté hablan de confirmar el rechazo y de depósitos con llave; no son normas.

**Un solo actuador.** Metal y bajo peso salen por el mismo lado (lo que se ve en la simulación de NX). Mientras sea así, **lo rechazado por bajo peso solo se puede destruir** (reproceso y venta por otro canal quedan cerrados en la base), y el simulador parte de 0 % de recuperación. Se abre cambiando el parámetro `metal_sale_separado`, cuando el metal salga aparte. Límite: el MES no puede saber qué piezas son las que alguien clasifica con otra causa.

**El peso por lote no existe todavía.** Del turno se saben el promedio de todas las piezas y un histograma; de ahí el MES saca un **intervalo** para las aceptadas. Y aunque el turno entero cumpla, si algún tramo promedió menos de 500 g el MES dice **«no se puede saber»** (pasa con el turno C: 2 tramos, el peor 496,3 g).

### 4.3 Calidad en plata: el peso

#### Las palancas

Lote de referencia Q1: 549 kg. Punto de partida **simulado**: promedio 505 g, variación (desviación estándar) 7 g, rechazo bajo 495 g. Diferencia **frente a hoy**, en **miles de pesos por lote**:

| Opción | Rechazo | Piezas que salen de 549 kg | Si de la rechazada se recupera **0 %** | **70 %** | **90 %** |
|---|---:|---:|---:|---:|---:|
| Hoy | 7,7 % | 1.087 | 0 | 0 | 0 |
| **A** · Subir el promedio a 523 g (Cpk 1,33) | ≈ 0 % | 1.050 | +461 | **−107** | **−269** |
| **B** · Bajar la variación a 2,5 g (Cpk 1,33), *sin contar lo que cuesta lograrlo* | ≈ 0 % | 1.087 | +811 | +243 | +81 |
| **C** · Límite de rechazo en 485 g y promedio 502,5 g | 0,6 % | 1.092 | +796 | +274 | +125 |
| **D** · Variación 2,5 g y promedio 502,5 g, límite 495 | 0,1 % | 1.092 | +848 | +290 | +130 |
| **E** · Solo bajar el promedio a 502,5 g | **14,2 %** | 1.092 | **−650** | **−160** | **−19** |

**Cómo leerla**

- **A frente a hoy:** el punto de equilibrio es recuperar el **57 %**. Por debajo, subir el promedio gana; por encima, pierde. Y subir a 523 g **regala unos 20 kg de queso** en 1.098 piezas (cada gramo de más por pieza ≈ $20.600 por lote a precio de venta menos empaque; ≈ $17.800 si se cuenta solo la leche).
- **Cpk 1,33 no es automáticamente lo más rentable.** Con variación de 7 g y 0 % de recuperación, el mejor promedio del cálculo es 513,3 g (Cpk 0,87).
- **B** es el máximo que valdría pagar, **por lote**, por reducir la variación (equipo, moldeo por peso, mantenimiento). Con un lote diario de Q1 y 294 días, va de unos **$24 M al año** (si se recupera 90 %) a **$238 M** (si se pierde todo). Esa amplitud muestra cuánto pesa el dato que falta.
- **C** es casi tan buena como D sin invertir, pero **cambia una regla de calidad**: deja pasar piezas de 485 a 495 g. En el cálculo, lo que quedaría para vender cumple las tres condiciones colombianas, pero puede chocar con «peso ≥ declarado», con la cadena o con la exportación. **Solo Calidad y Gerencia pueden decidirlo.** La regla propuesta en 4.2 mantiene 495 g.
- **E** es lo que pasa si se persigue la meta de sobrepeso de 0,5 % **sin** tocar variación ni límite (H3).
- Para comparar: la leche, los insumos y el empaque de un lote Q1 cuestan cerca de $9,3 M y el queso vale $10,7 M a precio de distribuidor. Perder del todo 80 piezas (≈ $0,8 M) es **más de la mitad** de esa diferencia, antes de mano de obra, energía y de contar la crema.

**Supuestos** (todos cambiables en el MES): peso con distribución normal y proceso estable; $19.500/kg de campesino a distribuidor; empaque = 4 % del precio; todas las piezas buenas se venden al mismo precio pesen lo que pesen; «recuperación» = parte del precio que se rescata de una rechazada, **ya descontado** lo que cueste rescatarla; no incluye el costo de la mejora ni la crema. El cálculo está en `analisis/analisis_lotes_peso.py`.

El reporte en PDF del SCADA ya sugiere «subir el peso medio… o reducir la dispersión», sin decir cuánto cuesta cada vía. **Ponerle ese costo es trabajo del MES.**

**El proceso del turno C no es estable** (el peso deriva), así que ahí el Cpk y estos porcentajes no sirven para predecir: **primero se corrige la deriva.** El «peso objetivo» de 530,2 g que sugiere ese informe no debe convertirse en consigna.

#### Orden de decisión que propongo

| Paso | Qué | Quién |
|---|---|---|
| 1 | Confirmar la regla propuesta en 4.2 y si el peso es neto | CA + GE |
| 2 | Confirmar los destinos de 4.2 y **medir** cuánto se recupera | CA + CO |
| 3 | ¿El proceso es estable? Si no, corregir la deriva | CA + JQ |
| 4 | Reducir la variación; comparar su costo con la fila B | JQ + MT + CO |
| 5 | Revisar el límite interno (C) | CA + GE |
| 6 | Subir el promedio solo si la recuperación es baja y como medida temporal | CA + GE |
| 7 | Registrar la decisión con su fecha y medir si funcionó | MES |

| ID | Dato que llega | Decisión | Decide | Pide al SCADA |
|---|---|---|---|---|
| C-19 | Peso por lote + destino de rechazadas + precios | El MES muestra las opciones **en plata**; nunca cambia el peso objetivo por su cuenta | MES recomienda · CA y GE deciden · ingeniería ajusta moldeo o P1 | ✚ S2 |
| C-20 | Peso objetivo o límite aprobado cambia | Nueva versión de especificación; sale en las órdenes siguientes | CA aprueba | ✔ la orden lleva `peso_minimo_g` y `peso_objetivo_g` (P1 se ajusta aparte) |

### 4.4 DURACIÓN: por qué lotes iguales tardan distinto

#### Dos preguntas, dos niveles

**Nivel 1 · El lote completo, de la leche al despacho.** En el VSM de hoy, un lote de campesino pasa unas **59 horas** entre leche en silo y producto despachado, y solo **11,3 h** son de proceso. Para saber por qué un lote tardó más que otro hay que medir **inicio y fin de cada fase y de cada espera**:

| Tramo | Estándar de partida (VSM y recetas) | Causas que el MES debe poder registrar |
|---|---|---|
| Leche en silo | hasta 24 h máximo | cola de tina, pasteurizador ocupado |
| Tina | Q1 250 min · Q2 y Q3 150 min | coagulación (30–40 min según la leche), corte esperando confirmación, vapor |
| Prensa y desmolde (Q1) | 80 min + 20 min | personal, moldes |
| Oreo (Q1) | 2–4 h, hasta centro < 10 °C | carga de la cámara, temperatura |
| Acidificación | Q2 2,5 h · Q3 3,5 h, **fin por pH** | cultivo, leche, temperatura |
| Hilado | a mano 51 s/kg · hiladora 12 s/kg | **hiladora compartida** Q2/Q3, limpieza entre quesos |
| Enfriamiento y salmuera | Q2 6 h · Q3 1 h + 6–8 h | frío |
| Espera de empaque | variable | **termoformadora compartida** Q1/Q2, cambio de producto |
| Empaque | ver nivel 2 | paros, velocidad |

Los estándares son de diseño o estimados; la línea base de la planta debe reemplazarlos. Parte de la variación es **normal y necesaria** (la cuajada está lista cuando el pH lo dice): el MES debe separar **espera que pide el producto** de **espera evitable**.

**Nivel 2 · El empaque en E16.** Cuentas que siempre deben cuadrar:

```
duración del lote = tiempo ideal          (piezas procesadas × ciclo ideal)
                  + línea parada          (paro programado / paro no programado / sin programa)
                  + marcha lenta          (tiempo en marcha − tiempo ideal)
                  + sin datos             (huecos: se muestran, no se reparten)
```

La duración va del **inicio al fin del lote**, no al cierre de la orden.

#### Resultado con tus registros simulados

Lo calculé con la línea de tiempo de los registros de turno (ciclo ideal 6,0 s):

| Lote | Producto y piezas | Total | Ideal | Línea parada | Marcha lenta | Sin datos |
|---|---|---:|---:|---:|---:|---:|
| B-Q1-0231 (demo A) | Q1 · 1.098 | 1 h 58 min | 109,8 min | 2,2 min | 6,1 min | 0 |
| B-Q1-0241 (día típico) | Q1 · 1.098 | 2 h 17 min | 109,8 min | 9,0 min | 18,4 min | 5 s |
| B-Q1-0233 (demo B) | Q1 · 1.098 | 2 h 41 min | 109,8 min | **41,5 min** (falla 25, detenida 15,5, sin comunicación 1) | 9,5 min | 0 |
| B-Q2-0112 (día típico) | Q2 · 819 | 1 h 56 min | 81,9 min | 20,2 min (falla 14, detenida 6,2) | 13,6 min | 0 |

**Lo que enseña:** tres lotes con la **misma cantidad de quesos** van de 1 h 58 a 2 h 41. Entre el primero y el tercero la diferencia (43 min) es sobre todo **línea parada** (39 min). Entre el primero y el segundo (19 min) es sobre todo **marcha lenta** (12 min). **La misma demora puede pedir arreglos distintos.**

**Ojo con dos ideas intuitivas que aquí no aplican:**
- **Los rechazos no alargan el lote** tal como lo cuenta el SCADA, porque el lote termina al **procesar** sus piezas, buenas o no. Lo que hacen es dar menos piezas buenas, y eso obliga a producir otro lote o a quedar corto. (Una **toma fallida** del robot sí gasta tiempo.)
- **Un relevo de turno no alarga el lote** si la línea sigue. Solo lo parte en dos informes; el MES lo vuelve a unir por el identificador del lote.

#### Qué se puede explicar hoy y qué no

| Pista | ¿Se puede hoy? | Qué falta |
|---|---|---|
| Paros no programados | **Parcial:** equipo, estado y duración | **Causa** (atasco, falla, falta de queso, cuarentena) → ✚ S3 |
| Paros programados | **Sí:** tipo, origen, inicio, fin, si se pasó | — |
| Sin programa | **Sí** | — |
| Marcha lenta | **Solo el total, por resta** (las tomas fallidas llegan sumadas por turno, no por lote) | ¿Esperando queso? ¿robot lento? ¿tomas fallidas? ¿microparadas? → ✚ S5 |
| Rechazos | Por lote, el total; la causa solo por turno | ✚ S2 |
| Cortes entre turnos | **Sí**, por identificador | — |
| Turnos con muchos cambios | **Riesgo:** el registro trae solo los **últimos 60 tramos** de cada fila de la línea de tiempo y los **20 paros más largos** | ✚ S4 |

Si faltan tramos, el MES **no reparte** el hueco: lo muestra como «sin datos».

#### Lo que el MES ya hace (fase 3, 25-nov)

La pestaña «Tiempos» reparte la duración de cada lote terminado en tiempo ideal, paro no programado, paro programado, parada sin orden, marcha lenta y sin datos. La suma es exacta, y lo que no se sabe se queda en «sin datos». Marca el lote que supera en más de 15 % la mediana de los de su producto y tamaño (con menos de tres no dice qué es típico), lo compara parte por parte con otro lote igual, y guarda la causa de cada paro y la explicación del lote sin borrar las anteriores.

**Todavía no:** por qué fue lenta la línea (S5), la proyección en vivo (S1) y cambiar un tiempo estándar con aprobación (T-08). La vista de la reunión diaria (F-29) llegó después: es la página «Hoy».
**Ojo con la meta de causas:** un mismo paro de la línea llega como un paro de la banda y otro del robot, y se clasifican por separado (en «Hoy» ese tiempo no se suma dos veces).

#### Lo que el MES ya hace (fase 4, primera parte, 25-nov): el nivel 1 para el campesino

Un lote de campesino se sigue desde que llega la leche hasta que se despacha. Las pestañas son «Leche y tina» y «Rastreo y despacho». Como no encontré sensores conectables en esas etapas, todo se escribe a mano o se simula, y lo simulado queda marcado.

| Momento | Qué se anota | Qué hace el MES solo |
|---|---|---|
| Llega la leche | Ruta, litros, temperatura, acidez, densidad, grasa, proteína, alcohol, antibióticos, adulteración | La retiene si llega a más de 6 °C, si la acidez o la densidad se salen de rango o si falla una prueba |
| Insumos | Cultivo, cloruro de calcio, cuajo: lote del proveedor y vencimiento | No deja usar uno vencido o retenido |
| Lote de tina | Litros por partida de leche, partidas de insumos, temperatura y segundos de pasteurización | Exige la receta aprobada por Calidad y no deja cargar leche retenida ni más de la que queda. Retiene el lote si la pasteurización queda bajo 72 °C o 15 s, o si la leche llevaba más de 24 h |
| Pasos | Inicio y fin de cada paso | Los pide en orden, uno a la vez y sin horas hacia atrás |
| Queso y empaque | Kilos, humedad y a qué lote empacado pasó | Une la leche con el lote que contó el SCADA |
| Despacho | Cliente, remisión, piezas | La base rechaza lo que no esté liberado, esté vencido o venga de algo retenido |

**Los pasos de la receta** (verificar la tina, cargar la leche, ajustar temperatura, dosificar, coagular y cortar, lavar y salar, moldear y prensar, desmoldar, orear) **los armé yo**: salen de la tabla general de fases de la quesería (README 6.5, que tiene siete, y la de acidificar e hilar no aplica al campesino) y de las etapas del proceso. **Calidad debe revisarlos antes de aprobar la receta**, porque aprobada ya no se cambia. Solo tienen tiempo de referencia coagular y cortar (35 min), moldear y prensar (80), desmoldar (20) y orear (180).

**Los tres criterios de la fase**, probados con datos simulados: del queso empacado a la leche responde en menos de un segundo; un lote retenido, o hecho con algo retenido, no se despacha; y el recorrido no deja huecos, así que sus tramos suman el total. Lo que no tiene horas anotadas aparece como espera. El silo y la pasteurización salen juntos en un solo tramo si no se anota cuándo salió la leche del silo.

**Corregir un dato mal escrito** se hace en «Rastreo y despacho»: se escoge la partida o el lote, qué quedó mal, lo que debe decir y por qué. Nada se borra: queda lo de antes, quién lo cambió y cuándo, y se ve al rastrear cualquier eslabón de la cadena.

| Qué se corrige | Quién |
|---|---|
| Controles de la leche, pasteurización y vencimiento de un insumo | Solo Calidad |
| De qué está hecho un lote: quitar una partida, anotar la que faltó, cambiar litros usados o deshacer la unión con el empaque | Solo Calidad |
| Ruta o lote del proveedor, cantidad recibida, horas, pasos, kilos y humedad del queso | Calidad o la jefatura |
| Datos de un despacho, o anular uno que no salió | Calidad o la jefatura |

Estas reglas las decidí yo y **falta que Calidad las apruebe**. La base de datos las hace cumplir:
- **Corregir nunca levanta una retención.** Si el dato corregido ya cumple, el lote sigue retenido hasta que Calidad lo libere.
- Si el dato corregido deja de cumplir, el MES retiene. Un motivo que ya existía no vuelve a retener lo que Calidad liberó.
- **Quitar una partida no destraba nada solo:** lo que estaba liberado vuelve a retenido, y si lo que se quita tenía algo retenido, el lote que lo recibía queda retenido.
- Si de verdad entró leche retenida o un insumo vencido, se puede anotar, y el lote queda bloqueado.
- Un despacho ya anotado se puede corregir aunque el lote se haya retenido después, para que no se pierda a quién se le entregó. Subir las piezas es despachar más y exige que siga liberado.

**Doble crema y mozzarella** (mismo recorrido, con sus diferencias). Ingredientes, rutas y condiciones salen del README que está en Git (6.2 a 6.5).

| | Campesino (Q1) | Doble crema (Q2) | Mozzarella (Q3) |
|---|---|---|---|
| Tina | TQ-301 | TQ-302 | TQ-303 |
| Al abrir el lote | Cultivo mesófilo, cloruro de calcio y cuajo | Cultivo mesófilo y cuajo | Cultivo termófilo, cloruro de calcio y cuajo |
| Después de coagular y cortar | Lavar y salar, moldear y prensar, desmoldar, orear | Acidificar, hilar y agregar crema, enfriar | Acidificar, hilar y moldear, enfriar en agua, salmuera |
| Empaque | E16, lo cuenta el SCADA | E16, lo cuenta el SCADA | **E17, se anota en el MES** |

- **Acidificación:** se pueden anotar varias muestras de pH y elasticidad. No se puede terminar el paso sin ninguna. Si la última queda fuera de 5,1 a 5,3 o la elasticidad no es satisfactoria, el lote queda retenido.
- **Crema del doble crema:** entra en el hilado, no al abrir la tina. Sin anotarla no se termina el paso, y se descuenta lo usado.
- **Mozzarella:** el SCADA solo cuenta la termoformadora, así que el empaque en E17 se anota a mano (piezas y horas) al terminar todos los pasos. Eso crea el lote empacado, pendiente de Calidad. No tiene retenciones por peso ni por metal, porque no llegan datos de esa línea y no se ha revisado su regla de peso.
- **Los pasos también los armé yo** para estas dos recetas: Calidad debe revisarlos antes de aprobarlas. Tienen tiempo de referencia acidificar (150 min en doble crema y 210 en mozzarella), enfriar (360), enfriar en agua (60) y salmuera (420, la mitad del rango de 6 a 8 h). En el doble crema, coagular y cortar usa 35 min.
- Lo del hilado también se puede corregir: las muestras y la crema solo Calidad; las piezas y horas de E17, Calidad o la jefatura, sin bajar de lo ya despachado.

**Vencimiento, limpieza, silo y rendimiento** (25-nov):
- **Vencimiento:** cada lote empacado queda con el día en que empezó a empacarse más la vida útil: **15 días** el campesino y **30** el doble crema y la mozzarella. Son el **mínimo** de los rangos del desglose del proceso (15 a 20, y 30 a 45) y **falta que Calidad los confirme**. La base no deja despachar un lote vencido ni sin fecha. El despacho se ordena por vencimiento y señala cuál sale primero de cada queso; es una guía, no un bloqueo.
- **Limpieza de la tina (CIP):** no se puede terminar «Verificar la tina» sin una limpieza conforme empezada después del último uso, y una limpieza no sirve para dos lotes. Una limpieza mal anotada no se corrige: se anota otra. No se revisa si la limpieza vence con las horas.
- **Tina ocupada (28-nov):** tampoco se puede terminar «Verificar la tina» si otro lote la tiene. La toma el lote que termina ese paso y la suelta al anotar el corte (el paso «Coagular…»), o si Calidad lo destruye. Abrir un lote sigue permitido y avisa. **Falta que la planta confirme** que queda libre justo al corte.
- **Silo:** se puede anotar cuándo salió la leche a pasteurizar. Entonces el recorrido separa la espera en silo de la pasteurización, y las 24 h se cuentan hasta esa hora. Sin el dato, salen juntas.
- **Rendimiento:** kilos de queso por cada 100 L y, si están la grasa y la proteína de la leche **en la tina** (ya ajustada) y la humedad, la comparación con Van Slyke (4.8). La alerta usa una **banda de prueba de 90 a 110 %** y no retiene. En el doble crema no se compara, porque la crema del hilado no entra en la fórmula.

**Consumos y condiciones de cada paso** (25-nov):
- **Consumos:** al abrir el lote se anota cuánto se usó de cada partida, y se descuenta. La crema se anota en el hilado y la sal en el salado. La tarjeta del lote compara con la dosis de la receta y señala en rojo una diferencia de más del 10 %. No retiene, porque las dosis son la base de formulación del proyecto. La sal no tiene dosis fija (va según la cuajada).
- **Receta versión 4:** las condiciones cambian lo que la receta exige, así que van en una versión nueva, en borrador. La 3 no cambia: los lotes salen con ella hasta que Calidad apruebe la 4, y cada lote conserva la suya.

| Paso | Campesino | Doble crema | Mozzarella |
|---|---|---|---|
| Ajustar temperatura | leche 34–35 °C | leche 32–34 °C | leche 35–37 °C |
| Coagular y cortar | firmeza; corte 1,5–2 cm | acidez 0,20–0,22 %; firmeza | firmeza; cocción 38–40 °C |
| Salado o hilado | sal | agua 75–80 °C; masa (solo se anota); sal | agua 75–80 °C; masa (solo se anota) |
| Frío y salmuera | oreo 4–6 °C; centro menor de 10 °C | enfriar 4–6 °C | agua 4–8 °C; salmuera 18–20 % |

- Sin las medidas, la firmeza o la sal **no se termina el paso**. Si se termina con una medida **fuera de rango**, se anota y el lote **queda retenido**; la pantalla lo avisa antes. Esta regla de retener en todas la decidí yo: **la confirma Calidad**.
- Los valores salen del README (6.4). La **acidez del doble crema la puse en «coagular y cortar»**: el README dice «cultivo hasta acidez 0,20–0,22 %» sin nombrar el paso.
- No se revisan las duraciones: el recorrido las muestra frente a la referencia. Una medida mal escrita la corrige Calidad.

**Silos, cámaras, limpieza, suero y orden** (25-nov):
- **Silos:** dos, de 15.000 L (desglose 1.2.2). Cada partida de leche entra completa a un silo, al recibirla o después. Si no pasó los controles, el MES **no la anota en el silo**; si de verdad entró, se puede anotar, y nada de lo que haya en ese silo se puede usar.
- **La leche se mezcla en el silo.** Al abrir un lote se dice cuántos litros salen de cada silo, y el MES los **reparte entre las partidas que había**, según cuánto quedaba de cada una. Así, rastrear una ruta llega a todos los quesos que pudieron recibirla. Es el supuesto de mezcla completa: **lo confirma Calidad**.
- **Lavar un silo lo vacía en las cuentas.** Si según lo anotado quedaba leche, el MES lo dice, para que no se pierda sin explicación.
- **Temperatura del silo:** máximo 4 °C. Si se pasa, **quedan retenidos los lotes de tina que saquen esa leche**, también los que ya se habían sacado después de esa hora. La partida no se retiene, para no bloquear lo que salió antes.
- **Cámaras:** dos, de 2 a 4 °C (desglose 6.1.1). Cada lote empacado se guarda en una. Una temperatura fuera de rango **retiene los lotes que estaban dentro**, también los liberados. Guardar un lote con una hora pasada le aplica las temperaturas anotadas desde entonces. En cada cámara, lo que vence antes sale arriba. No es obligatorio anotar la cámara para despachar.
- **Una sola lectura fuera de rango retiene**, sin mirar cuánto duró. Es lo prudente con lecturas a mano; **la regla la confirma Calidad**. El registro continuo que pide el desglose no existe en el prototipo.
- **Limpieza (CIP):** además de las tinas, se anota en los silos, el pasteurizador, las dos mesas de acidificación y la hiladora, y se ve si se usaron después. Solo las tinas impiden avanzar, porque los documentos no dicen cada cuánto lavar lo demás.
- **Pasteurización:** además de la temperatura y los segundos, se puede anotar cuándo salió la leche del silo y cuándo terminó. No hay registro cada 5 s ni posición de la válvula de desvío.
- **Suero:** después de cortar se anotan los kilos, su destino (nunca el drenaje) y su análisis, que puede llegar después. El MES calcula cuánta **grasa y proteína de la leche** se fueron (la parte de F-14 que faltaba). No hay banda ni alerta, porque no hay línea base.
- **La orden de cada lote de tina** es la del lote que contó el SCADA al empacarlo: no se escribe dos veces. Al lado se muestran las piezas programadas, las contadas y las que daba, como máximo, el queso que salió. La mozzarella no tiene orden del SCADA. **Asignar la orden antes de empacar llega con la fase 5**, cuando el MES cree las órdenes.
- Se puede corregir el silo de una partida (si todavía no se ha sacado leche de ella) y la cámara de un lote. Una temperatura mal escrita no se borra: se anota otra, y Calidad libera lo retenido explicando por qué.
- Los códigos SILO-1, SILO-2, CAMARA-1 y CAMARA-2 los puse yo: los documentos no los dan.

#### Lo escrito en papel (26-nov, N-13, migración 016)

Cuando no se puede anotar en el momento, se anota en un formato numerado y después se pasa. Las reglas son supuestos de diseño, propuestos con apoyo de IA; **las que tocan calidad las debe confirmar Calidad.**

- **No hay formularios aparte.** En «Producción → Hojas de papel» se abre la hoja (número, por qué hubo papel y quién la llenó a mano) y cada dato se anota en su pantalla de siempre, con sus mismas validaciones. Mientras tanto, una franja fija abajo lo recuerda.
- **La hora es obligatoria** y no puede estar en el futuro: es la que dice la hoja. «Vacío = ahora» no vale.
- **La marca la pone la base** en cada registro guardado: hoja, qué se estaba anotando, quién lo pasó, cuándo y la hora de la hoja. El usuario del MES solo puede leerla; ni las hojas ni las marcas se cambian o se borran. Si la hoja no vale, no se guarda nada.
- **Qué se puede pasar:** leche, insumos, silos, lote de tina y sus pasos, muestras, crema y sal, queso, suero, empaque en E17 y su unión, limpiezas, temperaturas, cámaras, despachos y pruebas del detector. **No:** decisiones de calidad, devoluciones, destinos, aprobaciones, correcciones, causas de paro, acciones ni pedidos al SCADA; eso se hace en el momento y no queda marcado.
- **Plazo de 24 h** (parámetro `papel_carga_max_h`). Pasado el plazo **se carga igual y queda como tarde**: rechazarlo haría perder el dato.
- **El papel no se salta ninguna regla:** retiene y bloquea lo mismo. Consecuencia que hay que tener presente: si el papel dice algo que el MES no permite (usar algo que hoy está retenido, o despachar sin liberar), **no se puede cargar**, aunque haya pasado. Eso es una desviación que debe ver Calidad, y todavía no hay pantalla para registrarla.
- **Dónde se ve:** la lista de hojas con lo que llegó tarde; en la ficha del lote en Calidad (también lo que llegó en papel a **aquello de lo que salió**), antes de decidir; en el rastreo, y en las pruebas del detector. Las temperaturas y limpiezas son de un equipo, no de un lote: se ven en la hoja, no en la ficha del lote.
- La columna `en_papel` de los pasos, que venía de la versión 1, **no se usa**: solo cubría los pasos y chocaba con el motivo de las correcciones.
- **No hace:** imprimir el formato numerado en blanco.

**Todavía no:**
- Registrar una desviación cuando el papel dice algo que el MES no permite anotar.
- Corregir pruebas del detector, destinos de rechazos y la receta aprobada.
- Pasar un despacho a otro lote que Calidad no haya liberado: sería un incidente y no hay cómo registrarlo.
- Repartir una partida de leche entre dos silos o pasarla de uno a otro, y comprobar que la cámara esté anotada antes de despachar.
- El agua de lavado y de hilado, y la sal de la salmuera.
- La estandarización de la grasa antes de la tina, y las medidas tomadas solas por instrumentos.
- Cajas y despacho por caja (opcional, fase 7).

#### Decisiones de duración

| ID | Dato que llega | Decisión | Decide | Pide al SCADA |
|---|---|---|---|---|
| T-01 | Lote cerrado: inicio, fin, piezas, ciclo ideal, línea de tiempo | Calcular las cuatro partes y compararlas con lotes del mismo producto y tamaño | MES | ✔ · ✚ S4 |
| T-02 | Lote fuera de lo normal (inicial: 15 % sobre la mediana; luego, límites de la línea base) | Pedir causa **ese turno** | MES pide · OP/JQ responden | ✚ S3 |
| T-03 | Predomina paro por falla o se repite una causa | Orden de revisión; priorizar | MT | ✚ S3 |
| T-04 | Predomina paro programado que se excede | Revisar CIP, cambio o descanso | JQ | ✔ |
| T-05 | Predomina marcha lenta | Revisar alimentación de queso, robot y película | JQ + MT | ✚ S5 |
| T-06 | Espera entre fases (oreo, hiladora, termoformadora ocupada) | Cambiar la secuencia del día | JQ | — |
| T-07 | Duración real frente a ventana de la orden; proyección de fin | Avisar atraso; decidir esperar, reordenar o avisar al cliente | JQ · VP | ✔ al cierre · ✚ S1 en vivo |
| T-08 | Duración típica medida | Ajustar el tiempo estándar **con aprobación**, no automáticamente | JQ + ingeniería | — |

#### Historial de informes de turno (26-nov)

Pedido: que cada informe de turno quede en el MES. La pestaña «Informes de turno» lista **todos los que el MES ha recibido** y abre cada uno: responsable y observaciones, OEE y producción, órdenes (lo hecho **en ese turno**), paros con la causa anotada en el MES, peso, alarmas y, si el registro las trae, qué hacer ante cada una; los lotes del turno con su calidad y por qué se retuvieron; y **las versiones recibidas** con lo que cambió entre ellas. Lo que el registro no trae sale «sin dato», no cero. Los registros antiguos del SCADA no dicen si el turno estaba completo: no se dan por completos.

El historial vive en la base del MES, que ya guardaba cada registro sin borrar ni duplicar. Se comprobó con los 8 turnos y las 6 órdenes que el SCADA tiene archivados (simulados): el MES los acepta sin cambios.

**Llegan solos, con su PDF** (26-nov): el MES revisa cada 10 s la carpeta `informes` del SCADA, **solo para leer**. Trae los registros nuevos y guarda en su base una **copia del PDF** que genera el SCADA, que ya no se puede cambiar ni borrar. Como el SCADA archiva ahí todos, también llegan los cierres que ocurrieron con el MES apagado. Un PDF a medio escribir espera, y no abre ningún otro archivo.
- Solo en la **base de pruebas** y marcado como SIMULADO. A la base real no se le trae nada así.
- **Solo funciona si el MES puede leer esa carpeta** (hoy, en el mismo computador). Para equipos separados queda la conexión por el broker (fase 5): el broker retiene solo el último cierre y no encontré que el SCADA reenvíe los no acusados. Además, su simulador de práctica acusa recibo de todo, así que un «con acuse» no prueba que un MES real lo recibiera.
- El PDF llega al navegador por la sesión de quien lo pide; no queda publicado en ninguna dirección.

#### Aprobar el turno y avisos por correo (26-nov)

**Aprobar el turno (F-19).** En el detalle de cada informe hay una revisión: si el cierre está completo, si hay paros largos sin causa y qué lotes del turno no ha liberado Calidad. Lo aprueba **el jefe de quesería** y queda firmado con su nombre y la hora.
- Se aprueba **una versión** del informe. Si llega otra, hay que revisarla y aprobarla aparte; la firma anterior no se borra. Si llega mientras se mira, la pantalla pide confirmar que se revisó.
- No se aprueba un cierre **provisional** (C-12) ni un turno de **ensayo**. La base repite esas reglas, además de quién firma y qué versión.
- Con paros de más del mínimo **sin causa**, la observación es obligatoria (al menos 10 letras). Aprobar el turno **no libera lotes**. **Estas dos reglas las decidí yo.**

**Avisos por correo.** Cada aviso es un pedido a un cargo, y queda atendido **por lo que pasa de verdad en el MES**, no porque alguien lo marque.

| Aviso | Para | Cuándo sale | Queda atendido cuando |
|---|---|---|---|
| Aprobar el turno (lleva el PDF; si es provisional, pide completarlo) | Jefe de quesería | Llega un turno cerrado en las últimas 24 h | Se aprueba la versión vigente |
| Decidir sobre retenidos (juntos en un solo correo, con la razón de cada uno) | Calidad | Hay retenciones nuevas de las últimas 24 h que no hizo Calidad | Calidad anota una decisión de cada uno |

- **El envío está apagado.** Cada aviso queda en la bandeja, la carpeta `salida_correo`, como un archivo `.eml`, y en la página «Avisos y correos». Para enviar por Gmail se llena `config/correo.local.json` (ver `config/correo.ejemplo.json`) con `"enviar": true`.
- **Antes de encenderlo hay que apagar el correo del SCADA,** o llegan dos por turno. El cambio en el SCADA espera al 30 de noviembre o después.
- Cada correo se envía **una sola vez**. Si falla, queda anotado y la copia sigue en la bandeja: no se reintenta solo.
- Lo de hace más de 24 h no se avisa, para que la primera vez no salga la historia completa. El correo del turno espera hasta 2 minutos a que llegue su PDF.
- En la base de pruebas, el asunto dice **[SIMULADO]**. El enlace al MES solo sirve en el computador donde está abierto.
- **Todavía no:** el correo con el resumen del día ni el mensual a gerencia.


#### Informe del mes para el negocio (26-nov)

Pedido: que no sea el informe del SCADA repetido, sino la **traducción de lo que pasa en planta a lo que necesita el negocio**: sumar los informes de cada día, contar las decisiones tomadas con esos datos y decir qué tendría que hacer el ERP. Está en «Informes → Informe del mes» (`src/mes_negocio.js`).

**Cuentas** (decisión del usuario): el día **suma** sus turnos y el mes suma sus días; **no se promedian porcentajes** (un turno de 2 h al 90 % y otro de 10 min al 40 % dan 86 %, no 65 %). Además se muestra el **día típico**: el promedio por día con informes de lo que se cuenta (piezas y paro), con el mejor y el peor día.

**Turnos esperados:** 2 al día de lunes a sábado, de máximo 7 h. Salen de `docs/Cumplimiento_ISA.md` del SCADA («2 turnos = ventana de 14 h; 42 h semanales, Ley 2101 de 2021») y del modelo financiero («lunes a sábado, dos turnos»). La ley limita la **semana** a 42 h; las 7 h por turno salen de repartirlas en 6 días. No se leyeron los PDF del enunciado. Quedan como parámetros que se pueden cambiar.

| Sección | Qué responde al negocio |
|---|---|
| El mes en una mirada | Cuánto hay para vender, cuánto está detenido, órdenes completas, pérdida estimada y qué tan completo está el dato |
| Lo que el ERP tendría que hacer | Tareas por área (Inventario, Ventas, Compras, Costos, Mantenimiento, Talento humano, Calidad, Datos) que salen de reglas fijas. **El MES no las ejecuta** |
| ¿Cumplimos? | Cada orden frente a su meta en **piezas buenas** (el SCADA la completa al procesar la meta). Las reemplazadas o retiradas no cuentan |
| ¿Qué se puede vender? | Lo empacado en el mes según su estado de hoy, despachos y devoluciones, y lo disponible que **vence pronto** |
| Plata que se perdió | Rechazos, sobrepeso regalado (rango), lotes destruidos o desviados y leche rechazada, menos lo recuperado |
| Materia prima | Leche, rendimiento por queso, grasa y proteína en el suero e insumos con **para cuántos días de producción alcanzan** |
| Decisiones | Retenciones automáticas por regla, decisiones de Calidad y cuánto esperó lo retenido, turnos aprobados, paros con causa, acciones, avisos y correcciones |
| La operación, en corto | OEE del mes, día típico, tendencia y causas de paro |

- **Plata:** solo la ven Calidad, Costos, la jefatura y la gerencia (también en los archivos y en el PDF). Es una **estimación de gestión** con los precios del MES (`mes.tarifa`, 4.7); el costo contable es del ERP. Los paros no se valoran: solo cuestan si había comprador.
- **Dos cuándos distintos:** la producción y las órdenes van por el día del turno en hora de planta; las decisiones, por la fecha en que se tomaron. Las existencias y el estado de los lotes son los **de hoy**, aunque se mire un mes anterior.
- **Reglas que decidí yo** y conviene confirmar: señalar para reponer un insumo que alcance para menos de 15 días de producción y señalar lo que vence en 7 días o menos.
- **Archivo para el ERP** (decisión del usuario: Excel y JSON): tablas CSV en formato de Excel en español, protegidas contra fórmulas escondidas, y un JSON ordenado por temas, **inspirado** en ISA-95 (hecho antes de leerla; no se afirma que la cumpla).
- **El documento en PDF** (26-nov): «Preparar el informe en PDF» arma un documento A4 aparte, con la misma presentación que el reporte de turno del SCADA: código `LF-MES-IM-AAAAMM` y revisión, ficha, un renglón de avisos (cifras simuladas, mes en curso, datos incompletos), diez secciones numeradas con gráficas (la primera como la del reporte de turno: titular, tabla de indicadores con su referencia y **observaciones** en frases con sus cifras; no tarjetas), «Página X de Y», observaciones y firmas (`src/documento_mes.js`). No es la página mandada a la impresora. Lo convierte el Edge o Chrome del equipo, sin ventana (`src/pdf.js`), y llega por la sesión de quien lo pide: no queda publicado ni guardado. Quien no ve la plata recibe un PDF sin cifras en pesos. Se revisó página por página con datos simulados; **no se ha probado en una impresora**.
- **Cerrar el mes** (26-nov, migración 019, `src/cierre.js`). El informe se calcula cada vez; al cerrar, el MES **guarda en la base el PDF y los archivos para el ERP de ese momento** (`mes.cierre_mes`), que no se pueden cambiar ni borrar.
  - Antes de cerrar muestra **lo que queda sin resolver** (turnos que no llegaron o sin aprobar, cierres provisionales, paros sin causa, retenidos sin decidir, lotes sin visto bueno, órdenes abiertas). No impide cerrar, pero **hay que escribir por qué**.
  - Se cierra **lo que se estaba mirando**: si las cifras cambian entre la revisión y la confirmación, no se cierra. Si el PDF no se puede armar, tampoco.
  - Un error se corrige **cerrando otra revisión** con el motivo; las anteriores se conservan. La operación no se bloquea: la pantalla dice **qué cifras cambiaron desde el cierre**.
  - El PDF cerrado lleva «Revisión 01, 02…», quién cerró, la observación y a cuál reemplaza; sin cerrar sale como **borrador** en cada página.
  - **Cierra el jefe de quesería o la gerencia.** Esa regla la decidí yo: **falta que la confirme la empresa.** Solo quien ve la plata descarga lo cerrado.
  - **Un mes sin terminar** solo se cierra en la base de pruebas, marcado «cierre de ensayo» (para poder probarlo antes de diciembre). En la base real, desde el primer día del mes siguiente. La base repite estas reglas.
  - Las firmas siguen siendo en papel: el MES no guarda la firma de Calidad ni de la gerencia.
- **Todavía no:** correo mensual a gerencia. El desempeño del mes sale también en B2MML (5.5).

#### Apariencia y página «Hoy» (26-nov)

Pedido: que el MES siga la línea visual del SCADA, pero como lo que es. El SCADA es de **supervisión** (ver la línea mientras funciona); el MES **organiza la operación** (qué pasó, cómo va frente a lo planeado, quién decide y para cuándo); el ERP lleva el negocio. Por eso usa la misma marca, colores y paneles con franja de título, con aspecto de informe de gestión, y se organiza en **cinco secciones**: Hoy, Calidad, Producción, Trazabilidad e Informes.

Las cifras grandes de «Hoy» siguen el panel de OEE del SCADA (26-nov): el OEE grande con disponibilidad, rendimiento y calidad en barras, y las demás cifras en fila. Solo cambian de color, con ícono y palabras, las que piden atención.

**«Hoy»** es la hoja de la reunión diaria (F-29): OEE del día y del último turno, piezas frente a lo posible al ritmo ideal, rechazo, retenidos, paros sin causa, **pendientes con quien responde**, las tres primeras causas de paro, lotes de tina fuera de banda, turnos del día, la tendencia de los últimos días y las **acciones de la reunión** (qué, quién responde y para cuándo; se cierran como hechas o descartadas con motivo, y no se borran).
- Un día se calcula **sumando** piezas y tiempos de sus turnos (OEE = disponibilidad × rendimiento × calidad de las sumas), no promediando porcentajes. Un turno cuenta en el día en que empezó; uno marcado como ensayo no entra; si a uno le faltan tiempos, no entra en el OEE y se dice.
- En las causas, un paro de la banda y del robot a la misma hora se cuenta una vez. Solo hay causas si alguien las anotó en «Tiempos». El registro trae como máximo los 20 paros más largos de cada turno.
- «Retenidos» y «por revisar» son los de ahora, no los del día que se mira.
- Quién anota acciones: jefatura, Calidad y Mantenimiento; las cierra quien responde o la jefatura. **Esta regla la decidí yo.**
- **No hay todavía:** la reunión semanal de mantenimiento. El resumen del mes tiene su propia página (arriba).

### 4.5 Órdenes, tamaño de lote y programa

**El tamaño del lote** depende del documento y del rendimiento:

| Queso (leche) | Hoy, según desglose del proceso y VSM | Con las mejoras del proyecto (modelo financiero y SCADA) |
|---|---|---|
| Q1 (4.500 L) | 542 kg → 1.085 piezas | 549 kg → 1.098 (un resumen dice 1.099) |
| Q2 (3.000 L) | 402 kg → 803 piezas | 409,7 kg → 819 (con hiladora) |
| Q3 (1.500 L) | 151 kg → 60 bloques | cerca de 156 kg |

Las cifras de 1.098 y 819 son **valores esperados de la etapa con mejoras**, no una propiedad del lote. El MES debe tener el tamaño **por versión de receta** y registrar siempre el **real**.

**Receta de Q2:** la tina es **TQ-302** y la receta vigente es **RM-Q2-v3** (README en Git, que también da v3 para Q1 y Q3). El SCADA todavía usa **RM-Q2-v1**: el MES manda la receta en la orden y el ajuste del SCADA queda como S12.

| ID | Dato que llega | Decisión | Decide | Pide al SCADA |
|---|---|---|---|---|
| O-01 | Pedido u orden del ERP (simulado), leche disponible, tinas y paros | Armar la secuencia del día | MES propone · JQ aprueba | — |
| O-02 | Orden por liberar | **Validar antes de enviar:** lotes enteros, ventana suficiente, receta aprobada, equipo limpio y disponible, especificación igual a la de la línea | MES (bloquea) · JQ | ✔ el SCADA vuelve a validar |
| O-03 | Queso listo para empacar | Enviar la orden con `inicio` = **hora real en que el producto estará listo** (el SCADA no cuenta como programado lo anterior) | JQ | ✔ |
| O-04 | Acuse `ACEPTADA`, `ACEPTADA_CON_AVISO`, `RECHAZADA` | Seguir, resolver el aviso o corregir. **Un aviso impide el arranque automático** | MES · JQ | ✔ |
| O-05 | Orden urgente | Encolar con prioridad. El MES manda **siempre** `cola: true`: desde él **nunca** se reemplaza la vigente | JQ | ✔ |
| O-06 | `CUMPLIDA` y registro de orden | Conciliar lotes; si faltan piezas buenas, decidir si se programa otro lote | VP + JQ | ✔ |
| O-07 | `apm/scada/online` vuelve a conectarse | **No reenviar solo** (cambiado el 26-nov): el SCADA no guarda las órdenes al reiniciarse y una repetida podría producirse dos veces. El envío se apaga. Una persona que revisó en el SCADA la **vuelve a enviar** o la **cierra en el MES** (28-nov, 5.2) | MES · JQ | ✔ |
| O-08 | Kg reales de la tina distintos del lote programado | Relacionar lote de material y programado; no forzar que coincidan | JQ | ✚ **S6**. Alternativa: una orden por lote con `piezas_por_lote` = piezas esperadas de esos kg; pero el SCADA la trata como «lote de prueba», con aviso, y **no arranca sola** |
| O-09 | Retirar una orden | Desde el MES **solo las que están en cola** (`{id, retirar: true}`). El mensaje retenido vacío le retira al SCADA **la vigente, sea cual sea**: el MES nunca lo manda; la vigente se maneja en el SCADA (pedir S13) | JQ | ✔ cola · ✚ S13 |
| O-10 | Falla, falta de insumo o de leche | Reprogramar; informar capacidad al ERP | JQ · VP | ✔ en E16 |

### 4.6 Paros, mantenimiento, materiales y desempeño

| ID | Dato que llega | Decisión | Decide | Pide al SCADA |
|---|---|---|---|---|
| P-01 | Plan de CIP, cambio o mantenimiento | Mandar paro programado (`apm/mes/paro`); nunca hacia atrás | JQ | ✔ |
| P-02 | Necesidad de detener (por ejemplo, materia prima en cuarentena) | Solicitar `PARO`; el operador acepta o rechaza; vence en 5 min. **Además retener en el MES**, acepte o no | CA/JQ piden · OP decide | ✔ |
| P-03 | Fin de turno | Solicitar `CERRAR_TURNO` | JQ pide · supervisor decide | ✔ |
| P-04 | Fallas y horas de marcha | Programar o priorizar mantenimiento | MT | ✔ fallas de E16 · ✚ S5 horas por equipo |
| P-05 | Alarmas del turno (`gestion_alarmas`; **falta en registros antiguos**) | Revisar las repetitivas; no repetir el manejo de alarmas del SCADA | MT + JQ | ✔ |
| M-01 | Ruta de leche con análisis | Aceptar o rechazar; recalcular leche disponible | CA · JQ | — |
| M-02 | Reserva de insumo sin existencia o vencido | No despachar el lote; escoger partida u otro orden | JQ + CA | — |
| M-03 | Lote cerrado: leche y kg obtenidos | Comparar rendimiento con la banda; corregir el siguiente | JQ | — |
| M-04 | Lote liberado y vencimiento | Despachar primero el que vence primero | MES propone · bodega | — |
| D-01 | Registro de turno | Validar, guardar y **solo entonces** acusar recibo | MES | ✔ |
| D-02 | Turno completo | Revisar y aprobar | JQ | ✔ |
| D-03 | Historia de turnos | Pareto de paros y rechazos; acciones en la reunión diaria | JQ | ✔ |

### 4.7 De variables físicas a plata

**Regla de oro: tres cosas que no se suman entre sí.**

| Tipo | Qué es | Ejemplo |
|---|---|---|
| **Costo gastado** | Plata que sí salió | leche de un lote destruido, horas extra |
| **Pérdida por calidad** | Lo gastado en algo que no se vende a precio pleno | rechazo, sobrepeso, descuento |
| **Oportunidad** | Margen que se habría ganado **si había a quién vender** | piezas no hechas por un paro, cuando falta capacidad |

| Dato físico | Cómo se vuelve plata | Dato que falta y quién lo da |
|---|---|---|
| Pieza rechazada | piezas × (precio − lo recuperado) | destino y recuperación (calidad, costos) |
| Sobrepeso | (promedio − declarado) × piezas vendidas × valor por gramo | qué hacer si no se pudiera vender ese queso: entonces se valora a costo |
| Rendimiento | (kg reales − kg estándar) × valor | kg reales por lote |
| Leche y estandarización | litros × precio de la leche | grasa y proteína por partida |
| Paro o marcha lenta **con holgura** | minutos × personas × costo por hora, más energía; si no hubo gasto extra, **vale cerca de cero** | personas asignadas |
| Paro o marcha lenta **sin holgura** | piezas que no se pudieron hacer **y** tenían comprador × margen | demanda pendiente (ERP) |
| Demora de la orden | descuento por entrega tarde, horas extra | condiciones del cliente |
| Punto de OEE | piezas adicionales posibles × margen, **solo si se venden**. En Git no encontré cuánto vale un punto; el MES lo calcula con sus datos | demanda real |

**Un resultado que vale la pena mostrar:** con la termoformadora con holgura, 40 minutos de más con 2 personas cuestan del orden de **$23.000** en mano de obra (estimado: $36 M por operario al año, 294 días, 7 h). Perder 80 piezas cuesta hasta **$800.000**. Hoy, en E16, **la calidad pesa mucho más que la demora**. Con la exportación, la termoformadora se llena y esto cambia.

**Parámetros de partida** (del modelo financiero de la quesería, `Modelo_financiero_queseria.xlsx`; comparado el 26-nov: coinciden):

| Parámetro | Valor |
|---|---|
| Leche en planta | $1.980/L |
| Precio a distribuidor Q1 · Q2 · Q3 | $19.500 · $22.000 · $24.000 por kg |
| Insumos y empaque Q1 · Q2 · Q3 | $750 · $900 · $800 por kg de queso |
| Descuento al colocar en otro canal el queso que sale tarde | 30 % |
| Costo anual de un operario | $36 M |
| Días de operación al año | 294 |
| Empaque como parte del precio | 4 % |
| Crema al 40 % a granel (lo que se deja de vender) | $9.000/kg |

El MES da una **estimación de gestión por lote**; el **costo contable** es del ERP. Cada cifra guarda tarifa, versión y si es **medida**, **estándar** o **supuesta**.

| ID | Dato que llega | Decisión | Decide | Pide al SCADA |
|---|---|---|---|---|
| $-01 | Lote cerrado y tarifas | Costo estimado y su diferencia frente al estándar | MES · CO revisa | ✔ cantidades |
| $-02 | Pérdidas de la semana en plata | Priorizar la mejora que más vale | JQ + CO | ✔ |
| $-03 | Margen por litro de cada queso | Repartir la leche entre quesos (mensual, con límites de mercado) | VP + CO + JQ | — |
| $-04 | Capacidad libre o saturada | Aceptar un pedido adicional; invertir o no | VP · GE | ✔ E16 |

#### Lo que el MES ya hace (26-nov): costo por lote y precios con historia (migración 017)

**Precios del negocio (26-nov, migración 018).** Indicaste el libro de Excel con los precios. Los once que el MES ya usaba **coinciden con los del libro**; estaban rotulados «supuestos». No se cambió ningún valor: aparte, se agregó de dónde sale cada uno (`mes.tarifa_respaldo`; la historia original no se reescribe) y quedan como **estándar**. En el libro, el queso cita «Corabastos y mercado mayorista, 2026» y la leche «caso de estudio, 2026»: son **precios de referencia del modelo, no contabilidad**. El MES **no lee el Excel solo**: si un precio cambia, lo registra Costos. Se agregó el de la **crema**, que el MES no tenía.

En «Informes → Costo por lote», solo para Calidad, Costos, la jefatura y la gerencia. Es $-01 y la parte de F-18 que se puede calcular hoy. **Todo es estimación de gestión; el costo contable es del ERP.** Con los precios de arranque, el lote de campesino de referencia (4.500 L, 549 kg) da $9.321.750 y su queso $10.705.500, lo mismo que se calculaba aparte en 4.3.

- **Se cuesta el lote de tina**, que es donde se sabe cuánta leche entró y cuánto queso salió: **leche** (litros anotados), **insumos y empaque** (el modelo financiero los da por kilo de queso; no se valora cada insumo, porque no hay precio por insumo) y, si entró, la **crema** a lo que se dejaría de vender (así la trata el modelo: aparte de los insumos).
- **Lo que no se sabe sale «no disponible», con la razón.** Si falta un dato (también cuánta crema entró), no hay total. La **mano de obra, la energía y el sobrepeso no se reparten por lote** (no hay dato; el peso llega por turno): la pantalla lo dice en cada lote.
- **Frente al estándar:** las piezas que la receta espera de cada tina, en kilos y en costo por kilo. El estándar lleva la misma crema que de verdad entró, para comparar solo el queso que salió. La receta de la mozzarella no dice las piezas: «no disponible». Es base de formulación, no una línea base medida.
- **Lo que vale lo empacado**, a precio de venta y separado según Calidad: liberado, esperando, y lo que no se vende a precio pleno. Rechazadas a precio pleno, con lo recuperado que Calidad haya anotado; si no lo dijo, no se supone. Si se contaron más kilos empacados que queso salido, se avisa que **no cuadra**.
- **No se muestra una «ganancia»:** faltan costos para llamarla así.
- **Precios con historia (F-18):** cada cosa se valora con el precio que **regía cuando pasó** (el lote, cuando se abrió su tina; en el informe del mes, el día de cada turno, partida de leche o lote). Por eso **un precio nuevo no cambia nada de lo de antes**. Lo anterior a la primera versión usa la primera. El simulador de «Peso y plata», que calcula hacia adelante, usa el de hoy.
- **Un precio nuevo lo registra Costos** (se agrega; no reemplaza). La **base** le pone la fecha y la versión: no se puede registrar con fecha atrasada. Consecuencia: si un precio estaba mal, corregirlo **no recalcula** lo anterior; no hay todavía una forma de hacerlo.
- Los textos dicen «con los precios del negocio», «en parte supuestos» o «supuestos», según los que de verdad se usaron.
- **Falta de F-18:** valorar el tiempo (no se sabe cuántas personas por lote ni si había a quién vender) y el sobrepeso por lote (S2).


#### Tableros de Power BI y fichas de indicadores (26-nov, F-28 y F-24)

- **Cómo lee Power BI** (decisión del usuario: **archivos del MES**, no la base). «Informes → Indicadores → Preparar los datos para Power BI» escribe 14 tablas CSV en `tableros\datos` (`src/tableros.js`). El **MES calcula**; Power BI solo suma y dibuja. Para juntar días sin promediar porcentajes, el OEE va con sus sumas; las pérdidas y el costo por lote van ya valorados, con el precio que regía. Una prueba suma los archivos como lo hará Power BI y exige las mismas cifras del informe del mes. No hace falta otra contraseña. Los datos quedan **como la última vez que se prepararon**.
- **Quién:** los archivos llevan la plata: solo los prepara quien la ve. Ninguno se escribe solo.
- **El tablero** (`tableros\Queseria.pbip`, lo arma `tools/generar_tableros.js` a partir del mismo formato de las tablas): cinco páginas (resumen del mes como tabla de indicadores con su referencia, paros y rechazos de mayor a menor, pérdidas y costos, órdenes y producto, fichas) y un renglón que dice cuándo se prepararon los datos y si son simulados. Se armó con la documentación de Microsoft. **El 26-nov abriste en Power BI la copia de prueba, con datos simulados, y dijiste que se ve bien.** No se ha comprobado con tus datos ni al guardarlo.
- **Límite de Power BI:** según su documentación, un proyecto `.pbip` **no se puede guardar directamente en OneDrive**, y la carpeta del MES está en OneDrive (Escritorio). Si al guardar falla: «Guardar como» un `.pbix`, o copiar la carpeta `tableros` fuera de OneDrive (los datos se siguen leyendo del parámetro `CarpetaDatos`).
- **Fichas (F-28):** 18 indicadores con objetivo, cálculo, origen, responsable, frecuencia, referencia y forma de mostrarlo (`src/fichas.js`), en «Informes → Indicadores» y en el tablero. Una referencia solo se escribe si sale de un documento o de un parámetro; si no, dice que no hay meta acordada. **Los responsables y referencias son una propuesta: falta que cada área los confirme.** No se leyó el material de indicadores del curso para esto (los campos son los que pide F-28), y no todas las cifras de todas las pantallas tienen ficha todavía.

### 4.8 Parámetros de arranque que escogí

Me pediste escoger lo que fuera mejor. Todos quedan marcados como **supuesto** en el MES y se pueden cambiar.

| Parámetro | Lo que escogí | Aviso |
|---|---|---|
| Rendimiento teórico (Van Slyke) | kg de queso por 100 kg de leche = (0,93 × G + C − 0,1) × 1,09 / (1 − H). G = % de grasa; C = % de caseína (≈ 0,78 × proteína); H = humedad del queso como fracción (0,55 para 55 %) | Es la [forma que se cita comúnmente](https://books.lib.uoguelph.ca/cheesemakingtechnologyebook/chapter/yield-prediction); nació para queso cheddar. En quesos frescos sirve de **referencia** hasta calibrar las constantes |
| Eficiencia y alerta | Real / teórico. La banda sale de la línea base de cada queso | Hasta tener línea base, la alerta es de prueba |
| De litros a kg de leche | 1,030 kg por litro | Reemplazar por la densidad de cada partida |
| Peso en la prueba | El MES evalúa **todas** las piezas que pesa la inspección | La verificación legal formal se hace por muestreo con balanza de referencia (4.2) |
| Verificación de balanza y detector | Con patrones al inicio de cada turno y después de cada ajuste | La frecuencia la confirma Calidad |
| Muestras de laboratorio | Una por lote | La confirma Calidad |
| Destinos permitidos | La tabla de 4.2 | La confirma Calidad |
| Precios y costos | Los del modelo financiero de la quesería (4.7) | Son precios de referencia del modelo, no contabilidad |

---

## 5. Interfaz con el SCADA

### 5.1 Lo que ya existe

| Tópico MQTT | Dirección | Para qué | ¿Retenido? |
|---|---|---|---|
| `apm/mes/turno` | SCADA → MES | Registro del turno (JSON, versión 2) | Sí (solo el último) |
| `apm/mes/turno/ack` | MES → SCADA | Acuse con el id | No |
| `apm/mes/orden` | MES → SCADA | Orden | Sí la vigente; las de **cola, sin retener** |
| `apm/mes/orden/estado` | SCADA → MES | Aceptada, con aviso, rechazada, en cola, activada, cumplida, completada | Según el estado |
| `apm/mes/orden/cierre` | SCADA → MES | Registro de la orden despachada | Sí (solo el último) |
| `apm/mes/orden/cola` | SCADA → MES | Vigente y cola | Sí |
| `apm/mes/solicitud` y `/resp` | ambos | Paro o cierre de turno | No |
| `apm/mes/paro` y `/estado` | ambos | Paros programados | No |
| `apm/mes/b2mml/desempeno` | SCADA → MES | `OperationsPerformance` | Sí |
| `apm/mes/b2mml/programa` | MES → SCADA | `OperationsSchedule` | No |
| `apm/scada/online` | SCADA → todos | SCADA conectado | Sí |

Todos van con QoS 1. **JSON o B2MML:** propongo **JSON como principal** (trae más: línea de tiempo, histograma, detalle de paros y alarmas) y B2MML como demostración de ISA-95. **Nunca los dos para el mismo dato.**

**Importante:** entre el arranque y el cierre, el SCADA **no publica al MES el avance** de la orden. El MES se entera cuando se cumple, se cierra o cierra el turno.

### 5.2 Lo que el MES debe implementar

**Conexión**
1. Usuario `mes`, identificador de cliente fijo y **sesión persistente** (QoS 1, sin «sesión limpia»), para que el broker guarde lo que llegue mientras el MES está apagado. Hay que **probar** que lo conserva y cuántos mensajes guarda; no sobrevive a todo (por ejemplo, un reinicio del broker según su configuración).
2. Además, poder **importar los JSON archivados** para recuperar turnos perdidos (hoy se piden desde el PC del SCADA).
3. El SCADA usa sesión limpia: lo enviado **sin retener** mientras está apagado **se pierde**. El MES solo envía con el SCADA conectado y espera siempre la respuesta; **no reenvía solo** (O-07).
4. Publicar solo en los tópicos permitidos. Con claves activas, **el broker descarta en silencio** lo demás.

**Lectura de datos**
5. **Identificar por `id`** y guardar el mensaje original. El registro de una orden llega por `orden/cierre` **y** dentro de `ordenes_cerradas` del turno: se cuenta una vez.
6. Para sumar por turno usar los **totales del turno** y `producido_turno` / `rechazadas_turno`. Las cantidades de órdenes y lotes son **acumuladas** y cruzan turnos. Cuadre: buenas del turno = suma de `producido_turno` + `sin_orden.buenas`.
7. **Acusar recibo solo después de guardar** en la base de datos.
8. Aceptar **campos ausentes** como «desconocido». En los registros antiguos faltan, según el archivo, `gestion_alarmas`, `control_de_acceso`, `datos_de_ensayo`, `datos_turno_completos`, `procesadas`, tiempo programado y otros.
9. Tratar `datos_turno_completos: false` como provisional y excluir `datos_de_ensayo: true`.
10. Un lote se completa por **piezas procesadas**. La merma de una orden son sus rechazadas. La duración del lote va de su inicio a su fin.
11. El OEE es sobre **tiempo programado**; paros programados y tiempo sin programa van aparte (utilización). Sin tiempo programado el OEE es vacío, no cero.
12. Fechas en UTC. Tratar todo texto recibido como no confiable.

**Envío**
13. Órdenes en lotes enteros y en piezas (el SCADA no convierte kg ni litros). Solo línea E16. Ciclo ideal: un cambio a mitad de turno se aplica en el siguiente.
14. El límite de la orden **no cambia** lo que rechaza la inspección.

#### Primera parte hecha (26-nov): el MES escucha, sin publicar nada

- **Cómo:** con el MQTT de Node-RED, un nodo que solo recibe. **En esa primera parte** no había ningún nodo para publicar ni mensajes de nacimiento, despedida o testamento (lo que se publica hoy está más abajo); sigue sin haber mensajes de nacimiento ni de despedida, y una prueba lo comprueba.
- **Conexión:** nombre `mes-fuquene-pruebas`, sesión persistente y suscripción a `apm/mes/#` y `apm/scada/online` (QoS 1). Se suscribe **antes** de conectar, para no perder lo que el broker le guardó. Todavía **sin usuario**, porque el broker hoy no pide claves. Solo en la base de pruebas; `MES_MQTT=no` la apaga.
- **Qué guarda:** el informe de turno y el registro de orden, sin duplicar. Si la base falla, lo reintenta. Lo demás (estado y cola de órdenes, paros, solicitudes, si el SCADA está encendido) **solo se muestra** en «Informes → Conexión con el SCADA»; todavía no se guarda. El B2MML de desempeño no se usa.
- **Otro MES:** si llega algo que solo publica un MES (acuse, orden, solicitud, paro o programa), la pantalla lo avisa: puede ser el MES simulado del SCADA.
- **La carpeta sigue como respaldo** y no duplica: comprobado con tu broker que el turno y la orden que retenía eran la **misma versión** que sus archivos.
- **Probado** con un Mosquitto temporal: llega, se reconecta si el broker se reinicia y, con el MES cerrado durante dos cierres, llegan los dos (prueba 6 de 7.1, mientras el broker no se reinicie: no guarda en disco).
- El broker confirma la entrega al MES al recibirla, antes de guardar: si la base falla y el MES se cierra antes de reintentar, queda la carpeta.

#### El acuse de recibo (26-nov): lo único que el MES publica por su cuenta

- **Qué:** `{id, ts, emisor}` en `apm/mes/turno/ack`, QoS 1 y sin retener, por un nodo con ese tópico fijo.
- **Cuándo:** solo después de **guardar** el turno (D-01), para turnos que llegaron por el broker, y con el broker y el SCADA conectados. Si el SCADA está apagado, espera: él no guarda lo que se le manda mientras está desconectado.
- **Uno por turno.** Queda pedido en `mes.envio` (tipo `ACUSE`) y se anota `ENVIADO` en `mes.envio_resultado` cuando el broker lo recibe; así sobrevive a cerrar el MES y no se repite al reconectar. Que quedó enviado no prueba que el SCADA lo haya procesado: eso se ve en el SCADA («MES recibió a las…») y en `mes_ack` de su archivo.
- **Nunca** desde una demostración o una sesión temporal. `MES_ACUSE=no` lo apaga.
- La primera vez acusa el último turno que el broker tiene guardado.
- **Probado** con un Mosquitto temporal: un acuse por turno y ninguna otra publicación; con el SCADA apagado espera; no se repite al reconectar ni al reabrir. **No se ha visto todavía contra el SCADA real.**

#### Órdenes y paros (26-nov): lo que el MES pide, siempre con un clic de una persona

Página «Producción → Órdenes y paros» (`src/pedidos.js`). **Probado** con las funciones reales del SCADA, un Mosquitto temporal y un SCADA de mentira. **El 26-nov comprobaste que las órdenes y los paros llegan a tu SCADA.**

- **Interruptor «Envío al SCADA», apagado cada vez que se abre el MES.** Lo enciende el jefe de quesería confirmando que sabe qué SCADA está corriendo (el actual no arranca órdenes solo; la práctica y los flujos antiguos sí pueden) y qué equipos hay conectados. Se apaga solo si se pierde el broker o el SCADA. No existe en sesiones temporales; `MES_ORDENES=no` lo quita.
- **Nada sale solo.** Antes de enviar se muestra qué se va a mandar y sus avisos. Cada pedido se entrega **una vez**; si no sale en 30 s, o se apaga el envío o se cierra el MES, queda como «No salió» y no se publica después. Un riesgo que no se puede quitar: si la conexión se cae justo mientras sale un mensaje, la librería MQTT puede repetirlo al reconectar.
- **Cuatro tópicos fijos y sin retener** en total: el acuse, `apm/mes/orden`, `apm/mes/paro` y `apm/mes/solicitud`. Se aparta de 5.1 a propósito: una orden **retenida** le volvería a llegar desde cero a un SCADA reiniciado.
- **Órdenes (jefe):** Q1 o Q2, con receta **aprobada**, de 1 a 10 lotes, siempre en cola. El lote de prueba admite de 1 a 200 piezas, menos 24: es el tamaño de la jornada simulada del SCADA, que no le pone el aviso. Números `OP-AAAAMMDD-Mnn`. El MES **no puede saber** si el modo automático está encendido, y la vista previa lo dice.
- **Paros programados (jefe)** y **solicitud de PARO (jefe o Calidad).** Ninguno detiene equipos por sí mismo; «el operador aceptó» no prueba que hayan parado (H4). Cerrar turno desde el MES quedó fuera.
- **Estados:** «Aceptada» no es «hecha». Una orden o un paro sin respuesta en 15 s se muestra «Sin respuesta»; una solicitud espera 5 min y medio, porque el SCADA no avisa que la recibió (S16). El MES nunca anota «hecho» por lo que diga el SCADA.
- **La cola del SCADA:** desde su versión del 28-nov (`417df11`) la publica cada vez que cambia, al arrancar y al recuperar el broker (S15). El aviso previo sigue cruzando ese mensaje con las órdenes que el propio MES vio aceptar, por si lleva una versión anterior.
- **Fallo hallado al probar en el navegador:** ningún paro programado se podía enviar desde la pantalla (la clase de pedido borraba el tipo de paro). Las pruebas no lo veían porque llamaban al servicio directamente; ahora la de punta a punta usa el método de la propia pantalla.

#### Si el SCADA pierde un pedido (28-nov, migración 020)

El SCADA guarda en memoria la orden en curso, la cola y los paros programados: si se reinicia, los pierde, y **el MES no puede saberlo**. En «Órdenes y paros», la jefatura de quesería revisa en el SCADA y escoge:

- **Volver a enviarla** (solo órdenes sin contestar, en cola o en curso; necesita el envío encendido). Si el SCADA ya había contestado, hay que confirmar que la perdió. El SCADA la hace **completa, desde cero**: el MES no descuenta lo que ya se haya producido. Si en realidad todavía la tiene, el mismo número la actualiza sin repetirla (probado con sus funciones).
- **Cerrarla en el MES** (órdenes sin contestar, en cola, en curso o cumplidas, y paros que no hayan terminado), escribiendo qué pasó. **No publica nada.** La orden queda «PERDIDA» y la historia dice quién la cerró y por qué. La base solo se lo permite a la jefatura.
- Una orden que el SCADA ya contó **completa** no se vuelve a enviar; una **rechazada** se corrige con una orden nueva.
- **Si después el SCADA habla de un pedido cerrado, manda lo que él diga** y la pantalla avisa que sí lo tenía. El estado que el broker tenía guardado de antes de enviar o de cerrar no cuenta como respuesta.
- **Probado** con una base temporal y las funciones del SCADA. No se ha reiniciado un SCADA real con pedidos del MES.

### 5.3 Lo que faltaría pedirle al SCADA

**No se toca el SCADA antes de tu entrega del lunes 30.** Después, antes de cada cambio te aviso y te explico qué toca. Cada fila dice cómo vivir sin ella.

| ID | Qué falta | Para qué | Prioridad | Mientras tanto |
|---|---|---|---|---|
| **S1** | Eventos **en vivo** bajo `apm/mes/…`: avance del lote y una fila por pieza inspeccionada (lote, hora, peso, resultado, causa, límite) | Avisar la deriva a tiempo; peso y rechazos por lote | Alta | Tendencia al cierre. Otra vía sin cambiar el SCADA: dar al usuario `mes` permiso de **leer** el tópico de inspección que publica P1 (el de peso y resultado, contrato §2b) (es un cambio de permisos del broker; ese mensaje no trae el lote y habría que cruzarlo por hora, sin avance en vivo) |
| **S2** | Por lote: estadística de peso y rechazos por causa | Decidir calidad y costo **por lote** | Alta | Se calcula si existe S1; sin él, se retiene por **tramo de turno** |
| **S3** | **Causa** de cada paro (lista corta que escoge el operador) y su identificador | Explicar la demora | Alta | El jefe clasifica cada paro en el MES |
| **S4** | Línea de tiempo y paros **completos** (hoy 60 tramos y 20 paros) | Que la descomposición no tenga huecos | Media | Mostrar «sin datos» |
| **S5** | Por lote: tomas fallidas, tiempo con pieza esperando o sin pieza, ciclo del robot, horas de marcha | Explicar la marcha lenta | Media | Queda como un solo bloque |
| **S6** | **Cerrar un lote físico** («se acabó el queso de esta tina») declarando las piezas reales | Que lote programado y real coincidan | Media | Dos lotes relacionados en el MES (O-08) |
| **S7** | Pedir de nuevo un turno ya cerrado | Recuperar datos | Baja | Importar archivos |
| **S8** | Número de mensaje y de revisión | Distinguir reenvíos de correcciones | Baja | Comparar contenido y guardar versiones |
| **S9** | Registro de la verificación del detector y la controladora con patrones | Saber **desde cuándo** retener ante metal | Media | Calidad lo registra en el MES |
| **S10** | Mostrar en el SCADA que un lote está retenido y que el MES está conectado | Que el operador lo vea | Baja | Se ve en el MES |
| **S11** | Validar el B2MML contra los esquemas oficiales (**validado el 26-nov desde el MES**: pasan tus dos ejemplos y el desempeño de tus 9 informes archivados); paros y solicitudes en B2MML | Rigor ISA-95 | Baja | JSON |
| **S12** | Receta de Q2 en la configuración: pasar de v1 a **v3** | Coherencia | Baja | El MES envía `receta` en la orden |
| **S13** | **Retirar la orden vigente por su número** (`{id, retirar: true}` que solo actúe si ese id es la vigente) | Que el MES no pueda retirar una orden distinta de la que cree | Media | La vigente se maneja en el SCADA |
| **S14** | Publicar, retenido, **si el modo automático está encendido** | Que el MES diga antes de enviar si esa orden puede mover equipos | Baja: el SCADA final ya no tiene modo automático (28-nov) | El jefe confirma qué SCADA corre al encender el envío |
| **S15** | *Hecho en el SCADA el 28-nov:* actualizar `orden/cola` también cuando una orden **entra directo en curso** o la vigente **se cierra** | Saber qué tiene en curso el SCADA | Media | El MES además lo cruza con las respuestas |
| **S16** | Responder «recibida» a una solicitud, antes de que decida el operador | Distinguir «no llegó» de «no han decidido» | Baja | El MES espera los 5 min |

### 5.4 Que cada orden se cumpla en los equipos de abajo

Lo revisé en el código del SCADA (cambio `82c164e`, 25-nov; lo que cambió con `c16036c` el 26-nov está en la retroalimentación) y en el flujo de P1. El detalle, las pruebas y lo que habría que cambiar están en una revisión interna, para pasárselo a quien desarrolla el SCADA.

| Qué pasa hoy | Consecuencia para el MES |
|---|---|
| *Corregido el 25-nov:* el modo automático ya no arranca antes de la hora de la orden, y se detiene si la siguiente es de otro producto | El MES ya puede mandar órdenes con anticipación |
| A P1 le llegan `start`, `stop` y `reject`. Desde `c16036c` el SCADA además publica producto, lote y peso mínimo en `apm/nx/config` y `apm/abb/config` | Falta que P1 y P2 los **usen** y devuelvan lo que aplican; sin eso el MES no los da por cumplidos |
| Un paro programado o retirar una orden no detienen la línea | El MES no puede darlos por obedecidos |
| El MES recibe «aceptada» antes de saber si el equipo paró, y no se entera si no respondió | El MES no puede confirmar |
| No existe retener, liberar ni pedir arranque | Calidad no puede bloquear la producción |

Para lograrlo hay cambios en el SCADA y **también en P1 y P2**, que hacen otras personas. Recomiendo que **el operador siga confirmando todo lo que pone un equipo en movimiento**: poder cumplir una orden no obliga a ejecutarla sin permiso. El paro del SCADA no reemplaza la seguridad de la celda.

---

### 5.5 Intercambio con el ERP en B2MML (26-nov, F-25)

Es el intercambio que ISA-95 pone entre el sistema de gestión (nivel 4) y el MES (nivel 3). **Va en archivos:** no se agregó ningún tópico ni se publica nada.

- **Sale** el desempeño del mes (`OperationsPerformance`), junto a los archivos para el ERP de «Informe del mes», y queda guardado al cerrar el mes. Lleva los totales (OEE y sus partes, turnos, si los datos son simulados o incompletos), cada orden con sus piezas buenas y rechazadas y cada lote empacado con su estado de calidad. **No lleva cifras en pesos.** Lo que no se sabe no va en cero.
- **Entra** el programa de producción (`OperationsSchedule`), en «Producción → Órdenes y paros» (jefatura). El MES lo **revisa contra el esquema oficial** y lo muestra como **propuestas**: para cada pedido, qué queso, cuántos lotes y qué se lo impide (piezas que no son lotes enteros de la receta, kilos en vez de piezas, receta sin aprobar, fechas pasadas, otra línea…). «Pasar al formulario» llena la orden y deja la referencia del ERP en la nota; **enviarla sigue siendo lo de siempre**, con su revisión, confirmación y el envío encendido. El programa no se guarda: lo que queda es la orden que se envíe.
- **Validación:** `scripts/validar_b2mml.ps1` con los 39 XSD de MESA (versión 0701, en `esquemas/b2mml`, sin editar) y el validador de Windows, sin red. Una prueba comprueba que el validador **rechaza** documentos dañados a propósito. Cumplir el esquema **no es** cumplir la norma ISA-95: de ella solo se ha leído la parte 1, que no define este formato.
- **No se ha probado con un ERP real:** no hay uno. El ejemplo de programa es inventado (`datos_prueba/b2mml/`).
- *The Business To Manufacturing Markup Language (B2MML) is used courtesy of MESA International.*

## 6. Despliegue: qué es, dónde corre y con qué

### 6.1 «Desplegar un MES», en cuatro piezas

```
 Navegador (PC, tableta)  ── pantallas: calidad, lotes, órdenes, tiempos
          │
 ┌────────▼─────────────────────────────────────────┐   COMPUTADOR "SERVIDOR"
 │ 1. Programa del MES (siempre encendido)           │   (para probar: tu portátil)
 │ 2. Base de datos (la memoria: nada se pierde)     │
 │ 3. Conector MQTT ◀──▶ broker ◀──▶ SCADA           │
 │ 4. Copia de la base (un comando, no automática)   │
 └───────────────────────────────────────────────────┘
```

**Desplegar** es: instalar la base de datos, crear sus tablas, arrancar el programa, darle la clave del broker, hacer que arranque solo, programar el respaldo y **comprobar** que todo funciona. La meta es dejarlo en un doble clic, como tu SCADA. **Hoy no arranca solo ni programa el respaldo.**

**Copia y restauración (28-nov, N-06).** `Copiar el MES.cmd` saca las dos bases con el usuario del MES, que solo lee, y enseguida **prueba la copia**: la restaura en un PostgreSQL temporal y aparte y compara las filas de cada tabla, la versión y las reglas. Las copias quedan en la carpeta `MES_copias` del usuario de Windows, **fuera de OneDrive** (llevan todos los datos y los resúmenes de las contraseñas); con la variable `MES_COPIAS` se escoge otra. Restaurar (`node scripts/copia.js restaurar <carpeta> <pruebas|real>`) pide la clave de `postgres`, carga la copia en una base nueva, la compara y solo entonces la pone en su lugar; **la base que había no se borra**, queda con otro nombre. La copia no es automática, no sale sola del computador y no incluye la carpeta `config`. **Probado** con un PostgreSQL temporal. **El 28-nov hiciste la primera copia de tus bases y la prueba pasó**; restaurar sobre ellas no se ha hecho.

### 6.2 Dónde corre

| Escenario | Montaje | Cuándo |
|---|---|---|
| **1 · Un solo portátil** | MES junto al SCADA y su broker, en otro puerto | Desarrollo y primera prueba. **Recomendado para empezar** |
| 2 · Dos equipos en la misma red | MES en otro PC; se conecta al broker del SCADA con usuario `mes` | Prueba más parecida a la planta. Requiere claves del broker y regla de firewall |
| 3 · Planta | Servidor propio, red separada de oficinas, UPS, respaldo externo | Solo se documenta |

**Tu montaje de prueba son tres computadores, con P1 y P2 reales.** Supongo este reparto (confírmalo):

| Computador | Qué corre |
|---|---|
| P1 | La celda y la inspección de peso y metales |
| P2 | Lo de la persona 2 |
| El tuyo | SCADA, broker, **MES y su base de datos** |

Los otros dos se conectan a tu broker por la red. **Hoy ese broker acepta a cualquiera sin usuario**, así que cualquier equipo de la misma red podría publicar órdenes. Antes de la prueba conjunta hay que activar las claves y abrir el firewall solo para lo necesario, avisándote antes.

Si el MES corre en tu PC, las pantallas se pueden abrir desde los otros equipos de la misma red con la dirección de tu computador. **Para más adelante** (lo anotaste tú): presentarlo sin depender de tu equipo ni de tu red.

**Tu portátil:** Intel i3 de 11.ª generación, 15,7 GB de RAM y 376 GB libres. Con la opción A debería sobrar (**estimación, no medido**), salvo que se abran a la vez NX o Studio 5000. Ya tiene Node.js, Mosquitto, Power BI Desktop y Docker (detenido); **no** tiene PostgreSQL a la vista.

**Mínimo de planta según el modelo financiero:** un servidor (Dell PowerEdge T160, ≈ US$2.500 con 3 años de soporte), 2 switches industriales, firewall industrial entre planta y ERP, UPS y 2 estaciones de operación en la sala de tinas. El presupuesto es compartido con el SCADA y el historiador.

### 6.3 Opciones de software

| | **A · Node-RED + PostgreSQL + Power BI** | **B · Ignition + PostgreSQL** | **C · Aplicación web propia + PostgreSQL** | D · MES comercial |
|---|---|---|---|---|
| Qué es | Conector y lógica en Node-RED; base libre; tableros en Power BI | Plataforma industrial comercial | Programa hecho a medida (por ejemplo, en Python o JavaScript) | Siemens Opcenter, Plex, etc. |
| Costo para el prototipo | Sin licencia (compartir tableros de Power BI puede requerirla) | Ver nota | Sin licencia | Alto |
| Para ti | Ya conoces Node-RED por el SCADA | Herramienta nueva | Más programación | Inviable |
| Curso | Es lo que sugieren las diapositivas de MES/ERP | Coincide con el diseño escrito del equipo y con el SCADA que pide el enunciado | Válido, no sugerido | Referencia |
| Pantallas con muchos formularios, estados y roles | **Su punto débil** | Bueno | **Su punto fuerte** | Bueno |
| Pruebas automáticas | Buenas **si** las reglas se escriben aparte | Más difíciles | Las mejores | — |
| Para crecer a planta | Requiere endurecerlo | Preparado | Depende de quien lo mantenga | Preparado |

**Nota sobre Ignition** (leído el 25-nov): el modo de prueba funciona **2 horas** y se puede [reiniciar sin límite de veces](https://docs.inductiveautomation.com/docs/8.3/platform/licensing-and-activation). La [edición Maker](https://inductiveautomation.com/ignition/maker-edition) es gratuita solo para **uso personal no comercial** (no leí su licencia completa para saber si cubre trabajos del curso), y existe un [programa educativo](https://inductiveautomation.com/educational-engagement) que se solicita. Los módulos MQTT son de un tercero. En el modelo financiero, las licencias para la planta suman **US$18.200** de lista (plataforma, aplicaciones e historiador).

### 6.4 Decisión: **A**, con tres condiciones

1. **El corazón no vive dentro de Node-RED:** el modelo de datos está en PostgreSQL y las **reglas de decisión** (retención, peso, duración, plata, no duplicar) en archivos de código aparte **con pruebas automáticas**, como en `tools/funciones/` del SCADA y su arnés.
2. Node-RED conecta y muestra las pantallas; **Power BI solo analiza** (las diapositivas lo dicen: Power BI no es un MES completo).
3. En la fase 1 se construye la pantalla más difícil (calidad: estados, motivo y roles). Si Node-RED no la aguanta, **te lo digo antes de seguir** y vemos la opción C, que conserva la base de datos y las reglas.

**Diferencia con los documentos del equipo.** En Git, la minuta pone como criterio de aceptación que el MES ligero esté «en Ignition con PostgreSQL», y el modelo financiero cotiza licencias de Ignition por US$18.200. Con Node-RED, **el equipo tiene que ajustar la minuta y el modelo, o explicar en la sustentación** que el prototipo usa Node-RED y la planta propuesta, Ignition. No cambié esos documentos.

**Resultado de la condición 3 (25-nov): Node-RED aguantó la pantalla de calidad**, con ingreso y roles, estados con motivo, confirmación para destruir, formularios cuyas opciones dependen de la causa y aviso si el lote cambia mientras se mira. Lo que costó: el panel manda cada respuesta a **todos** los navegadores si no se le configura lo contrario; impone una forma fija al código de la pantalla; y reparte la página en filas de alto fijo. Las reglas quedaron fuera de Node-RED, con pruebas. **Se sigue con la opción A.**

**PostgreSQL:** propongo el instalador de Windows (versión 17.12, cerca de 417 MB). Queda como servicio y arranca solo, sin tener que abrir Docker. Solo hace falta en el computador que tenga el MES.

---

## 7. Plan por fases

Cada fase termina con algo que se puede **ver y comprobar**. No pongo fechas: avanzas según las horas que le dediques. Se trabaja **como en el SCADA**: el código vive en archivos en git, el flujo de Node-RED se genera desde ellos, hay un arnés de pruebas y se arranca con doble clic.

| Fase | Qué se hace | Tamaño | Se da por terminada cuando |
|---|---|---|---|
| **0 · Decisiones** | Documento y respuestas | — | **Hecha** el 25-nov |
| **1 · Cimientos** · **terminada** el 25-nov | Base de datos de **toda la quesería** (aunque aún sin pantallas), importar los registros archivados, no duplicar, pantalla de calidad de prueba | M | Importar dos veces da lo mismo; los totales de los tres turnos de demostración cuadran; la pantalla difícil funciona |
| **2 · Calidad** · **terminada** el 25-nov (peso por turno, no por lote: falta el dato) | Estados, retenciones, destinos por causa, regla de peso, simulador en plata | M | El turno C queda retenido con sus razones; solo Calidad libera; un destino no permitido falla; se reproduce la tabla 4.3 |
| **3 · Tiempos de E16** · **terminada** el 25-nov | Descomposición de duración, causas a mano, comparación entre lotes | S | Se reproduce la tabla 4.4 y las partes suman el total |
| **4 · Quesería completa** · **programada** el 25-nov, sin probarla una persona: los tres quesos de la leche al despacho, correcciones, vencimiento, limpieza, silos, cámaras, rendimiento, suero, consumos, condiciones de cada paso y la orden de cada lote. La carga marcada de lo escrito en papel (N-13) se programó el 26-nov | Recetas ISA-88, recepción a despacho con captura y simulador, genealogía, tiempos por fase | L | Del queso empacado a la leche en menos de 5 min; un retenido no se despacha; cada lote explica su duración completa |
| **5 · Conexión con el SCADA** (empezada el 26-nov: **escucha, acusa recibo y ya envía órdenes y paros**; comprobaste el 26-nov que le llegan a tu SCADA; **faltan las claves del broker y P1/P2**) | Órdenes, paros, solicitudes, acuses, reconexión, claves del broker y resultado real de cada orden (5.4) | M | Pasa la lista de pruebas de abajo, incluida la prueba con los tres computadores |
| **6 · Plata y tableros** (26-nov: **costo por lote, informe del mes en PDF, fichas y archivos para Power BI**; el tablero de prueba se vio bien en Power BI) | Costo estimado por lote, Power BI y la vista de la reunión diaria (F-29, es mínimo; **la diaria ya está** desde el 26-nov, en «Hoy») | M | Cada cifra muestra tarifa y origen |
| **7 · Opcionales** (de aquí **solo está el B2MML**, 26-nov) | Todo lo marcado **O**: B2MML, Pareto y tendencias, órdenes de mantenimiento, competencias, mezcla óptima, reuniones semanal y mensual, mensajes listos para el ERP, etapas y registros opcionales | L | Cada uno pasa su prueba de la sección 3 |

S = pequeña, M = mediana, L = grande (comparación entre fases, no horas). Hacerlo todo es bastante trabajo; por eso el orden deja al final de cada fase algo que ya se puede mostrar.

Aunque la fase 5 va después, desde la fase 1 se puede **escuchar** o reproducir registros sin tocar el SCADA.

### 7.1 Prueba conectada con el SCADA

**Antes (para no dañar nada)**
- El SCADA puede estar abierto y en uso: hoy el puerto 1881 está activo. **Avisar antes de reiniciarlo o reconfigurarlo.**
- **Cerrar un turno envía un correo real.** Acordarlo antes o usar un destinatario de prueba.
- Una orden **retenida** queda en el broker; con el modo automático puede **arrancar la línea**. Con equipos reales conectados, solo probar con las personas de P1 y P2 presentes.
- `Practicar con simulador.cmd` **reinicia** el SCADA. Su simulador incluye un **MES simulado que acusa recibo**: hay que evitar que sus acuses se confundan con los del MES.
- Usar la base de datos de **pruebas**.
- No ejecutar el arnés ni los scripts de demostración si se quieren conservar los ejemplos: **borran y regeneran** `ejemplos_mes/`.

**Orden**
1. Sin SCADA: reproducir los JSON archivados.
2. MES **solo escuchando** al SCADA. **Hecho el 26-nov** (5.2). Falta que lo veas con tu MES abierto mientras cierras un turno.
3. Con el simulador y el modo automático **apagado**: órdenes y paros. **Comprobaste el 26-nov que llegan.** Pasos para repetirlo: abre el SCADA en simulador y comprueba que el modo automático esté apagado; sin equipos reales de P1 y P2 (o con ellos presentes); abre el MES, entra como jefe, aprueba la receta si falta, enciende el envío y manda primero un **lote de prueba** de 20 piezas. Después, un paro programado corto y una solicitud de PARO para rechazarla. El MES simulado del SCADA también manda órdenes: la pantalla avisa si oye a «otro MES».
4. Con claves del broker activadas (con aviso previo).
5. Con P1 y P2 reales (todavía no se ha probado nada con ellos ni con un MES real).

**Lista de pruebas**

| # | Prueba | Resultado esperado |
|---|---|---|
| 1 | Orden válida · orden que no es múltiplo de lote | Aceptada · rechazada con sugerencia, y el MES la muestra |
| 2 | Orden con peso mínimo 500 g | Aviso; el MES no la da por sincronizada |
| 3 | Dos órdenes en cola con prioridad | Orden correcto; nada reemplazado por accidente |
| 4 | El mismo registro dos veces (`cierre` y turno) | No se duplica |
| 5 | Orden que cruza dos turnos | Se suma solo lo de cada turno |
| 6 | MES apagado durante **dos** cierres | No se pierde ninguno, o se detecta y se importa |
| 7 | SCADA reiniciado con cola pendiente | El MES apaga el envío y **no reenvía solo**; una persona la vuelve a enviar o la cierra en el MES |
| 8 | Falla de la base de datos al recibir un turno | No hay acuse; al volver se procesa |
| 9 | Solicitud de paro rechazada o vencida | Queda registrada; la retención de calidad sigue |
| 10 | Paro programado que se excede | Se ve el exceso |
| 11 | Turno sin responsable | Provisional |
| 12 | Con claves: publicar en un tópico no permitido | El MES nota que no hubo acuse |
| 13 | Con los tres computadores: conectarse al broker sin usuario | El broker lo rechaza |

### 7.2 Lo obligatorio que falta (al 28-nov)

| Requisito | Qué pide | Qué hay |
|---|---|---|
| 2.2, Calidad | Plan de muestreo, pedir muestras al cerrar el lote y datos de laboratorio (C-10) | **No construido.** Las medidas de pH y elasticidad durante la acidificación son otra cosa |
| F-03 y 2.2 | Secuencia del día por tina y línea (O-01) | **No construido** |
| N-02 | Calidad revisa cada día la pasteurización y las liberaciones | El sistema no deja constancia de esa revisión diaria |
| F-15 | OEE e historia por turno, orden y **semana** | No hay vista por semana |
| F-31 | Ninguna orden se da por cumplida sin leerlo del equipo | A medias: depende de que el SCADA, P1 y P2 lo informen |
| F-28 | Ningún indicador en pantalla sin ficha | Hay 18 fichas; no todas las cifras de pantalla tienen una |
| F-10 y F-18 | Peso por lote; valorar tiempo y sobrepeso | A medias: el peso llega por turno |
| N-05 | Usuario del broker con permisos | El MES ya entra con usuario y clave (`Clave del broker del MES.cmd`), probado con un broker temporal y los permisos del guion del SCADA. Falta activarlas en el broker del SCADA y probarlo allí |
| N-06 | Copia diaria y restauración probada | La copia con un comando y su prueba **ya están**; que sea diaria depende de que alguien la haga |

Al comparar con el texto de ISA-95.01, ISA-88.01 e ISA-18.2 salieron más cosas que el diseño no tuvo en cuenta (equipo por paso, informe del lote, observaciones del operario, laboratorio, programa de tinas). Están, con un orden propuesto que **falta decidir**, en una revisión interna.

---

## 8. Tus respuestas y lo que falta

| # | Tema | Cómo quedó |
|---|---|---|
| P1 | Tecnología | **A**: Node-RED + PostgreSQL + Power BI |
| P2 | Plazo y equipo | Referencia 11 de diciembre, sin recortar; la mayor parte del código la estructuro yo, como en el SCADA |
| P3 | Regla de peso | Delegada: 495 g por pieza, promedio del lote ≥ 500 g y verificación legal (4.2) |
| P4 | Rechazadas | Metal: destrucción. Bajo peso: reproceso aprobado, otro canal con peso real o destrucción (4.2) |
| P5 | Documentos vigentes | **Git** (1.2) |
| P6 | Lote y receta | Tamaño por receta; Q2 con RM-Q2-v3 según Git |
| P7 | Node-RED o Ignition | **Node-RED**; la idea de Ignition era tentativa. Falta ajustar los documentos del equipo (6.4) |
| P8 | Alcance | Mínimo **y** opcional |
| P9 | Pruebas | Tres computadores, con P1 y P2 reales |
| P10 | Etapas sin sensores | Captura a mano y simulador |
| P11 | Usuarios | Inicio de sesión con roles JQ, OP, CA, MT y CO, y usuarios de prueba |
| P12 | Cambios al SCADA | Nada antes del lunes 30; después, uno por uno y avisando antes |
| P13 | ERP | Primero el MES. Se dejan listos los mensajes; quién hace el ERP se decide después |
| P14 | Van Slyke, muestreo, destinos y precios | Escogidos y marcados como supuesto (4.8); los precios son desde el 26-nov los del modelo financiero (4.7) |

**Lo que falta confirmar** (no impide empezar):

| Qué | Con quién | Mientras tanto |
|---|---|---|
| ¿El peso de la inspección es neto o incluye el empaque? | P1 | Neto, con tara en cero |
| Datos de peso reales de P1, para calcular el peso objetivo | P1 | Datos simulados, marcados |
| ¿Se puede reprocesar cada queso, y con qué condiciones? | Calidad o quien haga ese papel; el profesor | El MES lo permite solo con aprobación |
| ¿En cuál computador corre el MES? ¿Está bien el reparto de 6.2? | Tú | En el tuyo |
| ¿Algo confirma que la pieza rechazada de verdad salió? | P1 | El MES compara los conteos y recibe las pruebas anotadas |
| ¿Se puede separar el metal con un segundo actuador y un depósito aparte? Sin eso no hay reproceso | P1 | Lo rechazado por bajo peso solo se destruye |
| ¿Calidad aprueba que una detección expulsada no retenga el turno? (4.2) | Calidad o quien haga ese papel; el profesor | No retiene; el lote queda pendiente con alerta |
| ¿Las copias del 13 de noviembre se van a subir a Git? | Tú y tu equipo | Manda lo que está en Git |

---

## Anexo A · Cosas que no cuadran entre documentos

| Tema | Lo que dicen | Efecto |
|---|---|---|
| Regla de peso | Ver H1 | Resuelta en 4.2; falta actualizar los documentos que dicen otra cosa |
| Sobrepeso meta 0,5 % | Incompatible con 495 g y 7 g de variación (simulada) | Revisar con datos reales |
| Tamaño de lote | 1.085 / 1.098 / 1.099 (Q1); 803 / 819 (Q2) | Por versión de receta |
| Receta Q2 | RM-Q2-v3 (README en Git) · v1 (SCADA) | Vale v3; cambiar el SCADA es S12 |
| SCADA y MES | El enunciado y los documentos del equipo dicen Ignition; las diapositivas de MES/ERP y el correo del 30-oct hablan de Node-RED | Decidido Node-RED; ajustar o explicar (6.4) |
| Alcance del MES | Minuta sin inventarios ni programación · casos y VSM con programa del día | Se incluye la programación del día; sin inventario contable |
| Tiempo de trazabilidad | < 5 min (minuta) · < 4 h (caso E11) | Probar contra < 5 min |
| Ciclo E16 | 9,4 s a mano (hoy) · 6,0 s con robot (en Git, la celda se compra en la **etapa 3** y con condiciones) | El ciclo ideal es un parámetro; el SCADA representa el futuro con robot |
| Simulación de planta del README | La propia sección advierte que dos salidas no son comparables y que la calidad de 97 % es un supuesto | No usar esos OEE como línea base |

## Anexo B · Palabras

| Término | En sencillo |
|---|---|
| Broker / MQTT | El «cartero» por el que SCADA y MES se mandan mensajes |
| QoS 1 | El mensaje llega al menos una vez (puede repetirse) |
| Retenido | El cartero guarda **el último** mensaje de ese asunto |
| OEE | De lo que se habría podido producir en el tiempo programado, cuánto salió bueno |
| Cpk | Qué tan lejos está el proceso de su límite, medido en su propia variación; 1,33 suele usarse como meta |
| Genealogía | De qué salió cada lote y a dónde fue |
| Receta maestra / de control | La oficial / la copia usada en un lote |
| B2MML | ISA-95 escrito en XML |
| Idempotente | Recibir dos veces lo mismo no cambia el resultado |

---

**Qué no está verificado:** todo se ha probado con registros simulados, sobre bases temporales, un Mosquitto temporal y las funciones del SCADA ejecutadas aparte; la pantalla no la han usado varias personas reales; contra tu SCADA solo comprobaste (26-nov) que llegan las órdenes y los paros, y no se ha reiniciado un SCADA real con pedidos del MES; nada se ha probado con P1, P2 ni un ERP; lo de 5.4 se probó con las funciones del SCADA y un Node-RED simulado, no con los equipos; el tablero de Power BI solo se abrió con una copia de prueba; de la copia, el 28-nov pasó la prueba sobre tus bases, pero no se ha restaurado sobre ellas; de las normas ISA solo se leyeron ediciones anteriores de 88.01, 95.00.01 y parte de 18.2, y no se afirma que el sistema las cumpla; no se revisaron los cambios posteriores a las normas colombianas citadas ni las reglas de peso para exportar, y la lectura que hago de ellas no es un concepto jurídico; el reproceso no está validado para ningún queso; los precios son los del modelo financiero de la quesería y los costos son una estimación, no el costo contable; la comparación con Git cubrió las cifras y afirmaciones que usa el MES, no cada página; y el comportamiento de la sesión persistente del broker hay que probarlo.
