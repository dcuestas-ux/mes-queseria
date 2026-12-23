// Aprobar el turno (F-19): quién puede, qué lo impide, qué pide una explicación y qué pasa cuando llega otra versión.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { parosSinCausa } = require('../src/aprobacion');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const archivos = ['tres_turnos', 'dia_tipico'].flatMap((d) => fs.readdirSync(path.join(BASE, d)).map((f) => path.join(BASE, d, f)));
const turnos = archivos.filter((f) => path.basename(f).startsWith('TURNO-')).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
const PROVISIONAL = turnos.find((t) => t.datos_turno_completos === false);
const COMPLETO = turnos.find((t) => t.datos_turno_completos === true && (t.paros || []).some((p) => p.duracion_s > 300));
let servidor, pool, almacen, aprobacion, informes, hoy, importar;

const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id', [usuario + '.prueba']);
    return { persona: r.rows[0].id, roles: r.rows[0].roles };
};
const dia = (t) => new Date(t.inicio).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
const enLista = async (id) => (await informes.listaInformes(pool)).find((x) => x.id === id);
const pendientesDeAprobar = async (t) => (await hoy.panelHoy(pool, almacen, await sesion('jq'), { dia: dia(t) })).pendientes.filter((p) => p.id === t.id && /^Aprobar/.test(p.que));

