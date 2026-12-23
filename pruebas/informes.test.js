// El historial de informes de turno: están todos, con sus versiones y con lo que el MES sabe de cada turno.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { cuerpo, cambiosEntre } = require('../src/informes');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const archivos = ['tres_turnos', 'dia_tipico'].flatMap((d) => fs.readdirSync(path.join(BASE, d)).map((f) => path.join(BASE, d, f)));
const turnos = archivos.filter((f) => path.basename(f).startsWith('TURNO-')).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
let servidor, pool, almacen, calidad, informes, importar;

test.before(async () => {
    if (SALTAR) return;
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    pool = await require('../src/conexion').conectar('pruebas', servidor.config);
    almacen = require('../src/almacen_pg').crearAlmacenPg(pool);
    calidad = require('../src/calidad'); informes = require('../src/informes'); ({ importar } = require('../src/importador'));
    for (const f of archivos) await importar(almacen, fs.readFileSync(f, 'utf8'), { simulado: true, fuente: path.basename(f) });
    await calidad.sincronizarLotes(pool, almacen);
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

test('están todos los informes de turno, del más reciente al más antiguo, y solo los de turno', { skip: SALTAR }, async () => {
    const lista = await informes.listaInformes(pool);
    assert.deepEqual(lista.map((x) => x.id), [...turnos].sort((a, b) => Date.parse(b.inicio) - Date.parse(a.inicio)).map((x) => x.id));
    for (const x of lista) {
        const original = turnos.find((t) => t.id === x.id);
        assert.deepEqual([x.buenas, x.rechazadas, x.versiones, x.simulado], [original.produccion.buenas, original.produccion.fallidas, 1, true]);
        assert.ok(x.recibido instanceof Date);
    }
});

test('el informe trae lo del turno y lo que el MES sabe de él', { skip: SALTAR }, async () => {
    let conLotes = 0, conMotivos = 0;
    for (const t of turnos) {
        const d = await informes.detalleInforme(pool, almacen, t.id);
        assert.deepEqual([d.id, d.produccion.buenas, d.produccion.rechazadas], [t.id, t.produccion.buenas, t.produccion.fallidas]);
        assert.deepEqual(d.versiones.map((v) => [v.numero, v.vigente, v.fuente]), [[1, true, t.id + '.json']]);
        assert.equal(d.paros.length, (t.paros || []).length);
        conLotes += d.lotes.length ? 1 : 0;
        conMotivos += d.lotes.some((l) => l.motivos.length) ? 1 : 0;
    }
    assert.ok(conLotes > 0, 'algún turno tiene lotes');
    assert.ok(conMotivos > 0, 'algún turno dice por qué retuvo un lote');
    assert.equal(await informes.detalleInforme(pool, almacen, 'TURNO-E16-19990101-0000'), null);
});

test('el lote que se estaba empacando también se nombra, y se dice que todavía no está en calidad', { skip: SALTAR }, async () => {
    const d = await informes.detalleInforme(pool, almacen, 'TURNO-E16-20261123-0600');
    assert.deepEqual(d.lotes.map((l) => [l.id, l.en_calidad]), [['B-Q1-0231', true], ['B-Q1-0232', false]]);
});

test('si un informe llega corregido quedan las dos versiones y se dice qué cambió; repetirlo no agrega otra', { skip: SALTAR }, async () => {
    const original = turnos[0];
    const corregido = { ...original, responsable: 'Persona corregida', observaciones_supervisor: 'Se completó después' };
    assert.equal((await importar(almacen, JSON.stringify(corregido), { simulado: true, fuente: 'corregido.json' })).estado, 'corregido');
    assert.equal((await importar(almacen, JSON.stringify(corregido), { simulado: true })).estado, 'repetido');
    // el acuse que el SCADA anota después en su archivo no es una versión nueva
    assert.equal((await importar(almacen, JSON.stringify({ ...corregido, mes_ack: '2026-11-26T10:00:00Z' }), { simulado: true })).estado, 'repetido');
    const d = await informes.detalleInforme(pool, almacen, original.id);
    assert.equal(d.responsable, 'Persona corregida');
    assert.deepEqual(d.versiones.map((v) => [v.numero, v.vigente]), [[2, true], [1, false]]);
    assert.deepEqual(d.versiones[0].cambios.sort(), ['Observaciones', 'Responsable']);
    const enLista = (await informes.listaInformes(pool)).filter((x) => x.id === original.id);
    assert.deepEqual([enLista.length, enLista[0].versiones], [1, 2]);
});

test('la causa que alguien anotó en el MES aparece junto a su paro', { skip: SALTAR }, async () => {
    const t = turnos.find((x) => (x.paros || []).length);
    const paro = t.paros[0];
    const jq = (await pool.query(`SELECT id FROM mes.persona WHERE usuario = 'jq.prueba'`)).rows[0].id;
    await pool.query('INSERT INTO mes.paro_clasificacion (turno, equipo, desde, causa, persona) VALUES ($1, $2, $3, $4, $5)', [t.id, paro.equipo, paro.desde, 'LIMPIEZA', jq]);
    const d = await informes.detalleInforme(pool, almacen, t.id);
    assert.equal(d.paros.find((x) => x.equipo === paro.equipo && x.desde === paro.desde).causa.causa, 'Limpieza');
});

test('lo que no llega o llega con otra forma se muestra como sin dato, nunca como cero', () => {
    const r = cuerpo({ id: 'TURNO-X', inicio: '2026-11-20T05:00:00Z', fin: '2026-11-20T12:00:00Z', produccion: { buenas: 5, fallidas: 0 },
        oee: null, trabajadores: 'no es una lista', peso_inspeccion: 'x', gestion_alarmas: 7, paros_programados: {}, orden: 'x', ordenes_cerradas: [null, 3], paros: [1] });
    assert.deepEqual([r.indicadores.oee, r.produccion.plan, r.tiempos.programado, r.peso, r.paros_total], [null, null, null, null, null]);
    assert.deepEqual([r.trabajadores, r.ordenes, r.paros, r.paros_programados, r.alarmas.fichas], [[], [], [], [], []]);
    assert.equal(r.alarmas.hay_gestion, false);
    // un registro que no dice si el turno está completo no se da por completo
    assert.deepEqual([r.completo, r.provisional], [false, false]);
    assert.deepEqual([cuerpo({ id: 'A', datos_turno_completos: true }).completo, cuerpo({ id: 'B', datos_turno_completos: false }).provisional], [true, true]);
    assert.equal(r.produccion.rechazadas, 0, 'un cero que sí llegó se conserva');
});

test('las fichas de alarma se leen aunque vengan como texto o como lista', () => {
    const r = cuerpo({ id: 'T', produccion: {}, gestion_alarmas: { anunciadas: 2, fichas: [{ sistema: 'ABB', mensaje: 'sin respuesta', que_hacer: 'revisar el cable', causa_probable: ['cable', 'red'] }] } });
    assert.deepEqual([r.alarmas.fichas[0].que_hacer, r.alarmas.fichas[0].causa_probable, r.alarmas.fichas[0].consecuencia], [['revisar el cable'], ['cable', 'red'], []]);
    assert.deepEqual(cambiosEntre({ a: 1, mes_ack: 'x' }, { a: 1 }), []);
});

test('sin sesión la pantalla no entrega ningún informe', { skip: SALTAR }, async () => {
    const { crearPantalla } = require('../src/pantalla');
    const pantalla = crearPantalla({ entorno: 'pruebas', config: servidor.config, usuarios: path.join(servidor.tmp, 'no-existe.json') });
    const v = await pantalla.atender('conexion-1', { accion: 'informes', informe: turnos[0].id });
    assert.deepEqual([v.sesion, v.informes], [null, null]);
    await pantalla.cerrar();
});
