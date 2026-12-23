// Arma el proyecto de Power BI (formato PBIP: modelo en TMDL e informe en PBIR) a partir de las MISMAS tablas que
// escribe el MES (ESQUEMA, en src/tableros.js), para que no puedan quedar distintos. No se edita a mano lo generado.
//   node tools/generar_tableros.js [--destino carpeta] [--datos "carpeta donde el MES deja los archivos"]
// Ojo: si cambias el tablero dentro de Power BI y lo guardas, volver a correr esto lo reemplaza.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { ESQUEMA } = require('../src/tableros');

const RAIZ = path.join(__dirname, '..');
const DESTINO = path.join(RAIZ, 'tableros');
// dónde deja el MES los datos. Power BI no admite rutas relativas: queda escrita la carpeta completa del MES donde se
// genera. Si la carpeta del MES se mueve, se vuelve a correr esto (o, sin perder cambios hechos en Power BI, se cambia
// en «Transformar datos → Editar parámetros → CarpetaDatos»)
const DATOS = path.join(DESTINO, 'datos');
const NOMBRE = 'Queseria';

// un identificador fijo para cada cosa: generar dos veces da exactamente lo mismo
const id = (texto) => {
    const h = crypto.createHash('sha1').update('mes-queseria|' + texto).digest('hex');
    return `${h.slice(0, 8)}-${h.slice(8, 12)}-4${h.slice(13, 16)}-a${h.slice(17, 20)}-${h.slice(20, 32)}`;
};

// ───────── nombres que se leen en Power BI ─────────
const TABLAS = {
    corte: 'Corte', meses: 'Meses', calendario: 'Calendario', produccion_dias: 'Producción por día', paros_causas: 'Paros por causa', paros_equipos: 'Fallas por equipo',
    rechazos_causas: 'Rechazos por causa', ordenes: 'Órdenes', lotes: 'Lotes empacados', perdidas: 'Pérdidas', costo_lotes: 'Costo por lote', insumos: 'Insumos',
    rendimiento_queso: 'Rendimiento por queso', indicadores: 'Indicadores'
};
const COLUMNAS = {
    generado: 'Generado', datos_simulados: 'Datos simulados', precios: 'Precios usados', formato: 'Formato', mes: 'Mes (año-mes)', nombre_mes: 'Mes', en_curso: 'Mes en curso',
    turnos_recibidos: 'Turnos recibidos', turnos_esperados: 'Turnos esperados', turnos_cubiertos: 'Turnos cubiertos', turnos: 'Turnos', turnos_aprobados: 'Turnos aprobados (cuenta)',
    ordenes_cerradas: 'Cerradas en el mes', ordenes_completas: 'Completas en el mes', paros_largos: 'Paros largos', paros_largos_con_causa: 'Paros largos con causa (cuenta)',
    disponible_kg: 'Disponible hoy (kg)', bloqueado_kg: 'Bloqueado hoy (kg)', horas_hasta_decidir: 'Horas hasta decidir (mediana)', dia: 'Día', dia_del_mes: 'Día del mes',
    dia_semana: 'Día de la semana', turnos_sin_base: 'Turnos sin datos para el OEE', buenas: 'Buenas', rechazadas: 'Rechazadas', paro_s: 'Paro (s)', causa: 'Causa',
    segundos: 'Segundos', equipo: 'Equipo', paros: 'Paros', piezas: 'Piezas', orden: 'Orden', producto: 'Producto', meta: 'Meta', faltaron: 'Faltaron', cerrada: 'Cerrada',
    anulada: 'Retirada o reemplazada', completa: 'Completa', a_tiempo: 'A tiempo', estado: 'Estado', lote: 'Lote', nombre: 'Nombre', despachadas: 'Despachadas', quedan: 'Quedan',
    kg_que_quedan: 'Kilos que quedan', situacion: 'Situación', estado_calidad: 'Estado de Calidad', vence: 'Vence', orden_concepto: 'Orden del concepto', concepto: 'Concepto',
    minimo: 'Mínimo', maximo: 'Máximo', litros: 'Litros', kg_queso: 'Queso (kg)', costo: 'Costo estimado', costo_por_kg: 'Costo por kg del lote', costo_por_kg_estandar: 'Costo por kg con el estándar',
    origen: 'Origen', insumo: 'Insumo', medida: 'Medida', consumido: 'Consumido', queda_hoy: 'Queda hoy', alcanza_dias: 'Alcanza (días)', queso: 'Queso', tinas: 'Tinas', kg: 'Kilos',
    id: 'Clave', grupo: 'Grupo', objetivo: 'Para qué sirve', definicion: 'Cómo se calcula', responsable: 'Responde', recurso: 'De dónde sale', frecuencia: 'Cada cuánto',
    referencia: 'Se compara con', forma: 'Cómo se muestra', suma_programado_s: 'Suma programado (s)', suma_marcha_s: 'Suma en marcha (s)', suma_teorico_s: 'Suma teórico (s)',
    suma_buenas: 'Suma buenas OEE', suma_procesadas: 'Suma procesadas OEE'
};
const PROPIOS = { 'ordenes.orden': 'Orden', 'indicadores.orden': 'Número', 'indicadores.nombre': 'Indicador', 'lotes.dia': 'Empacado', 'costo_lotes.dia': 'Abierto' };
const columnaDe = (tabla, c) => PROPIOS[`${tabla}.${c}`] || COLUMNAS[c] || c;
const OCULTAS = new Set(['suma_programado_s', 'suma_marcha_s', 'suma_teorico_s', 'suma_buenas', 'suma_procesadas', 'orden_concepto', 'formato']);

