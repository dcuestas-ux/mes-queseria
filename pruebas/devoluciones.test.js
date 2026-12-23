// Devoluciones: lo que vuelve no se vende otra vez, lo que quedó en la planta se retiene y decide Calidad.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { conTina, sinReglaDelDetector } = require('./tina_de_prueba');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const archivos = ['tres_turnos', 'dia_tipico'].flatMap((d) => fs.readdirSync(path.join(BASE, d)).filter((f) => f.endsWith('.json') && /^(TURNO|ORDEN)-/.test(f)).map((f) => path.join(BASE, d, f)));
let servidor, pool, almacen, calidad, prod, corr, servicio, rastreo, negocio;
const LOTE = 'B-Q1-0233';
const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id', [usuario + '.prueba']);
    return { persona: r.rows[0].id, roles: r.rows[0].roles };
};
const uno = async (q, p = []) => (await pool.query(q, p)).rows[0];
const estado = async (u) => ((await uno('SELECT estado FROM mes.estado_calidad WHERE unidad::text = $1', [u])) || {}).estado || null;
const decidir = async (u, a) => calidad.decidir(pool, await sesion('ca'), { unidad: u, estado: a, motivo: 'decisión de la prueba', visto: (await uno('SELECT max(num)::int AS n FROM mes.decision_calidad WHERE unidad::text = $1', [u])).n });
const despachar = async (lote, remision, piezas) => prod.despachar(pool, await sesion('jq'), { lote, cliente: 'Cadena', remision, piezas });
const numeroDe = async (remision) => (await uno('SELECT num::int AS n FROM mes.despacho_vigente WHERE remision = $1', [remision])).n;
const enBodega = async (lote) => (await servicio.panelRastreo(pool, almacen, await sesion('jq'), lote)).despachables.find((x) => x.id === lote);
let despacho;
const volver = async (mas = {}, quien = 'op') => prod.devolver(pool, await sesion(quien), { despacho, piezas: 10, causa: 'DEVUELTO', motivo: 'empaques inflados', ...mas });