test.before(async () => {
    if (SALTAR) return;
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    pool = await require('../src/conexion').conectar('pruebas', servidor.config);
    almacen = require('../src/almacen_pg').crearAlmacenPg(pool);
    aprobacion = require('../src/aprobacion'); informes = require('../src/informes'); hoy = require('../src/hoy'); ({ importar } = require('../src/importador'));
    for (const f of archivos) await importar(almacen, fs.readFileSync(f, 'utf8'), { simulado: true });
    await require('../src/calidad').sincronizarLotes(pool, almacen);
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

test('un paro cuenta como sin causa solo si pasa del mínimo y nadie la anotó', () => {
    const desde = '2026-11-23T10:00:00Z';
    const r = { paros: [{ equipo: 'Banda', desde, duracion_s: 600 }, { equipo: 'Robot', desde, duracion_s: 600 }, { equipo: 'Banda', desde: '2026-11-23T11:00:00Z', duracion_s: 200 }] };
    assert.equal(parosSinCausa(r, [], 5).length, 2);
    assert.equal(parosSinCausa(r, [{ equipo: 'Banda', desde: new Date(desde) }], 5).length, 1);
    assert.equal(parosSinCausa(r, [], undefined).length, 0);
    assert.equal(parosSinCausa({}, [], 5).length, 0);
});

test('un cierre provisional no se puede aprobar, y solo aprueba el jefe de quesería', { skip: SALTAR }, async () => {
    const jq = await sesion('jq'), ca = await sesion('ca'), op = await sesion('op');
    const r = await aprobacion.revisionTurno(pool, PROVISIONAL.id);
    assert.equal(r.se_puede, false);
    assert.ok(r.puntos.some((p) => p.como === 'no' && /provisional/.test(p.texto)));
    await assert.rejects(aprobacion.aprobarTurno(pool, jq, { turno: PROVISIONAL.id, huella: r.huella, observacion: 'se aprueba de todas formas' }), /provisional/);
    const c = await aprobacion.revisionTurno(pool, COMPLETO.id);
    for (const quien of [ca, op]) {
        await assert.rejects(aprobacion.aprobarTurno(pool, quien, { turno: COMPLETO.id, huella: c.huella, observacion: 'quiero aprobarlo yo' }), /jefe de quesería/);
    }
    await assert.rejects(aprobacion.aprobarTurno(pool, jq, { turno: 'TURNO-QUE-NO-HAY', huella: c.huella }), /no tiene informe/);
    assert.equal(await aprobacion.revisionTurno(pool, 'TURNO-QUE-NO-HAY'), null);
    assert.equal((await enLista(PROVISIONAL.id)).aprobacion, 'provisional');
    assert.equal((await pendientesDeAprobar(PROVISIONAL)).length, 0);
});

test('con paros sin causa hay que explicar; con la causa anotada, no', { skip: SALTAR }, async () => {
    const jq = await sesion('jq');
    const r = await aprobacion.revisionTurno(pool, COMPLETO.id);
    assert.ok(r.paros_sin_causa > 0);
    assert.equal(r.observacion_minima, 10);
    await assert.rejects(aprobacion.aprobarTurno(pool, jq, { turno: COMPLETO.id, huella: r.huella, observacion: 'ok' }), /paros sin causa/);
    await assert.rejects(aprobacion.aprobarTurno(pool, jq, { turno: COMPLETO.id, huella: 'a'.repeat(64), observacion: 'revisado con el turno' }), /versión nueva/);
    assert.equal((await enLista(COMPLETO.id)).aprobacion, 'por_aprobar');
    assert.equal((await pendientesDeAprobar(COMPLETO)).length, 1);
    // anotar la causa de cada paro largo quita la exigencia
    for (const p of COMPLETO.paros.filter((x) => x.duracion_s > 300)) {
        await pool.query('INSERT INTO mes.paro_clasificacion (turno, equipo, desde, causa, persona) VALUES ($1, $2, $3, $4, $5)', [COMPLETO.id, p.equipo, p.desde, 'LIMPIEZA', jq.persona]);
    }
    const con = await aprobacion.revisionTurno(pool, COMPLETO.id);
    assert.deepEqual([con.paros_sin_causa, con.observacion_minima, con.se_puede], [0, 0, true]);
    await aprobacion.aprobarTurno(pool, jq, { turno: COMPLETO.id, huella: con.huella });
    const despues = await aprobacion.revisionTurno(pool, COMPLETO.id);
    assert.deepEqual([despues.aprobada, despues.se_puede, despues.aprobaciones.length, despues.aprobaciones[0].version, despues.aprobaciones[0].vigente], [true, false, 1, 1, true]);
    await assert.rejects(aprobacion.aprobarTurno(pool, jq, { turno: COMPLETO.id, huella: con.huella }), /ya está aprobado/);
    assert.equal((await enLista(COMPLETO.id)).aprobacion, 'aprobado');
    assert.ok((await enLista(COMPLETO.id)).aprobado);
    assert.equal((await pendientesDeAprobar(COMPLETO)).length, 0);
});

test('si llega otra versión hay que volver a aprobar, y la aprobación anterior no se borra', { skip: SALTAR }, async () => {
    const jq = await sesion('jq');
    const nueva = { ...COMPLETO, observaciones_supervisor: 'Se corrigió una observación' };
    assert.equal((await importar(almacen, JSON.stringify(nueva), { simulado: true })).estado, 'corregido');
    assert.equal((await enLista(COMPLETO.id)).aprobacion, 'cambio');
    assert.equal((await enLista(COMPLETO.id)).aprobado, null);
    const [pendiente] = await pendientesDeAprobar(COMPLETO);
    assert.match(pendiente.detalle, /versión nueva/);
    const r = await aprobacion.revisionTurno(pool, COMPLETO.id);
    assert.equal(r.se_puede, true);
    assert.ok(r.puntos.some((p) => /versión anterior/.test(p.texto)));
    await aprobacion.aprobarTurno(pool, jq, { turno: COMPLETO.id, huella: r.huella, observacion: 'Revisada la corrección' });
    const x = await aprobacion.revisionTurno(pool, COMPLETO.id);
    assert.deepEqual(x.aprobaciones.map((a) => [a.version, a.vigente]), [[2, true], [1, false]]);
    await assert.rejects(pool.query('DELETE FROM mes.aprobacion_turno'), /permission denied|permiso denegado/);
});

test('un turno de ensayo no se aprueba; y se avisa de los lotes que Calidad no ha liberado', { skip: SALTAR }, async () => {
    const jq = await sesion('jq');
    const ensayo = { ...COMPLETO, id: 'TURNO-E16-20261125-2100', datos_de_ensayo: true, orden: null, ordenes_cerradas: [], paros: [] };
    await importar(almacen, JSON.stringify(ensayo), { simulado: true });
    const r = await aprobacion.revisionTurno(pool, ensayo.id);
    assert.equal(r.se_puede, false);
    await assert.rejects(aprobacion.aprobarTurno(pool, jq, { turno: ensayo.id, huella: r.huella }), /ensayo/);
    assert.equal((await enLista(ensayo.id)).aprobacion, 'ensayo');
    const conLotes = await aprobacion.revisionTurno(pool, COMPLETO.id, [{ id: 'L-A', en_calidad: true, estado: 'LIBERADO' }, { id: 'L-B', en_calidad: true, estado: 'RETENIDO' }, { id: 'L-C', en_calidad: false }]);
    const punto = conLotes.puntos.find((p) => /no ha liberado/.test(p.texto));
    assert.match(punto.texto, /L-B, L-C/);
    assert.doesNotMatch(punto.texto, /L-A/);
});

test('desde la pantalla se aprueba con la sesión del jefe, no con lo que diga el navegador', { skip: SALTAR }, async () => {
    const { guardar } = require('../scripts/usuarios');
    const { crearPantalla } = require('../src/pantalla');
    const usuarios = path.join(servidor.tmp, 'usuarios-pantalla.local.json');
    const clave = 'prueba-' + require('crypto').randomBytes(6).toString('hex');
    guardar(['jq.prueba', 'op.prueba'], clave, usuarios);
    const pantalla = crearPantalla({ entorno: 'pruebas', config: servidor.config, usuarios });
    const otro = turnos.find((t) => t.datos_turno_completos === true && t.id !== COMPLETO.id);
    await pantalla.atender('j', { accion: 'entrar', usuario: 'jq.prueba', clave });
    await pantalla.atender('o', { accion: 'entrar', usuario: 'op.prueba', clave });
    const ver = await pantalla.atender('j', { accion: 'informes', informe: otro.id });
    assert.equal(ver.informes.detalle.revision.se_puede, true);
    const datos = { turno: otro.id, huella: ver.informes.detalle.revision.huella, observacion: 'revisado en la reunión' };
    const no = await pantalla.atender('o', { accion: 'aprobar_turno', datos: { ...datos, persona: 1, roles: ['JQ'] }, vista: 'informes', informe: otro.id });
    assert.deepEqual([no.aviso.bien, no.hecho], [false, undefined]);
    const si = await pantalla.atender('j', { accion: 'aprobar_turno', datos, vista: 'informes', informe: otro.id });
    assert.deepEqual([si.aviso.texto, si.hecho, si.informes.detalle.revision.aprobada], ['Turno aprobado', true, true]);
    await pantalla.cerrar();
});