// ───────── las medidas: el MES calcula y aquí solo se junta ─────────
const P = "'Producción por día'";
const CON_BASE = `VAR p = SUM(${P}[Suma programado (s)])\nVAR m = SUM(${P}[Suma en marcha (s)])\nVAR q = SUM(${P}[Suma procesadas OEE])\n`;
const SI = 'RETURN IF(p > 0 && m > 0 && q > 0, ';
const PCT = '0.0 %;-0.0 %;0.0 %', UNO = '#,0.0', ENT = '#,0', PESOS = '\\$ #,0';
const MEDIDAS = {
    corte: [['Corte de los datos', `"Datos preparados el " & FORMAT(MAX(Corte[Generado]), "dd/MM/yyyy HH:mm") & IF(MAXX(Corte, IF(Corte[Datos simulados], 1, 0)) = 1, "  ·  CIFRAS SIMULADAS: no son datos de planta", "")`, null]],
    produccion_dias: [
        ['Disponibilidad', `${CON_BASE}${SI}MIN(1, DIVIDE(m, p)))`, PCT],
        ['Rendimiento de la línea', `${CON_BASE}${SI}MIN(1, DIVIDE(SUM(${P}[Suma teórico (s)]), m)))`, PCT],
        ['Calidad', `${CON_BASE}${SI}DIVIDE(SUM(${P}[Suma buenas OEE]), q))`, PCT],
        ['OEE', '[Disponibilidad] * [Rendimiento de la línea] * [Calidad]', PCT],
        ['Piezas buenas', `SUM(${P}[Buenas])`, ENT],
        ['Piezas rechazadas', `SUM(${P}[Rechazadas])`, ENT],
        ['Rechazo', 'DIVIDE([Piezas rechazadas], [Piezas buenas] + [Piezas rechazadas])', PCT],
        ['Horas en paro', `DIVIDE(SUM(${P}[Paro (s)]), 3600)`, UNO]
    ],
    paros_causas: [['Horas de paro', "DIVIDE(SUM('Paros por causa'[Segundos]), 3600)", UNO]],
    paros_equipos: [['Paros por falla', "SUM('Fallas por equipo'[Paros])", ENT], ['Horas en falla', "DIVIDE(SUM('Fallas por equipo'[Segundos]), 3600)", UNO]],
    rechazos_causas: [['Rechazadas por causa', "SUM('Rechazos por causa'[Piezas])", ENT]],
    ordenes: [
        ['Órdenes cerradas', "CALCULATE(COUNTROWS('Órdenes'), 'Órdenes'[Cerrada] = TRUE(), 'Órdenes'[Retirada o reemplazada] = FALSE())", ENT],
        ['Órdenes completas', "CALCULATE(COUNTROWS('Órdenes'), 'Órdenes'[Completa] = TRUE())", ENT]
    ],
    lotes: [['Lotes', "COUNTROWS('Lotes empacados')", ENT], ['Kilos sin despachar', "SUM('Lotes empacados'[Kilos que quedan])", UNO], ['Piezas empacadas', "SUM('Lotes empacados'[Piezas])", ENT]],
    perdidas: [
        // en el detalle por concepto, lo recuperado resta; el total nunca es negativo, como en el MES
        ['Pérdida mínima estimada', "IF(ISINSCOPE('Pérdidas'[Concepto]), SUM('Pérdidas'[Mínimo]), MAX(0, SUM('Pérdidas'[Mínimo])))", PESOS],
        ['Pérdida máxima estimada', "IF(ISINSCOPE('Pérdidas'[Concepto]), SUM('Pérdidas'[Máximo]), MAX(0, SUM('Pérdidas'[Máximo])))", PESOS]
    ],
    costo_lotes: [['Costo por kilo', "DIVIDE(CALCULATE(SUM('Costo por lote'[Costo estimado]), NOT ISBLANK('Costo por lote'[Costo estimado])), CALCULATE(SUM('Costo por lote'[Queso (kg)]), NOT ISBLANK('Costo por lote'[Costo estimado])))", PESOS]],
    insumos: [['Días que alcanza', 'MIN(Insumos[Alcanza (días)])', UNO]],
    rendimiento_queso: [['Kilos de queso por 100 L', "DIVIDE(SUM('Rendimiento por queso'[Kilos]), SUM('Rendimiento por queso'[Litros])) * 100", UNO]],
    meses: [
        ['Turnos con informe', 'DIVIDE(SUM(Meses[Turnos cubiertos]), SUM(Meses[Turnos esperados]))', PCT],
        ['Turnos aprobados', 'DIVIDE(SUM(Meses[Turnos aprobados (cuenta)]), SUM(Meses[Turnos]))', PCT],
        ['Paros largos con causa', 'DIVIDE(SUM(Meses[Paros largos con causa (cuenta)]), SUM(Meses[Paros largos]))', PCT],
        ['Queso disponible hoy (kg)', 'SUM(Meses[Disponible hoy (kg)])', UNO],
        ['Queso sin visto bueno hoy (kg)', 'SUM(Meses[Bloqueado hoy (kg)])', UNO],
        ['Horas hasta decidir', 'AVERAGE(Meses[Horas hasta decidir (mediana)])', UNO]
    ],
    // el valor de cada ficha según el mes escogido: así el resumen es una tabla con su referencia, como en el SCADA
    indicadores: [['Valor del mes', `VAR k = SELECTEDVALUE(Indicadores[Clave])
VAR t = SWITCH(k,
    "oee", FORMAT([OEE], "0.0 %"),
    "disponibilidad", FORMAT([Disponibilidad], "0.0 %"),
    "rendimiento", FORMAT([Rendimiento de la línea], "0.0 %"),
    "calidad", FORMAT([Calidad], "0.0 %"),
    "buenas", FORMAT([Piezas buenas], "#,0"),
    "rechazo", FORMAT([Rechazo], "0.0 %"),
    "paro", FORMAT([Horas en paro], "#,0.0") & " h",
    "paro_sin_causa", FORMAT([Paros largos con causa], "0 %"),
    "ordenes_completas", IF([Órdenes cerradas] > 0, FORMAT([Órdenes completas] + 0, "#,0") & " de " & FORMAT([Órdenes cerradas], "#,0"), BLANK()),
    "disponible", IF(ISBLANK([Queso disponible hoy (kg)]), BLANK(), FORMAT([Queso disponible hoy (kg)], "#,0") & " kg"),
    "bloqueado", IF(ISBLANK([Queso sin visto bueno hoy (kg)]), BLANK(), FORMAT([Queso sin visto bueno hoy (kg)], "#,0") & " kg"),
    "espera_calidad", IF(ISBLANK([Horas hasta decidir]), BLANK(), FORMAT([Horas hasta decidir], "#,0.0") & " h"),
    "perdida", IF(ISBLANK([Pérdida máxima estimada]), BLANK(), FORMAT([Pérdida mínima estimada], "\\$ #,0") & " a " & FORMAT([Pérdida máxima estimada], "\\$ #,0")),
    "costo_kg", IF(ISBLANK([Costo por kilo]), BLANK(), FORMAT([Costo por kilo], "\\$ #,0")),
    "rendimiento_queso", IF(ISBLANK([Kilos de queso por 100 L]), BLANK(), FORMAT([Kilos de queso por 100 L], "#,0.0")),
    "insumos_dias", IF(ISBLANK([Días que alcanza]), BLANK(), "el que menos: " & FORMAT([Días que alcanza], "#,0.0") & " días"),
    "cobertura", FORMAT([Turnos con informe], "0 %"),
    "turnos_aprobados", FORMAT([Turnos aprobados], "0 %"),
    BLANK())
RETURN IF(ISBLANK(k), BLANK(), IF(t = "" || ISBLANK(t), "sin dato", t))`, null]]
};
const RELACIONES = [
    ...['produccion_dias', 'paros_causas', 'paros_equipos', 'rechazos_causas', 'lotes', 'costo_lotes'].map((t) => [t, 'dia', 'calendario', 'dia']),
    ...['calendario', 'ordenes', 'perdidas', 'insumos', 'rendimiento_queso'].map((t) => [t, 'mes', 'meses', 'mes'])
];
const ORDENAR_POR = { 'meses.nombre_mes': 'mes', 'indicadores.nombre': 'orden', 'perdidas.concepto': 'orden_concepto' };

