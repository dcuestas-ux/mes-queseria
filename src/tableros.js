// Los archivos de los que leen los tableros de Power BI. El usuario escogió archivos (y no que Power BI entre a la
// base): así las cifras salen de los MISMOS cálculos que las pantallas y no hace falta otra contraseña. El MES calcula;
// Power BI solo suma y dibuja. Para poder juntar días sin promediar porcentajes, el OEE va con sus sumas.
// Reglas: lo que no se sabe va vacío, no en cero; un texto que venga de fuera no puede ser una fórmula si alguien abre
// el archivo en Excel; y llevan la plata, así que solo los prepara quien la puede ver.
'use strict';
const fs = require('fs');
const path = require('path');
const { resumenMes, turnosYParos, mesesConDatos, equiposConFallas } = require('./mes_negocio');
const { indicadoresDe, causasDe } = require('./hoy');
const { datosDeTinas, cuentaDeLote } = require('./costos');
const { historiaDeTarifas } = require('./tarifas');
const { filasDePerdidas } = require('./exportar_erp');
const { fichas } = require('./fichas');
const { diaDePlanta, parametros: leerParametros } = require('./comun');

const VERSION_FORMATO = 1;
const SIN_CAUSA = 'Sin causa anotada';

/* El formato de cada archivo: de aquí salen los CSV y también el modelo de Power BI (tools/generar_tableros.js), para
   que no puedan quedar distintos. Tipos: texto, entero, decimal, logico, fecha, fechahora */
const c = (nombre, tipo = 'texto') => ({ nombre, tipo });
const n = (...nombres) => nombres.map((x) => c(x, 'decimal'));
const e = (...nombres) => nombres.map((x) => c(x, 'entero'));
const l = (...nombres) => nombres.map((x) => c(x, 'logico'));
const ESQUEMA = {
    corte: [c('generado', 'fechahora'), c('datos_simulados', 'logico'), c('precios'), c('formato', 'entero')],
    meses: [c('mes'), c('nombre_mes'), ...l('en_curso', 'datos_simulados'), ...e('turnos_recibidos', 'turnos_esperados', 'turnos_cubiertos', 'turnos', 'turnos_aprobados',
        'ordenes_cerradas', 'ordenes_completas', 'paros_largos', 'paros_largos_con_causa'), ...n('disponible_kg', 'bloqueado_kg', 'horas_hasta_decidir')],
    calendario: [c('dia', 'fecha'), c('mes'), c('dia_del_mes', 'entero'), c('dia_semana')],
    produccion_dias: [c('dia', 'fecha'), c('mes'), ...e('turnos', 'turnos_sin_base', 'buenas', 'rechazadas'), ...n('paro_s', 'suma_programado_s', 'suma_marcha_s', 'suma_teorico_s',
        'suma_buenas', 'suma_procesadas')],
    paros_causas: [c('dia', 'fecha'), c('mes'), c('causa'), c('segundos', 'decimal')],
    paros_equipos: [c('dia', 'fecha'), c('mes'), c('equipo'), c('paros', 'entero'), c('segundos', 'decimal')],
    rechazos_causas: [c('dia', 'fecha'), c('mes'), c('causa'), c('piezas', 'entero')],
    ordenes: [c('mes'), c('orden'), c('producto'), ...e('meta', 'buenas', 'rechazadas', 'faltaron'), ...l('cerrada', 'anulada', 'completa', 'a_tiempo'), c('estado')],
    lotes: [c('lote'), c('mes'), c('dia', 'fecha'), c('producto'), c('nombre'), ...e('piezas', 'despachadas', 'quedan'), c('kg_que_quedan', 'decimal'), c('situacion'), c('estado_calidad'), c('vence', 'fecha')],
    perdidas: [c('mes'), c('orden_concepto', 'entero'), c('concepto'), c('piezas', 'entero'), ...n('minimo', 'maximo')],
    costo_lotes: [c('lote'), c('mes'), c('dia', 'fecha'), c('producto'), c('nombre'), ...n('litros', 'kg_queso', 'costo', 'costo_por_kg', 'costo_por_kg_estandar'), c('origen')],
    insumos: [c('mes'), c('insumo'), c('medida'), ...n('consumido', 'queda_hoy', 'alcanza_dias')],
    rendimiento_queso: [c('mes'), c('queso'), c('tinas', 'entero'), ...n('litros', 'kg')],
    indicadores: [c('id'), c('orden', 'entero'), c('grupo'), c('nombre'), c('objetivo'), c('definicion'), c('responsable'), c('recurso'), c('frecuencia'), c('referencia'), c('forma')]
};

