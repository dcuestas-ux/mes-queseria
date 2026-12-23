// Una tina no puede tener dos lotes a la vez: la toma el que termina «Verificar la tina» y la suelta al anotar el corte.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const { levantar, SALTAR } = require('./pg_temporal');

let servidor, pool, calidad, prod;
const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id', [usuario + '.prueba']);
    return { persona: r.rows[0].id, roles: r.rows[0].roles };
};
const LECHE = {
    ruta: 'Ruta 3', litros: 4500, temperatura_c: 5, acidez_pct: 0.15, densidad: 1.031, grasa_pct: 3.6, proteina_pct: 3.2,
    alcohol: 'ESTABLE', antibioticos: 'NEGATIVO', adulteracion: 'NEGATIVO', hora: '2026-11-22T06:00'
};

test.before(async () => {
    if (SALTAR) return;
    const { conectar } = require('../src/conexion');
    calidad = require('../src/calidad'); prod = require('../src/produccion');
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    pool = await conectar('pruebas', servidor.config);
    await prod.aprobarReceta(pool, await sesion('ca'), { receta: 'RM-Q1', version: 3 });
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

test('mientras un lote no se haya cortado, otro no puede tomar la misma tina; al cortar o destruirlo, sí', { skip: SALTAR }, async () => {
    const op = await sesion('op'), ca = await sesion('ca');
    const leche = (await prod.recibirLeche(pool, op, LECHE)).id;
    const insumos = [];
    for (const material of ['CULTIVO_MESOFILO', 'CACL2', 'CUAJO']) {
        insumos.push((await prod.registrarInsumo(pool, op, { material, cantidad: 1000, lote_proveedor: 'P-1', vence: '2027-01-31', hora: '2026-11-22T05:00' })).id);
    }
    const abrir = (hora) => prod.abrirLoteTina(pool, op, {
        leches: [{ id: leche, litros: 100 }], insumos: insumos.map((id) => ({ id, cantidad: 1 })), pasteurizacion_c: 73, pasteurizacion_s: 16, hora
    });
    const paso = (lote, nombre, accion, hora) => prod.anotarPaso(pool, op, { lote, paso: nombre, accion, hora });
    const lavar = (inicio, fin) => prod.anotarLimpieza(pool, op, { equipo: 'TQ-301', resultado: 'CONFORME', inicio, fin });

    // abrir dos lotes sí se puede: ninguno ha tomado la tina todavía
    const a = await abrir('2026-11-22T08:00'), b = await abrir('2026-11-22T08:01');
    assert.equal(a.ocupada_por, null);
    assert.equal(b.ocupada_por, null);

    await lavar('2026-11-22T08:05', '2026-11-22T08:09');
    await paso(a.id, 'Verificar la tina', 'iniciar', '2026-11-22T08:10');
    await paso(a.id, 'Verificar la tina', 'terminar', '2026-11-22T08:15');

    // el segundo no puede tomarla, aunque se anote una limpieza nueva
    await lavar('2026-11-22T08:16', '2026-11-22T08:19');
    await paso(b.id, 'Verificar la tina', 'iniciar', '2026-11-22T08:20');
    await assert.rejects(() => paso(b.id, 'Verificar la tina', 'terminar', '2026-11-22T08:25'), new RegExp(`TQ-301 todavía tiene el lote ${a.id}`));

    // al abrir un tercero se avisa quién la tiene
    assert.equal((await abrir('2026-11-22T08:30')).ocupada_por, a.id);

    let hora = Date.parse('2026-11-22T13:20:00Z');                       // 08:20 en la planta
    const local = () => new Date((hora += 5 * 60000) - 5 * 3600000).toISOString().slice(0, 16);
    for (const nombre of ['Cargar la leche', 'Ajustar temperatura', 'Dosificar', 'Coagular y cortar']) {
        await paso(a.id, nombre, 'iniciar', local());
        await paso(a.id, nombre, 'terminar', local());
    }
    // cortado el primero, el segundo la toma (con una limpieza posterior al corte)
    await lavar('2026-11-22T09:10', '2026-11-22T09:20');
    await paso(b.id, 'Verificar la tina', 'terminar', '2026-11-22T09:25');

    // si el que la tiene se destruye antes del corte, la tina queda libre
    const c = await abrir('2026-11-22T09:30');
    assert.equal(c.ocupada_por, b.id);
    await paso(c.id, 'Verificar la tina', 'iniciar', '2026-11-22T09:31');
    await lavar('2026-11-22T09:32', '2026-11-22T09:34');
    await assert.rejects(() => paso(c.id, 'Verificar la tina', 'terminar', '2026-11-22T09:35'), /todavía tiene el lote/);
    await pool.query(`INSERT INTO mes.decision_calidad (unidad, estado, automatica, motivo) VALUES ($1, 'RETENIDO', true, 'prueba')`, [b.id]);
    const ultima = (await pool.query('SELECT max(num)::int AS n FROM mes.decision_calidad WHERE unidad = $1', [b.id])).rows[0].n;
    await calidad.decidir(pool, ca, { unidad: b.id, estado: 'DESTRUIDO', motivo: 'Se descarta en la prueba', visto: ultima });
    await paso(c.id, 'Verificar la tina', 'terminar', '2026-11-22T09:35');
});