// ───────── el modelo (TMDL) ─────────
const citar = (x) => (/^[A-Za-z_][A-Za-z0-9_]*$/.test(x) ? x : `'${x.replace(/'/g, "''")}'`);
const TIPO_MODELO = { texto: 'string', entero: 'int64', decimal: 'double', logico: 'boolean', fecha: 'dateTime', fechahora: 'dateTime' };
const TIPO_M = { texto: 'type text', entero: 'Int64.Type', decimal: 'type number', logico: 'type logical', fecha: 'type date', fechahora: 'type datetime' };

function tablaTmdl(tabla) {
    const nombre = TABLAS[tabla];
    let t = `table ${citar(nombre)}\n\tlineageTag: ${id('tabla ' + tabla)}\n`;
    for (const [medida, dax, formato] of MEDIDAS[tabla] || []) {
        const lineas = dax.split('\n');
        t += lineas.length === 1 ? `\n\tmeasure ${citar(medida)} = ${dax}\n` : `\n\tmeasure ${citar(medida)} =\n${lineas.map((x) => '\t\t\t' + x).join('\n')}\n`;
        if (formato) t += `\t\tformatString: ${formato}\n`;
        t += `\t\tlineageTag: ${id('medida ' + medida)}\n`;
    }
    for (const c of ESQUEMA[tabla]) {
        t += `\n\tcolumn ${citar(columnaDe(tabla, c.nombre))}\n\t\tdataType: ${TIPO_MODELO[c.tipo]}\n`;
        if (c.tipo === 'fecha') t += '\t\tformatString: dd/MM/yyyy\n';
        if (c.tipo === 'fechahora') t += '\t\tformatString: dd/MM/yyyy HH:mm\n';
        if (c.tipo === 'entero') t += '\t\tformatString: #,0\n';
        if (c.tipo === 'decimal') t += `\t\tformatString: ${['minimo', 'maximo', 'costo', 'costo_por_kg', 'costo_por_kg_estandar'].includes(c.nombre) ? PESOS : '#,0.##'}\n`;
        if (OCULTAS.has(c.nombre)) t += '\t\tisHidden\n';
        const orden = ORDENAR_POR[`${tabla}.${c.nombre}`];
        if (orden) t += `\t\tsortByColumn: ${citar(columnaDe(tabla, orden))}\n`;
        t += `\t\tlineageTag: ${id(`columna ${tabla}.${c.nombre}`)}\n\t\tsummarizeBy: none\n\t\tsourceColumn: ${c.nombre}\n`;
    }
    const tipos = ESQUEMA[tabla].map((c) => `{"${c.nombre}", ${TIPO_M[c.tipo]}}`).join(', ');
    const m = ['let',
        `    Origen = Csv.Document(File.Contents(CarpetaDatos & "\\${tabla}.csv"), [Delimiter = ",", Encoding = 65001, QuoteStyle = QuoteStyle.Csv]),`,
        '    Encabezados = Table.PromoteHeaders(Origen, [PromoteAllScalars = true]),',
        '    Vacios = Table.ReplaceValue(Encabezados, "", null, Replacer.ReplaceValue, Table.ColumnNames(Encabezados)),',
        `    Tipos = Table.TransformColumnTypes(Vacios, {${tipos}}, "en-US")`,
        'in',
        '    Tipos'];
    t += `\n\tpartition ${citar(nombre)} = m\n\t\tmode: import\n\t\tsource =\n${m.map((x) => '\t\t\t\t' + x).join('\n')}\n`;
    return t;
}