// ───────── el archivo ─────────
const dosCifras = (x) => String(x).padStart(2, '0');
const enPlanta = (d) => new Date(d).toLocaleString('sv-SE', { timeZone: 'America/Bogota' }).replace(' ', 'T');
// una celda: formato internacional (punto decimal, fechas año-mes-día); Power BI lo lee diciéndole ese formato
function celda(x, tipo) {
    if (x === null || x === undefined) return '';
    if (tipo === 'logico') return x ? 'true' : 'false';
    if (tipo === 'entero') return Number.isFinite(x) ? String(Math.round(x)) : '';
    if (tipo === 'decimal') return Number.isFinite(x) ? String(Math.round(x * 1e6) / 1e6) : '';
    if (tipo === 'fecha') {
        const s = x instanceof Date ? diaDePlanta(x) : String(x).slice(0, 10);
        return /^\d{4}-\d{2}-\d{2}$/.test(s) ? s : '';
    }
    if (tipo === 'fechahora') return Number.isNaN(new Date(x).getTime()) ? '' : enPlanta(x);
    let s = String(x).replace(/[\r\n]+/g, ' ');
    if (/^[=+\-@\t]/.test(s)) s = "'" + s;
    return '"' + s.replace(/"/g, '""') + '"';
}
function aCsv(tabla, filas) {
    const columnas = ESQUEMA[tabla];
    const lineas = [columnas.map((x) => x.nombre).join(','), ...filas.map((f) => {
        for (const k of Object.keys(f)) if (!columnas.some((x) => x.nombre === k)) throw new Error(`la tabla ${tabla} no tiene la columna ${k}`);
        return columnas.map((x) => celda(f[x.nombre], x.tipo)).join(',');
    })];
    return lineas.join('\r\n') + '\r\n';
}

// ───────── los datos ─────────
const NOMBRE_MES = ['Enero', 'Febrero', 'Marzo', 'Abril', 'Mayo', 'Junio', 'Julio', 'Agosto', 'Septiembre', 'Octubre', 'Noviembre', 'Diciembre'];
const DIA_SEMANA = ['domingo', 'lunes', 'martes', 'miércoles', 'jueves', 'viernes', 'sábado'];
const nombreMes = (m) => `${NOMBRE_MES[Number(m.slice(5, 7)) - 1]} ${m.slice(0, 4)}`;

function calendarioDe(dias) {
    const orden = [...new Set(dias.filter(Boolean))].sort();
    if (!orden.length) return [];
    // de principio a fin del primer y del último mes, sin saltos: un día sin producción también es un dato
    const [a1, m1] = orden[0].split('-').map(Number), [a2, m2] = orden[orden.length - 1].split('-').map(Number);
    const r = [];
    for (let t = Date.UTC(a1, m1 - 1, 1, 12); t <= Date.UTC(a2, m2, 0, 12); t += 86400000) {
        const d = new Date(t);
        const dia = `${d.getUTCFullYear()}-${dosCifras(d.getUTCMonth() + 1)}-${dosCifras(d.getUTCDate())}`;
        r.push({ dia, mes: dia.slice(0, 7), dia_del_mes: d.getUTCDate(), dia_semana: DIA_SEMANA[d.getUTCDay()] });
    }
    return r;
}

// Devuelve { tabla: filas } con todos los meses que tienen datos
async function datosDeTableros(pool, almacen, { ahora = new Date() } = {}) {
    const t = Object.fromEntries(Object.keys(ESQUEMA).map((k) => [k, []]));
    const meses = (await mesesConDatos(pool, diaDePlanta(ahora))).slice().reverse();
    const precios = new Set();
    let simulado = false;
    for (const mes of meses) {
        const r = await resumenMes(pool, almacen, { mes, vePlata: true, ahora });
        const { validos, paros } = await turnosYParos(pool, almacen, mes);
        simulado = simulado || r.simulado;
        t.meses.push({
            mes, nombre_mes: nombreMes(mes), en_curso: r.en_curso, datos_simulados: r.simulado, turnos_recibidos: r.cobertura.turnos, turnos_esperados: r.cobertura.esperados,
            turnos_cubiertos: r.cobertura.cubiertos, turnos: r.decisiones.turnos.total, turnos_aprobados: r.decisiones.turnos.aprobados,
            ordenes_cerradas: r.resumen.ordenes_cerradas, ordenes_completas: r.resumen.ordenes_cumplidas, paros_largos: r.decisiones.paros.largos,
            paros_largos_con_causa: r.decisiones.paros.con_causa,
            // las existencias son las de HOY: solo tienen sentido en el mes en curso
            disponible_kg: r.en_curso ? r.resumen.disponible.kg : null, bloqueado_kg: r.en_curso ? r.resumen.bloqueado.kg : null, horas_hasta_decidir: r.decisiones.espera.horas_mediana
        });
        for (const d of r.produccion.dias) {
            const s = d.sumas || {};
            t.produccion_dias.push({ dia: d.dia, mes, turnos: d.turnos, turnos_sin_base: d.turnos_sin_base, buenas: d.buenas, rechazadas: d.rechazadas, paro_s: d.paro_s,
                suma_programado_s: s.programado, suma_marcha_s: s.marcha, suma_teorico_s: s.teorico, suma_buenas: s.buenas, suma_procesadas: s.procesadas });
            const del = validos.filter((x) => x.dia === d.dia), ids = new Set(del.map((x) => x.r.id));
            const susParos = paros.filter((x) => ids.has(x.turno));
            for (const x of causasDe(susParos).todas) t.paros_causas.push({ dia: d.dia, mes, causa: x.causa || SIN_CAUSA, segundos: x.segundos });
            for (const x of equiposConFallas(susParos)) t.paros_equipos.push({ dia: d.dia, mes, equipo: x.equipo, paros: x.paros, segundos: x.segundos });
            const causas = new Map();
            for (const x of del) {
                for (const [causa, piezas] of Object.entries((x.r.produccion && x.r.produccion.rechazos_por_causa) || {})) {
                    if (Number.isFinite(piezas)) causas.set(String(causa).slice(0, 60), (causas.get(String(causa).slice(0, 60)) || 0) + piezas);
                }
            }
            for (const [causa, piezas] of causas) t.rechazos_causas.push({ dia: d.dia, mes, causa, piezas });
        }
        for (const o of r.ordenes) {
            t.ordenes.push({ mes, orden: o.id, producto: o.producto, meta: o.meta, buenas: o.buenas, rechazadas: o.rechazadas, faltaron: o.faltan, cerrada: o.cerrada,
                anulada: o.anulada, completa: o.cumplida, a_tiempo: o.a_tiempo, estado: o.estado });
        }
        for (const x of r.producto.lotes) {
            t.lotes.push({ lote: x.id, mes, dia: diaDePlanta(new Date(x.empacado_en)), producto: x.producto, nombre: x.nombre, piezas: x.piezas, despachadas: x.despachadas, quedan: x.quedan,
                kg_que_quedan: x.quedan === null || !x.peso_g ? null : x.quedan * x.peso_g / 1000, situacion: x.grupo, estado_calidad: x.estado, vence: x.vence });
        }
        // las pérdidas ya vienen valoradas por el MES, con el precio que regía cuando pasó cada cosa
        if (r.perdidas) {
            precios.add(r.perdidas.como_precios);
            filasDePerdidas(r.perdidas).filter((x) => x.concepto !== 'Total')
                .forEach((x, i) => t.perdidas.push({ mes, orden_concepto: i + 1, concepto: x.concepto, piezas: x.piezas, minimo: x.min, maximo: x.max }));
        }
        for (const x of r.materiales.insumos) t.insumos.push({ mes, insumo: x.nombre, medida: x.medida, consumido: x.consumido, queda_hoy: x.queda, alcanza_dias: x.alcanza_dias });
        for (const x of r.materiales.rendimiento) t.rendimiento_queso.push({ mes, queso: x.nombre, tinas: x.tinas, litros: x.litros, kg: x.kg });
    }

    const historia = await historiaDeTarifas(pool);
    for (const d of await datosDeTinas(pool, almacen, 100000)) {
        const cuenta = cuentaDeLote(d, (concepto) => historia.fila(concepto, d.abierta));
        const dia = diaDePlanta(new Date(d.abierta));
        t.costo_lotes.push({ lote: d.id, mes: dia.slice(0, 7), dia, producto: d.producto, nombre: d.nombre, litros: d.litros, kg_queso: d.kg, costo: cuenta.costo,
            costo_por_kg: cuenta.costo_por_kg, costo_por_kg_estandar: cuenta.estandar.costo_por_kg, origen: d.origen });
    }

    fichas(await leerParametros(pool)).forEach((f, i) => t.indicadores.push({ ...f, orden: i + 1 }));
    t.calendario = calendarioDe([...t.produccion_dias, ...t.lotes, ...t.costo_lotes].map((x) => x.dia));
    // cada fila con mes tiene su mes en la tabla de meses, aunque ese mes no haya traído turnos (un lote de tina viejo)
    for (const mes of new Set([...t.calendario, ...t.costo_lotes].map((x) => x.mes))) if (!t.meses.some((x) => x.mes === mes)) t.meses.push({ mes, nombre_mes: nombreMes(mes) });
    t.meses.sort((a, b) => a.mes.localeCompare(b.mes));
    t.corte.push({ generado: ahora, datos_simulados: simulado, precios: [...precios].join(' y '), formato: VERSION_FORMATO });
    return t;
}

const LEEME = `Estos archivos los escribe el MES para los tableros de Power BI («Informes → Indicadores → Preparar los datos»).
No se editan a mano: el MES los reemplaza cada vez. Llevan cifras en pesos: trátalos como el informe del mes.
`;

// Primero se escriben todos aparte y después se cambian de nombre: Power BI no alcanza a leer uno a medias
function escribirTableros(carpeta, datos) {
    fs.mkdirSync(carpeta, { recursive: true });
    const nombres = Object.keys(ESQUEMA);
    try {
        for (const x of nombres) fs.writeFileSync(path.join(carpeta, x + '.csv.nuevo'), aCsv(x, datos[x]), 'utf8');
        for (const x of nombres) fs.renameSync(path.join(carpeta, x + '.csv.nuevo'), path.join(carpeta, x + '.csv'));
        fs.writeFileSync(path.join(carpeta, 'LEEME.txt'), LEEME, 'utf8');
    } finally {
        for (const x of nombres) fs.rmSync(path.join(carpeta, x + '.csv.nuevo'), { force: true });
    }
    return nombres.map((x) => ({ nombre: x + '.csv', filas: datos[x].length }));
}

module.exports = { ESQUEMA, VERSION_FORMATO, SIN_CAUSA, celda, aCsv, calendarioDe, datosDeTableros, escribirTableros };
