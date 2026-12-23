// La historia que usa «Demostración del MES.cmd», sobre la base TEMPORAL. Todo es simulado y pasa por las mismas reglas
// que la captura a mano. Queda así (docs/manual/Guion_demostracion_MES.pdf):
//   B-Q1-0231  con su tina y sus pruebas del detector, liberado y con un despacho: para devolver y rastrear
//   B-Q1-0233  su tina está hecha pero SIN unir, y no tiene pruebas que lo cubran: se arregla y se libera en vivo
//   B-Q1-0237  ya viene retenido por una regla: la ficha dice por qué
'use strict';
const calidad = require('../src/calidad');
const produccion = require('../src/produccion');
const { simularLote } = require('../src/simular_aguas_arriba');

const LISTO = 'B-Q1-0231', EN_VIVO = 'B-Q1-0233';
const enPlanta = (ms) => new Date(ms - 5 * 3600000).toISOString().slice(0, 16);

async function sesion(pool, usuario) {
    const r = await pool.query('SELECT x.id, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id', [usuario]);
    return { persona: r.rows[0].id, roles: r.rows[0].roles };
}

// correrVencimientos: ver sinVencer en pruebas/tina_de_prueba.js (la historia es de noviembre y si no, estaría vencida)
async function preparar(pool, almacen, correrVencimientos) {
    if ((await pool.query('SELECT nombre FROM mes.entorno')).rows[0].nombre !== 'pruebas') throw new Error('la historia de la demostración solo va en la base de pruebas');
    await calidad.sincronizarLotes(pool, almacen);
    await correrVencimientos();
    const { p } = await calidad.leer(pool, almacen);
    const lotes = new Map(calidad.todosLosLotes(p).map((l) => [l.id, l]));
    const ca = await sesion(pool, 'ca.prueba'), jq = await sesion(pool, 'jq.prueba');

    // pruebas del detector y del expulsor al comienzo del primer turno: cubren el primer lote y ya no el de la tarde
    const antes = enPlanta(Date.parse(lotes.get(LISTO).inicio) - 20 * 60000);
    for (const equipo of ['DETECTOR', 'EXPULSOR']) await calidad.registrarVerificacion(pool, ca, { equipo, resultado: 'CONFORME', hecha_en: antes, nota: 'patrones al inicio del turno (simulado)' });

    await simularLote(pool, { id: LISTO, producto: 'Q1', inicio: lotes.get(LISTO).inicio });
    const enVivo = await simularLote(pool, { id: EN_VIVO, producto: 'Q1', inicio: lotes.get(EN_VIVO).inicio, sin_unir: true });
    await calidad.sincronizarLotes(pool, almacen);

    const visto = (await pool.query('SELECT max(num)::int AS n FROM mes.decision_calidad WHERE unidad::text = $1', [LISTO])).rows[0].n;
    await calidad.decidir(pool, ca, { unidad: LISTO, estado: 'LIBERADO', motivo: 'controles conformes (simulado)', visto });
    await produccion.despachar(pool, jq, { lote: LISTO, cliente: 'Distribuidora de ejemplo', remision: 'R-DEMO-1', piezas: 300 });

    return { listo: LISTO, en_vivo: EN_VIVO, tina_sin_unir: enVivo.tina, hora_pruebas_en_vivo: enPlanta(Date.parse(lotes.get(EN_VIVO).inicio) - 20 * 60000) };
}

module.exports = { preparar, LISTO, EN_VIVO };