function modelo(datos) {
    const f = {};
    f['definition.pbism'] = json({ $schema: 'https://developer.microsoft.com/json-schemas/fabric/item/semanticModel/definitionProperties/1.0.0/schema.json', version: '4.0' });
    f['definition/database.tmdl'] = 'database\n\tcompatibilityLevel: 1567\n';
    f['definition/model.tmdl'] = ['model Model', '\tculture: es-CO', '\tdefaultPowerBIDataSourceVersion: powerBI_V3', '\tsourceQueryCulture: es-CO', '',
        'annotation __PBI_TimeIntelligenceEnabled = 0', '', ...Object.keys(ESQUEMA).map((t) => `ref table ${citar(TABLAS[t])}`), ''].join('\n');
    f['definition/expressions.tmdl'] = `expression CarpetaDatos = "${datos.replace(/"/g, '""')}" meta [IsParameterQuery=true, Type="Text", IsParameterQueryRequired=true]\n\tlineageTag: ${id('CarpetaDatos')}\n`;
    f['definition/relationships.tmdl'] = RELACIONES.map(([t, c, u, d]) => `relationship ${id(`relación ${t}.${c} ${u}.${d}`)}\n\tfromColumn: ${citar(TABLAS[t])}.${citar(columnaDe(t, c))}\n\ttoColumn: ${citar(TABLAS[u])}.${citar(columnaDe(u, d))}\n`).join('\n');
    for (const t of Object.keys(ESQUEMA)) f[`definition/tables/${TABLAS[t]}.tmdl`] = tablaTmdl(t);
    return f;
}

