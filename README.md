# MES para una quesería

Sistema de ejecución de manufactura que sigue cada queso **desde la leche hasta el despacho**: recetas, lotes, limpieza de
equipos, liberación de calidad, inventario en cámaras, costos por lote e informe del mes. Se conecta por MQTT con el SCADA
de la línea de empaque y entrega datos a Power BI y al ERP.

> Proyecto académico (2026) sobre una empresa **ficticia**, Lácteos Fúquene S.A.S. Los datos son **simulados**; no se ha
> usado en una planta y sus reglas de calidad no las ha confirmado un responsable de calidad.

![Resumen del día](docs/manual/capturas/02-hoy.png)

## Arquitectura

```mermaid
flowchart LR
    S["SCADA de la línea"]
    B(("Broker MQTT"))
    M["MES<br/>Node-RED + JavaScript"]
    DB[("PostgreSQL")]
    BI["Power BI"]
    ERP["ERP<br/>CSV · JSON · B2MML"]
    S <--> B <--> M
    M <--> DB
    M --> BI
    M <--> ERP
```

## Qué hace

- **Trazabilidad** hacia atrás y hacia adelante: de qué leche e insumos salió cada lote y a dónde fue.
- **Calidad:** retenciones automáticas y liberación con historia que no se puede borrar.
- **Producción:** recetas aprobadas, pasos con sus condiciones, limpieza (CIP), silos, cámaras y vencimientos.
- **Órdenes y paros** enviados al SCADA, con acuse; el envío arranca apagado.
- **Negocio:** costo estimado por lote, informe del mes en PDF, cierre de mes y archivos para el ERP.
- **B2MML** validado contra los esquemas XSD oficiales, y tablero de **Power BI** generado por código.
- **Roles** (jefatura, operación, calidad, mantenimiento, costos) y copia de la base que se prueba restaurándola.

| Lotes y calidad | Informe del mes |
|---|---|
| ![Lotes](docs/manual/capturas/03-lotes.png) | ![Informe del mes](docs/manual/capturas/10-mes.png) |

## Tecnologías

Node-RED 5 · JavaScript (Node.js) · PostgreSQL 17 · Power BI · MQTT · B2MML · PowerShell · LaTeX

El modelo toma como referencia ISA-95, ISA-88 e ISA-18.2.

## Cómo verlo

Requisitos: Windows, Node.js, Node-RED 5 instalado globalmente y PostgreSQL 17.

```powershell
npm ci --ignore-scripts
```

```powershell
npm ci --ignore-scripts --prefix node-red
```

Después, doble clic en **`Demostración del MES.cmd`**: abre el MES con una historia simulada en una base temporal que se
borra al cerrar. El recorrido está en el [guion de la demostración](docs/manual/Guion_demostracion_MES.pdf).

## Pruebas

```powershell
npm run probar
```

Las pruebas de la base levantan un PostgreSQL temporal. Las que cruzan con el SCADA lo buscan en una carpeta
`scada-termoformadora` junto a esta, o en la variable `SCADA_DIR`.

## Documentación

- [Guía técnica](docs/Guia_tecnica.md)
- [Requisitos y diseño](docs/Requisitos_y_diseno_MES.md)
- [Manual operativo (PDF)](docs/manual/Manual_operativo_MES.pdf)

---

*The Business To Manufacturing Markup Language (B2MML) is used courtesy of MESA International.*
