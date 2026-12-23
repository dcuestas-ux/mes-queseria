// La pestaña «Tiempos»: junta los registros del SCADA con lo que las personas anotan (causa de paros y explicaciones).
'use strict';
const tiempos = require('./tiempos');
const { leer, todosLosLotes, Rechazo } = require('./calidad');

const ROLES_CAUSA = ['JQ', 'OP', 'MT'];
const ROLES_EXPLICAR = ['JQ', 'OP', 'MT', 'CA'];
const limpio = (t, n) => String(t === null || t === undefined ? '' : t).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);
const claveParo = (p) => [p.turno, p.equipo, new Date(p.desde).toISOString()].join('|');

async function causasRegistradas(pool) {
    // la última clasificación de cada paro; las anteriores quedan en la historia
    const r = await pool.query(`SELECT DISTINCT ON (c.turno, c.equipo, c.desde) c.turno::text AS turno, c.equipo, c.desde, c.causa, k.nombre AS causa_nombre,
            c.detalle, x.nombre AS persona
        FROM mes.paro_clasificacion c JOIN mes.causa_paro k ON k.codigo = c.causa JOIN mes.persona x ON x.id = c.persona
        ORDER BY c.turno, c.equipo, c.desde, c.num DESC`);
    return new Map(r.rows.map((f) => [claveParo(f), f]));
}

// Lo que se mide de las causas (F-12): lo pendiente y cuánto de lo clasificado es «otra»
function resumenCausas(paros, causas, umbralMin) {
    const largos = paros.filter((p) => p.duracion_s > umbralMin * 60);
    const clasificados = largos.filter((p) => causas.has(claveParo(p)));
    const otra = clasificados.filter((p) => causas.get(claveParo(p)).causa === 'OTRA').length;
    return {
        umbral_min: umbralMin, largos: largos.length, sin_clasificar: largos.length - clasificados.length,
        otra_pct: clasificados.length ? 100 * otra / clasificados.length : null
    };
}

async function panelTiempos(pool, almacen, { lote: pedido, referencia } = {}) {
    const { p, registros, parametros } = await leer(pool, almacen);
    const turnos = [...registros.values()];
    const nombres = new Map((await pool.query('SELECT id::text AS id, nombre FROM mes.producto')).rows.map((f) => [f.id, f.nombre]));
    const lista = todosLosLotes(p).map((l) => {
        const d = tiempos.descomponer(l, turnos);
        if (!d) return null;
        const q = (/^RM-(Q\d)\b/.exec(l.orden.receta || '') || [])[1];
        return {
            id: l.id, producto: nombres.get(q) || 'Producto sin identificar', piezas_programadas: l.piezas, buenas: l.buenas,
            rechazadas: l.rechazadas, inicio: l.inicio, fin: l.fin, orden: l.orden.id, a_tiempo: l.orden.a_tiempo,
            ventana_s: l.orden.ventana_s, simulado: l.orden.simulado, ...d
        };
    }).filter(Boolean);
    const lotes = tiempos.comparar(lista, parametros.duracion_fuera_de_lo_normal_pct).sort((a, b) => a.inicio.localeCompare(b.inicio));

    const causas = await causasRegistradas(pool);
    const conCausa = (x) => ({ ...x, clasificacion: causas.get(claveParo(x)) || null });
    const resumen = resumenCausas(p.paros, causas, parametros.paro_exige_causa_min);
    const notas = (await pool.query(`SELECT e.unidad::text AS unidad, e.texto, e.en, x.nombre AS persona
        FROM mes.explicacion_lote e JOIN mes.persona x ON x.id = e.persona ORDER BY e.num DESC`)).rows;
    const explicados = new Set(notas.map((n) => n.unidad));

    let detalle = null;
    const l = lotes.find((x) => x.id === pedido);
    if (l) {
        const otro = lotes.find((x) => x.id === referencia && x.id !== l.id && l.grupo.includes(x.id))
            || lotes.find((x) => x.id === l.referencia) || null;
        const dif = otro ? tiempos.diferencia(l, otro) : null;
        detalle = {
            ...l, comparado_con: otro ? otro.id : null, diferencia: dif, total_diferencia_s: otro ? l.duracion_s - otro.duracion_s : null,
            principal: dif ? tiempos.principal(dif) : null,
            paros: tiempos.parosDelLote(l, p.paros).map(conCausa),
            explicaciones: notas.filter((n) => n.unidad === l.id)
        };
    }
    return {
        lotes: lotes.map((x) => ({ ...x, explicado: explicados.has(x.id) })),
        detalle, resumen,
        pendientes: p.paros.filter((x) => x.duracion_s > resumen.umbral_min * 60 && !causas.has(claveParo(x)))
            .sort((a, b) => a.desde.localeCompare(b.desde)),
        causas: (await pool.query('SELECT codigo, nombre FROM mes.causa_paro ORDER BY (codigo = \'OTRA\'), nombre')).rows,
        umbral_pct: parametros.duracion_fuera_de_lo_normal_pct
    };
}

async function clasificarParo(pool, almacen, sesion, pedido) {
    if (!sesion.roles.some((r) => ROLES_CAUSA.includes(r))) throw new Rechazo('La causa de un paro la anotan el jefe de quesería, el operador o mantenimiento');
    const { p } = await leer(pool, almacen);
    // solo paros que existen en los registros: no se pueden inventar
    const paro = p.paros.find((x) => x.turno === pedido.turno && x.equipo === pedido.equipo && x.desde === pedido.desde);
    if (!paro) throw new Rechazo('Ese paro no está en los registros');
    const causa = String(pedido.causa || ''), detalle = limpio(pedido.detalle, 300);
    if (!(await pool.query('SELECT 1 FROM mes.causa_paro WHERE codigo = $1', [causa])).rowCount) throw new Rechazo('Escoge una causa');
    if (causa === 'OTRA' && detalle.length < 5) throw new Rechazo('Si es «otra», escribe cuál fue');
    await pool.query('INSERT INTO mes.paro_clasificacion (turno, equipo, desde, causa, detalle, persona) VALUES ($1, $2, $3, $4, $5, $6)',
        [paro.turno, paro.equipo, paro.desde, causa, detalle || null, sesion.persona]);
}

async function explicarLote(pool, sesion, pedido) {
    if (!sesion.roles.some((r) => ROLES_EXPLICAR.includes(r))) throw new Rechazo('Tu rol no anota explicaciones de lotes');
    const texto = limpio(pedido.texto, 500);
    if (texto.length < 10) throw new Rechazo('Explica con al menos 10 letras');
    const r = await pool.query(`INSERT INTO mes.explicacion_lote (unidad, texto, persona)
        SELECT id, $2, $3 FROM mes.unidad WHERE id::text = $1`, [String(pedido.lote), texto, sesion.persona]);
    if (!r.rowCount) throw new Rechazo('Ese lote no existe');
}

module.exports = { panelTiempos, clasificarParo, explicarLote, resumenCausas, ROLES_CAUSA, ROLES_EXPLICAR };