// ───────── el informe (PBIR) ─────────
const json = (x) => JSON.stringify(x, null, 2) + '\n';
const ESQ = 'https://developer.microsoft.com/json-schemas/fabric/item/report/';
const entidad = (tabla) => ({ SourceRef: { Entity: TABLAS[tabla] } });
const col = (tabla, c) => ({ tipo: 'Column', tabla, nombre: columnaDe(tabla, c) });
const med = (tabla, nombre) => {
    if (!(MEDIDAS[tabla] || []).some((x) => x[0] === nombre)) throw new Error(`no existe la medida ${nombre} en ${tabla}`);
    return { tipo: 'Measure', tabla, nombre };
};
const campo = (x) => ({ [x.tipo]: { Expression: entidad(x.tabla), Property: x.nombre } });
const proyeccion = (x) => ({ field: campo(x), queryRef: `${TABLAS[x.tabla]}.${x.nombre}`, nativeQueryRef: x.nombre });
const literal = (v) => ({ expr: { Literal: { Value: v } } });

function visual(nombre, tipo, [x, y, ancho, alto], roles, { titulo, ordenar, descendente = false } = {}) {
    const v = { visualType: tipo, query: { queryState: Object.fromEntries(Object.entries(roles).map(([k, lista]) => [k, { projections: lista.map(proyeccion) }])) } };
    if (ordenar) v.query.sortDefinition = { sort: [{ field: campo(ordenar), direction: descendente ? 'Descending' : 'Ascending' }], isDefaultSort: false };
    if (titulo) v.visualContainerObjects = { title: [{ properties: { show: literal('true'), text: literal(`'${titulo.replace(/'/g, "''")}'`) } }] };
    if (tipo === 'slicer') v.objects = { data: [{ properties: { mode: literal("'Dropdown'") } }] };
    v.drillFilterOtherVisuals = true;
    return { $schema: ESQ + 'definition/visualContainer/2.0.0/schema.json', name: nombre, position: { x, y, z: 0, width: ancho, height: alto, tabOrder: y * 10 + Math.round(x / 10) }, visual: v };
}

