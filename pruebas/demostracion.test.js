// La historia de «Demostración del MES.cmd» tiene que seguir funcionando como dice su guion, aunque cambien las reglas.
// Si esta prueba falla, hay que corregir la historia o docs/manual/Guion_demostracion_MES.tex ANTES de exponer.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { sinVencer } = require('./tina_de_prueba');
const { preparar, LISTO, EN_VIVO } = require('../scripts/historia_demostracion');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const archivos = ['tres_turnos', 'dia_tipico'].flatMap((d) => fs.readdirSync(path.join(BASE, d)).filter((f) => f.endsWith('.json') && /^(TURNO|ORDEN)-/.test(f)).map((f) => path.join(BASE, d, f)));
let servidor, pool, almacen, calidad, prod, tiempos, historia;
const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id', [usuario + '.prueba']);
    return { persona: r.rows[0].id, roles: r.rows[0].roles };
};
const ficha = (id) => calidad.detalle(pool, almacen, id);
const liberar = async (id) => calidad.decidir(pool, await sesion('ca'), { unidad: id, estado: 'LIBERADO', motivo: 'controles conformes',
    visto: (await pool.query('SELECT max(num)::int AS n FROM mes.decision_calidad WHERE unidad::text = $1', [id])).rows[0].n });

test.before(async () => {
    if (SALTAR) return;
    const { conectar } = require('../src/conexion');
    calidad = require('../src/calidad'); prod = require('../src/produccion'); tiempos = require('../src/tiempos');
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    pool = await conectar('pruebas', servidor.config);
    almacen = require('../src/almacen_pg').crearAlmacenPg(pool);
    const { importar } = require('../src/importador');
    for (const f of archivos) await importar(almacen, fs.readFileSync(f, 'utf8'), { simulado: true });
    historia = await preparar(pool, almacen, () => sinVencer(servidor));
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

test('la historia arranca como dice el guion: uno liberado y despachado, uno frenado por dos cosas y uno retenido', { skip: SALTAR }, async () => {
    const listo = await ficha(LISTO);
    assert.deepEqual([listo.estado, listo.falta_tina, listo.falta_prueba, listo.despacho.puede], ['LIBERADO', false, null, true]);
    const vivo = await ficha(EN_VIVO);
    assert.deepEqual([vivo.estado, vivo.falta_tina], ['PENDIENTE', true]);
    assert.match(vivo.falta_prueba, /del detector se hizo más de 7 horas antes.*del expulsor se hizo más de 7 horas antes/);
    await assert.rejects(() => liberar(EN_VIVO), /no se sabe de qué tina salió/);
    const retenido = await ficha('B-Q1-0237');
    assert.equal(retenido.estado, 'RETENIDO');
    assert.ok(retenido.motivos.some((m) => m.regla === 'C-02' && /pasaron 205 piezas/.test(m.texto)), JSON.stringify(retenido.motivos));
});

test('los pasos en vivo del guion funcionan: unir, anotar las pruebas a la 13:40, liberar y devolver', { skip: SALTAR }, async () => {
    assert.equal(historia.hora_pruebas_en_vivo, '2026-11-23T13:40', 'es la hora que cita el guion');
    await prod.enlazarEmpaque(pool, await sesion('jq'), { lote: historia.tina_sin_unir, empacado: EN_VIVO });
    for (const equipo of ['DETECTOR', 'EXPULSOR']) await calidad.registrarVerificacion(pool, await sesion('ca'), { equipo, resultado: 'CONFORME', hecha_en: historia.hora_pruebas_en_vivo });
    await calidad.sincronizarLotes(pool, almacen);
    const vivo = await ficha(EN_VIVO);
    assert.deepEqual([vivo.falta_tina, vivo.falta_prueba], [false, null]);
    await liberar(EN_VIVO);
    assert.equal((await ficha(EN_VIVO)).despacho.puede, true);

    const num = (await pool.query(`SELECT num::int AS n FROM mes.despacho_vigente WHERE remision = 'R-DEMO-1'`)).rows[0].n;
    await prod.devolver(pool, await sesion('ca'), { despacho: num, piezas: 12, causa: 'DEVUELTO', motivo: 'empaques inflados al recibirlos' });
    assert.equal((await ficha(LISTO)).estado, 'RETENIDO');
});

test('las cifras de «por qué tardaron distinto» son las del guion', { skip: SALTAR }, async () => {
    const { p, registros } = await calidad.leer(pool, almacen);
    const turnos = [...registros.values()].filter((r) => r.tipo === 'registro_turno' && r.datos_de_ensayo !== true);
    const de = (id) => tiempos.descomponer(calidad.todosLosLotes(p).find((l) => l.id === id), turnos);
    const a = de(EN_VIVO), b = de(LISTO);
    const minutos = (s) => Math.round(s / 6) / 10;
    assert.equal(minutos(a.duracion_s - b.duracion_s), 42.7);
    assert.equal(minutos(a.partes.paro_no_programado - b.partes.paro_no_programado), 39.3);
});