test.before(async () => {
    if (SALTAR) return;
    const { conectar } = require('../src/conexion');
    calidad = require('../src/calidad'); prod = require('../src/produccion'); corr = require('../src/correcciones');
    servicio = require('../src/servicio_produccion'); rastreo = require('../src/rastreo'); negocio = require('../src/mes_negocio');
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    await sinReglaDelDetector(servidor);          // aquí se prueban las devoluciones
    pool = await conectar('pruebas', servidor.config);
    almacen = require('../src/almacen_pg').crearAlmacenPg(pool);
    const { importar } = require('../src/importador');
    for (const f of archivos) await importar(almacen, fs.readFileSync(f, 'utf8'), { simulado: true });
    await calidad.sincronizarLotes(pool, almacen);
    await require('./tina_de_prueba').sinVencer(servidor);
    await conTina(servidor, LOTE, 'B-Q1-0231');
    await decidir(LOTE, 'LIBERADO');
    await despachar(LOTE, 'R-100', 100);
    despacho = await numeroDe('R-100');
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

test('solo vuelve lo que salió: ni más piezas, ni antes de salir, ni en el futuro, ni sin decir qué pasó', { skip: SALTAR }, async () => {
    await assert.rejects(() => volver({}, 'co'), /no puede anotar devoluciones/);
    await assert.rejects(() => volver({}, 'mt'), /no puede anotar devoluciones/);
    await assert.rejects(() => volver({ piezas: 101 }), /solo quedan 100 piezas por devolver/);
    await assert.rejects(() => volver({ piezas: 2.5 }), /enteras/);
    await assert.rejects(() => volver({ motivo: 'mal' }), /Escribe qué pasó/);
    await assert.rejects(() => volver({ causa: 'OTRA' }), /por qué volvió/);
    await assert.rejects(() => volver({ hora: '2026-11-20T08:00' }), /no puede ser anterior al despacho/);
    await assert.rejects(() => volver({ hora: '2099-01-01T08:00' }), /todavía no ha llegado/);
    await assert.rejects(() => volver({ despacho: 999999 }), /no existe o se anuló/);
    assert.equal(await estado(LOTE), 'LIBERADO', 'nada de lo rechazado cambió el lote');
});

test('al anotar la devolución lo que quedó en la planta se retiene, y lo devuelto no vuelve a las existencias', { skip: SALTAR }, async () => {
    const antes = await enBodega(LOTE);
    assert.deepEqual(await volver(), { lote: LOTE, piezas: 10 });
    assert.equal(await estado(LOTE), 'RETENIDO');
    const d = await uno('SELECT motivo, automatica FROM mes.decision_calidad WHERE unidad::text = $1 ORDER BY num DESC LIMIT 1', [LOTE]);
    assert.ok(d.automatica && /^Devolución de un cliente: 10 piezas de la remisión R-100/.test(d.motivo), d.motivo);
    await assert.rejects(() => despachar(LOTE, 'R-101', 1), /no lo ha liberado/);
    const despues = await enBodega(LOTE);
    assert.deepEqual([despues.piezas, despues.despachadas], [antes.piezas, antes.despachadas], 'lo devuelto sigue contando como despachado');
    await assert.rejects(() => volver({ piezas: 91 }), /solo quedan 90/);
    const r = await rastreo.rastrear(pool, LOTE);
    assert.deepEqual([r.despachos[0].devueltas, r.despachos[0].devoluciones.length, r.despachos[0].devoluciones[0].motivo], [10, 1, 'empaques inflados']);
});

test('un despacho con devolución no se anula ni se corrige, ni saltándose la pantalla', { skip: SALTAR }, async () => {
    const ca = await sesion('ca');
    const item = (await corr.corregibles(pool, ca, LOTE)).find((x) => x.id.startsWith('anular:'));
    await assert.rejects(() => corr.corregir(pool, ca, { unidad: LOTE, item: item.id, antes: item.actual, valor: null, motivo: 'se anotó mal' }), /tiene una devolución anotada/);
    await assert.rejects(() => pool.query(`INSERT INTO mes.anulacion_despacho (despacho, motivo, persona) VALUES ($1, 'porque sí', $2)`, [despacho, ca.persona]), /tiene una devolución anotada/);
    await assert.rejects(() => pool.query('DELETE FROM mes.devolucion'), /permission denied|permiso denegado/);
});

test('Calidad revisa y libera lo que quedó; lo del lote no vuelve a proceso, y lo hecho con él no sale', { skip: SALTAR }, async () => {
    await decidir(LOTE, 'LIBERADO');
    assert.equal((await enBodega(LOTE)).porque, '');
    await despachar(LOTE, 'R-102', 20);
    // el destino de lo devuelto se registra sin condenar lo demás; nada suyo vuelve a proceso
    const ca = await sesion('ca');
    await calidad.disponer(pool, ca, { unidad: LOTE, causa: 'DEVUELTO', destino: 'DESTRUCCION', piezas: 10, motivo: 'se destruyó lo devuelto' });
    assert.equal((await enBodega(LOTE)).porque, '');
    await despachar(LOTE, 'R-103', 5);
    await assert.rejects(() => calidad.disponer(pool, ca, { unidad: LOTE, causa: 'DEVUELTO', destino: 'REPROCESO', piezas: 1, motivo: 'reprocesar' }), /no permitido|no puede|no está permitido/i);
    await assert.rejects(() => calidad.disponer(pool, ca, { unidad: LOTE, causa: 'ESPECIFICACION', destino: 'REPROCESO', piezas: 1, motivo: 'reprocesar' }), /no puede volver a ser alimento/);
    // si algo de este lote se usa como material de otro, ese otro no se despacha
    await decidir('B-Q1-0231', 'LIBERADO');
    await pool.query(`INSERT INTO mes.genealogia (desde, hacia, registrado_por, origen) VALUES ($1, 'B-Q1-0231', $2, 'PERSONA')`, [LOTE, ca.persona]);
    await assert.rejects(() => despachar('B-Q1-0231', 'R-104', 1), new RegExp(`${LOTE} fue devuelto`));
    assert.match((await enBodega('B-Q1-0231')).porque, new RegExp(`${LOTE} fue devuelto`));
});

test('el informe del mes cuenta la devolución y nombra la retención que causó', { skip: SALTAR }, async () => {
    const mes = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }).slice(0, 7);
    const informe = await negocio.resumenMes(pool, almacen, { mes });
    assert.equal(informe.producto.devoluciones, 1);
    assert.ok(informe.decisiones.retenciones_automaticas.reglas.some((x) => x.nombre === 'Devolución de un cliente'), JSON.stringify(informe.decisiones.retenciones_automaticas.reglas));
});