// cada página: arriba, el mes y de cuándo son los datos
const cabecera = (p) => [
    visual(`${p}_mes`, 'slicer', [16, 12, 240, 64], { Values: [col('meses', 'nombre_mes')] }, { titulo: 'Mes' }),
    visual(`${p}_corte`, 'tableEx', [268, 12, 996, 64], { Values: [med('corte', 'Corte de los datos')] })
];
const PAGINAS = [
    ['resumen', 'Resumen del mes', [
        visual('resumen_indicadores', 'tableEx', [16, 88, 760, 616], { Values: [col('indicadores', 'grupo'), col('indicadores', 'nombre'), med('indicadores', 'Valor del mes'), col('indicadores', 'referencia')] },
            { titulo: 'Indicadores del mes y con qué se comparan', ordenar: col('indicadores', 'orden') }),
        visual('resumen_piezas', 'clusteredColumnChart', [788, 88, 476, 300], { Category: [col('calendario', 'dia')], Y: [med('produccion_dias', 'Piezas buenas'), med('produccion_dias', 'Piezas rechazadas')] },
            { titulo: 'Piezas por día', ordenar: col('calendario', 'dia') }),
        visual('resumen_dias', 'tableEx', [788, 400, 476, 304], { Values: [col('calendario', 'dia'), med('produccion_dias', 'OEE'), med('produccion_dias', 'Piezas buenas'), med('produccion_dias', 'Rechazo'), med('produccion_dias', 'Horas en paro')] },
            { titulo: 'Cada día', ordenar: col('calendario', 'dia') })
    ]],
    ['paros', 'Paros y rechazos', [
        visual('paros_causas', 'clusteredBarChart', [16, 88, 616, 340], { Category: [col('paros_causas', 'causa')], Y: [med('paros_causas', 'Horas de paro')] },
            { titulo: 'Horas de paro por causa, de mayor a menor', ordenar: med('paros_causas', 'Horas de paro'), descendente: true }),
        visual('paros_rechazos', 'clusteredBarChart', [648, 88, 616, 340], { Category: [col('rechazos_causas', 'causa')], Y: [med('rechazos_causas', 'Rechazadas por causa')] },
            { titulo: 'Piezas rechazadas por causa, de mayor a menor', ordenar: med('rechazos_causas', 'Rechazadas por causa'), descendente: true }),
        visual('paros_equipos', 'tableEx', [16, 440, 616, 264], { Values: [col('paros_equipos', 'equipo'), med('paros_equipos', 'Paros por falla'), med('paros_equipos', 'Horas en falla')] },
            { titulo: 'Fallas por equipo', ordenar: med('paros_equipos', 'Horas en falla'), descendente: true }),
        visual('paros_horas_dia', 'clusteredColumnChart', [648, 440, 616, 264], { Category: [col('calendario', 'dia')], Y: [med('produccion_dias', 'Horas en paro')] },
            { titulo: 'Horas en paro por día', ordenar: col('calendario', 'dia') })
    ]],
    ['plata', 'Pérdidas y costos', [
        visual('plata_barras', 'clusteredBarChart', [16, 88, 616, 300], { Category: [col('perdidas', 'concepto')], Y: [med('perdidas', 'Pérdida máxima estimada')] },
            { titulo: 'Pérdida estimada por concepto (valor máximo)', ordenar: med('perdidas', 'Pérdida máxima estimada'), descendente: true }),
        visual('plata_tabla', 'tableEx', [648, 88, 616, 300], { Values: [col('perdidas', 'concepto'), med('perdidas', 'Pérdida mínima estimada'), med('perdidas', 'Pérdida máxima estimada')] },
            { titulo: 'Pérdida estimada: es de gestión, no el costo contable', ordenar: col('perdidas', 'concepto') }),
        visual('plata_lotes', 'tableEx', [16, 400, 1248, 304], { Values: [col('costo_lotes', 'lote'), col('costo_lotes', 'nombre'), col('costo_lotes', 'litros'), col('costo_lotes', 'kg_queso'), col('costo_lotes', 'costo'), col('costo_lotes', 'costo_por_kg'), col('costo_lotes', 'costo_por_kg_estandar')] },
            { titulo: 'Costo estimado por lote de tina (sin mano de obra, energía ni sobrepeso)', ordenar: col('costo_lotes', 'lote') })
    ]],
    ['producto', 'Órdenes y producto', [
        visual('producto_ordenes', 'tableEx', [16, 88, 760, 616], { Values: [col('ordenes', 'orden'), col('ordenes', 'producto'), col('ordenes', 'meta'), col('ordenes', 'buenas'), col('ordenes', 'faltaron'), col('ordenes', 'completa'), col('ordenes', 'estado')] },
            { titulo: 'Órdenes frente a su meta en piezas buenas', ordenar: col('ordenes', 'faltaron'), descendente: true }),
        visual('producto_situacion', 'tableEx', [788, 88, 476, 220], { Values: [col('lotes', 'situacion'), med('lotes', 'Lotes'), med('lotes', 'Piezas empacadas'), med('lotes', 'Kilos sin despachar')] },
            { titulo: 'Lo empacado en el mes, como está hoy' }),
        visual('producto_rendimiento', 'tableEx', [788, 320, 476, 180], { Values: [col('rendimiento_queso', 'queso'), med('rendimiento_queso', 'Kilos de queso por 100 L')] }, { titulo: 'Rendimiento por queso' }),
        visual('producto_insumos', 'tableEx', [788, 512, 476, 192], { Values: [col('insumos', 'insumo'), col('insumos', 'medida'), med('insumos', 'Días que alcanza')] },
            { titulo: 'Insumos: días de producción que alcanzan', ordenar: med('insumos', 'Días que alcanza') })
    ]],
    ['fichas', 'Fichas de indicadores', [
        visual('fichas_tabla', 'tableEx', [16, 12, 1248, 692], { Values: ['grupo', 'nombre', 'objetivo', 'definicion', 'responsable', 'recurso', 'frecuencia', 'referencia'].map((c) => col('indicadores', c)) },
            { titulo: 'Ficha de cada indicador. Responsables y referencias: falta que cada área los confirme', ordenar: col('indicadores', 'orden') })
    ]]
];

