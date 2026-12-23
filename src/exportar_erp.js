// El archivo del mes para el ERP: tablas CSV que abren en Excel y Power BI en español, y un JSON ordenado por temas
// (inspirado en los intercambios de ISA-95 entre el MES y el ERP; no se ha leído el texto de la norma y no se afirma
// que la cumpla). Funciones puras: reciben el informe ya calculado. Lo que no se sabe va vacío, no en cero.
'use strict';
const { desempenoDelMes } = require('./b2mml');

const PLANTA = 'America/Bogota';
const fechaHora = (d) => new Date(d).toLocaleString('sv-SE', { timeZone: PLANTA }).slice(0, 16);

/* Una celda para Excel en español: coma decimal y sin fórmulas escondidas. Un texto de fuera que empiece como una
   fórmula (=, +, -, @) se marca como texto; los números negativos no, porque son números */
function celda(x) {
    if (x === null || x === undefined) return '';
    if (typeof x === 'boolean') return x ? 'sí' : 'no';
    if (typeof x === 'number') return Number.isFinite(x) ? String(Math.round(x * 10000) / 10000).replace('.', ',') : '';
    let s = x instanceof Date ? fechaHora(x) : String(x);
    if (/^[=+\-@\t\r]/.test(s)) s = "'" + s;
    return /[;"\r\n]/.test(s) ? '"' + s.replace(/"/g, '""') + '"' : s;
}
// columnas: [[título, (fila) => valor]]. La marca de orden de bytes hace que Excel lea bien las tildes
const csv = (columnas, filas) => '﻿' + [columnas.map((c) => celda(c[0])).join(';'), ...filas.map((f) => columnas.map((c) => celda(c[1](f))).join(';'))].join('\r\n') + '\r\n';

function tablas(r) {
    const comunes = [['mes', () => r.mes], ['datos_simulados', () => r.simulado]];
    const t = (nombre, descripcion, columnas, filas) => ({ nombre: `mes-${r.mes}-${nombre}.csv`, descripcion, texto: csv([...comunes, ...columnas], filas) });
    const c = (titulo, campo) => [titulo, (f) => f[campo]];
    const lista = [
        t('tareas-erp', 'Lo que el ERP tendría que hacer', [c('prioridad', 'prioridad'), c('area', 'area'), c('tarea', 'tarea'), c('datos', 'datos')], r.tareas),
        t('produccion-por-dia', 'Producción de cada día (suma de sus turnos)', [c('dia', 'dia'), c('turnos', 'turnos'), c('piezas_buenas', 'buenas'), c('piezas_rechazadas', 'rechazadas'),
            c('plan_piezas', 'plan'), c('oee', 'oee'), c('disponibilidad', 'disponibilidad'), c('rendimiento', 'rendimiento'), c('calidad', 'calidad'), ['paro_min', (f) => f.paro_s / 60]], r.produccion.dias),
        t('ordenes', 'Órdenes del mes frente a su meta', [c('orden', 'id'), c('producto', 'producto'), c('estado', 'estado'), c('cerrada', 'cerrada'), c('a_tiempo', 'a_tiempo'),
            c('meta_piezas', 'meta'), c('buenas', 'buenas'), c('rechazadas', 'rechazadas'), c('buenas_que_faltaron', 'faltan'), c('cumplida_en_buenas', 'cumplida')], r.ordenes),
        t('lotes', 'Lotes empacados en el mes y cómo están hoy', [c('lote', 'id'), c('producto', 'producto'), c('nombre', 'nombre'), c('empacado', 'empacado_en'), c('piezas', 'piezas'),
            c('despachadas', 'despachadas'), c('quedan', 'quedan'), ['kg_que_quedan', (f) => (f.quedan === null || !f.peso_g ? null : f.quedan * f.peso_g / 1000)],
            c('estado_calidad', 'estado'), c('situacion', 'grupo'), c('vence', 'vence'), c('camara', 'camara')], r.producto.lotes),
        t('despachos', 'Despachos del mes', [c('fecha', 'en'), c('lote', 'lote'), c('producto', 'producto'), c('cliente', 'cliente'), c('remision', 'remision'), c('piezas', 'piezas')], r.producto.despachos.lista),
        t('materiales', 'Materia prima: leche, insumos y rendimiento', [c('material', 'material'), c('medida', 'medida'), c('entrada', 'entrada'), c('consumido', 'consumido'), c('queda_hoy', 'queda'), c('alcanza_dias_de_produccion', 'alcanza')], [
            { material: 'Leche cruda', medida: 'L', entrada: r.materiales.leche.litros, consumido: r.materiales.leche.usados_en_tina },
            ...r.materiales.insumos.map((i) => ({ material: i.nombre, medida: i.medida, consumido: i.consumido, queda: i.queda, alcanza: i.alcanza_dias })),
            ...r.materiales.rendimiento.map((x) => ({ material: `Queso obtenido: ${x.nombre}`, medida: 'kg', entrada: x.kg }))
        ]),
        t('decisiones', 'Decisiones del mes', [c('decision', 'que'), c('cantidad', 'n'), c('medida', 'medida')], filasDeDecisiones(r.decisiones))
    ];
    if (r.perdidas) {
        const p = r.perdidas;
        lista.push(t('perdidas', `Pérdidas estimadas ${r.perdidas.como_precios}`, [c('concepto', 'concepto'), c('piezas', 'piezas'), c('pesos_minimo', 'min'), c('pesos_maximo', 'max'), ['nota', () => `Estimado ${r.perdidas.como_precios}; el costo contable es del ERP`]], filasDePerdidas(p)));
    }
    return lista;
}

// los conceptos de la pérdida del mes, ya valorados; los usan el archivo para el ERP y los tableros
const filasDePerdidas = (p) => [
    { concepto: 'Piezas rechazadas', piezas: p.rechazos.piezas, min: p.rechazos.valor, max: p.rechazos.valor },
    { concepto: 'Queso regalado por sobrepeso', min: p.sobrepeso && p.sobrepeso.minimo, max: p.sobrepeso && p.sobrepeso.maximo },
    { concepto: 'Lotes destruidos o enviados a otro destino', piezas: p.desviado.piezas, min: p.desviado.valor, max: p.desviado.valor },
    { concepto: 'Leche rechazada al recibirla', min: p.leche_rechazada, max: p.leche_rechazada },
    { concepto: 'Menos lo recuperado', min: -p.recuperado.valor, max: -p.recuperado.valor },
    { concepto: 'Total', min: p.total.minimo, max: p.total.maximo }
];

function filasDeDecisiones(d) {
    const f = (que, n, medida = 'veces') => ({ que, n, medida });
    return [
        f('Retenciones automáticas del MES', d.retenciones_automaticas.decisiones),
        ...d.retenciones_automaticas.reglas.map((r) => f(r.regla ? `Regla ${r.regla}: ${r.nombre}` : `Retenido por el MES: ${r.nombre}`, r.lotes, 'lotes o partidas')),
        ...d.calidad.map((x) => f(`Calidad decidió: ${x.nombre}`, x.n)),
        f('Retenidos del mes sin decisión', d.espera.sin_decidir, 'lotes o partidas'),
        f('Horas desde la retención hasta decidir (mediana)', d.espera.horas_mediana, 'horas'),
        f('Turnos aprobados', d.turnos.aprobados, `de ${d.turnos.total}`),
        f('Horas desde el cierre hasta aprobar el turno (mediana)', d.turnos.horas_mediana, 'horas'),
        f('Paros largos con causa anotada', d.paros.con_causa, `de ${d.paros.largos}`),
        f('Acciones de la reunión creadas', d.acciones.creadas, 'acciones'),
        f('Acciones hechas', d.acciones.hechas, 'acciones'),
        f('Acciones vencidas', d.acciones.vencidas, 'acciones'),
        f('Avisos atendidos', d.avisos.atendidos, `de ${d.avisos.enviados}`),
        f('Horas en atender un aviso (mediana)', d.avisos.horas_mediana, 'horas'),
        f('Datos corregidos', d.correcciones, 'correcciones'),
        f('Lotes lentos explicados', d.explicaciones, 'explicaciones')
    ];
}

function jsonErp(r) {
    const { despachos, lotes, ...producto } = r.producto;
    return JSON.stringify({
        formato: 'mes-queseria/informe-mensual', version: 1, mes: r.mes, generado: r.generado, mes_en_curso: r.en_curso, datos_simulados: r.simulado,
        nota: 'Ordenado por temas como los intercambios entre MES y ERP de ISA-95 (no se ha leído el texto de la norma). Las cifras en pesos son estimaciones de gestión; el costo contable es del ERP.',
        cobertura_de_datos: r.cobertura,
        desempeno_de_produccion: { mes: r.produccion.mes, dia_tipico: r.produccion.dia_tipico, dias: r.produccion.dias, ordenes: r.ordenes, causas_de_paro: r.causas, equipos_con_fallas: r.equipos },
        consumo_y_materiales: r.materiales,
        inventario_y_calidad: { ...producto, lotes_del_mes: lotes, despachos },
        perdidas_estimadas: r.perdidas,
        decisiones: r.decisiones,
        tareas_para_el_erp: r.tareas
    }, null, 2) + '\n';
}

// La lista de archivos del mes, cada uno con su contenido
const archivosErp = (r) => [
    ...tablas(r).map((x) => ({ ...x, tipo: 'text/csv;charset=utf-8' })),
    { nombre: `mes-${r.mes}-desempeno.b2mml.xml`, descripcion: 'Desempeño del mes en B2MML (ISA-95 en XML), sin cifras en pesos', tipo: 'application/xml', texto: desempenoDelMes(r) },
    { nombre: `mes-${r.mes}.json`, descripcion: 'Todo el mes en un archivo, para que lo lea un programa', tipo: 'application/json', texto: jsonErp(r) }
];

module.exports = { archivosErp, celda, csv, filasDePerdidas };