function informe() {
    const f = {};
    f['definition.pbir'] = json({ $schema: ESQ + 'definitionProperties/2.0.0/schema.json', version: '4.0', datasetReference: { byPath: { path: `../${NOMBRE}.SemanticModel` } } });
    f['definition/version.json'] = json({ $schema: ESQ + 'definition/versionMetadata/1.0.0/schema.json', version: '2.0.0' });
    f['definition/report.json'] = json({ $schema: ESQ + 'definition/report/3.0.0/schema.json',
        themeCollection: { baseTheme: { name: 'CY24SU06', reportVersionAtImport: { visual: '2.0.0', page: '2.0.0', report: '3.0.0' }, type: 'SharedResources' } } });
    f['definition/pages/pages.json'] = json({ $schema: ESQ + 'definition/pagesMetadata/1.0.0/schema.json', pageOrder: PAGINAS.map((x) => x[0]), activePageName: PAGINAS[0][0] });
    for (const [pagina, titulo, visuales] of PAGINAS) {
        f[`definition/pages/${pagina}/page.json`] = json({ $schema: ESQ + 'definition/page/2.0.0/schema.json', name: pagina, displayName: titulo, displayOption: 'FitToPage', height: 720, width: 1280 });
        for (const v of [...(pagina === 'fichas' ? [] : cabecera(pagina)), ...visuales]) f[`definition/pages/${pagina}/visuals/${v.name}/visual.json`] = json(v);
    }
    return f;
}

// { ruta relativa: contenido } de todo el proyecto
function proyecto({ datos = DATOS } = {}) {
    const f = { [`${NOMBRE}.pbip`]: json({ $schema: 'https://developer.microsoft.com/json-schemas/fabric/pbip/pbipProperties/1.0.0/schema.json', version: '1.0', artifacts: [{ report: { path: `${NOMBRE}.Report` } }], settings: { enableAutoRecovery: true } }) };
    for (const [k, v] of Object.entries(modelo(datos))) f[`${NOMBRE}.SemanticModel/${k}`] = v;
    for (const [k, v] of Object.entries(informe())) f[`${NOMBRE}.Report/${k}`] = v;
    return f;
}

function generar(destino = DESTINO, opciones) {
    const f = proyecto(opciones);
    // se borra solo lo que este programa arma (no «datos» ni lo que Power BI guarde aparte)
    for (const parte of [`${NOMBRE}.SemanticModel/definition`, `${NOMBRE}.Report/definition`]) fs.rmSync(path.join(destino, parte), { recursive: true, force: true });
    for (const [ruta, contenido] of Object.entries(f)) {
        const completa = path.join(destino, ruta);
        fs.mkdirSync(path.dirname(completa), { recursive: true });
        fs.writeFileSync(completa, contenido, 'utf8');
    }
    return Object.keys(f);
}

module.exports = { proyecto, generar, DESTINO, DATOS, NOMBRE, TABLAS, MEDIDAS, PAGINAS, RELACIONES, columnaDe };

if (require.main === module) {
    const arg = (nombre) => { const i = process.argv.indexOf(nombre); return i > 0 ? process.argv[i + 1] : undefined; };
    const destino = arg('--destino') || DESTINO;
    console.log(`${generar(destino, { datos: arg('--datos') || DATOS }).length} archivos en ${destino}`);
}
