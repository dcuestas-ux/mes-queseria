// La página «Hoy»: las cuentas del día se suman (no se promedian), los paros no se cuentan dos veces, los pendientes
// tienen responsable y las acciones de la reunión no se pierden.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { indicadoresDe, causasDe, union, resumenDeLotes, pendientesDeTurnos } = require('../src/hoy');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const archivos = ['tres_turnos', 'dia_tipico'].flatMap((d) => fs.readdirSync(path.join(BASE, d)).map((f) => path.join(BASE, d, f)));
const turnos = archivos.filter((f) => path.basename(f).startsWith('TURNO-')).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
const cerca = (a, b, margen = 0.0006) => assert.ok(Math.abs(a - b) <= margen, `${a} no está cerca de ${b}`);
let servidor, pool, almacen, calidad, hoy, importar;

const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id', [usuario + '.prueba']);
    return { persona: r.rows[0].id, roles: r.rows[0].roles };
};

test.before(async () => {
    if (SALTAR) return;
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    pool = await require('../src/conexion').conectar('pruebas', servidor.config);
    almacen = require('../src/almacen_pg').crearAlmacenPg(pool);
    calidad = require('../src/calidad'); hoy = require('../src/hoy'); ({ importar } = require('../src/importador'));
    for (const f of archivos) await importar(almacen, fs.readFileSync(f, 'utf8'), { simulado: true });
    await calidad.sincronizarLotes(pool, almacen);
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

test('con un solo turno, las cuentas del día dan lo mismo que su informe', () => {
    for (const t of turnos) {
        const x = indicadoresDe([t]);
        cerca(x.oee, t.oee.oee);
        cerca(x.disponibilidad, t.oee.disponibilidad);
        cerca(x.calidad, t.oee.calidad);
        assert.deepEqual([x.buenas, x.rechazadas, x.plan], [t.produccion.buenas, t.produccion.fallidas, t.produccion.plan]);
    }
});

test('con varios turnos se suman piezas y tiempos: no se promedian porcentajes', () => {
    const turno = (programado, marcha, buenas, fallidas, plan) => ({ tiempos_s: { programado, en_marcha: marcha }, ciclo_ideal_s: 6, produccion: { buenas, fallidas, plan } });
    // uno largo y bueno, y uno cortico y malo
    const x = indicadoresDe([turno(36000, 36000, 5700, 300, 6000), turno(600, 300, 10, 10, 100)]);
    cerca(x.oee, (5710 * 6) / 36600);                                  // 93,6 %, no el promedio de 95 % y 10 %
    cerca(x.calidad, 5710 / 6020);
    assert.equal(x.plan, 6100);
    // lo que falta no se inventa: el turno sin base queda por fuera del OEE y se dice; el plan incompleto no se muestra
    const y = indicadoresDe([turno(600, 300, 10, 10, 100), { produccion: { buenas: 50, fallidas: 0 } }]);
    assert.deepEqual([y.turnos, y.turnos_sin_base, y.buenas, y.plan], [2, 1, 60, null]);
    const nada = indicadoresDe([]);
    assert.deepEqual([nada.oee, nada.buenas, nada.rechazo_pct, nada.plan], [null, null, null, null]);
});

test('con muchos lotes por revisar se dice cuántos hay de cada cosa y unos ejemplos, no todos los números', () => {
    const lote = (i, nombre) => ({ id: 'OP-20261126-Q2-' + String(i).padStart(4, '0') + '-L01', nombre });
    assert.equal(resumenDeLotes([]), '');
    assert.equal(resumenDeLotes([{ id: 'A', nombre: 'x' }]), 'A');
    assert.equal(resumenDeLotes(['A', 'B', 'C', 'D', 'E'].map((id) => ({ id, nombre: 'x' }))), 'A, B, C, D y E');
    const muchos = Array.from({ length: 109 }, (_, i) => lote(i, i % 3 ? 'Queso doble crema 500 g' : 'Queso campesino 500 g'));
    const texto = resumenDeLotes(muchos);
    assert.equal(texto, `72 de queso doble crema 500 g y 37 de queso campesino 500 g. Por ejemplo: ${muchos.slice(0, 3).map((x) => x.id).join(', ')} y 106 más.`);
    assert.ok(texto.length < 200, 'cabe en dos o tres renglones: ' + texto.length);
});

test('con más de tres turnos del mismo pendiente queda un solo renglón, que lleva al primero', () => {
    const turnos = (n) => Array.from({ length: n }, (_, i) => ({ id: 'T-' + i, hora: `0${i}:00` }));
    const uno = (t) => ({ que: 'turno de las ' + t.hora, id: t.id }), varios = (n, horas) => ({ que: `${n} turnos`, detalle: horas });
    assert.deepEqual(pendientesDeTurnos([], uno, varios), []);
    assert.deepEqual(pendientesDeTurnos(turnos(3), uno, varios).map((x) => x.id), ['T-0', 'T-1', 'T-2']);
    assert.deepEqual(pendientesDeTurnos(turnos(7), uno, varios), [{ que: '7 turnos', detalle: '00:00, 01:00, 02:00 y 4 más', id: 'T-0' }]);
});

test('un paro de la banda y del robot a la misma hora se cuenta una sola vez', () => {
    const t = (min) => Date.parse('2026-11-20T10:00:00Z') + min * 60000;
    assert.equal(union([[t(0), t(10)], [t(0), t(10)], [t(5), t(12)], [t(20), t(21)]]), 13 * 60);
    const paro = (min, dur, causa) => ({ desde: new Date(t(min)).toISOString(), duracion_s: dur * 60, causa });
    const r = causasDe([paro(0, 10, 'Limpieza'), paro(0, 10, 'Limpieza'), paro(30, 4, 'Falla mecánica'), paro(50, 20, null),
        paro(80, 1, 'Otra'), paro(90, 7, 'Falta de material')]);
    assert.deepEqual(r.primeras, [{ causa: 'Limpieza', segundos: 600 }, { causa: 'Falta de material', segundos: 420 }, { causa: 'Falla mecánica', segundos: 240 }]);
    assert.equal(r.sin_anotar_s, 1200);
});

test('el día más reciente sale primero, con sus turnos, su comparación y la tendencia', { skip: SALTAR }, async () => {
    const x = await hoy.panelHoy(pool, almacen, await sesion('jq'));
    assert.deepEqual(x.dias, ['2026-11-25', '2026-11-23']);
    assert.deepEqual([x.dia, x.anterior.dia, x.turnos.length], ['2026-11-25', '2026-11-23', 2]);
    assert.deepEqual(x.tendencia.map((d) => d.dia), ['2026-11-23', '2026-11-25']);
    const delDia = turnos.filter((t) => t.inicio.startsWith('2026-11-25'));
    const ultimo = [...delDia].sort((a, b) => Date.parse(b.inicio) - Date.parse(a.inicio))[0];
    assert.deepEqual([x.ultimo_turno.id, x.ultimo_turno.oee], [ultimo.id, ultimo.oee.oee]);
    assert.equal(x.indicadores.buenas, delDia.reduce((s, t) => s + t.produccion.buenas, 0));
    const otro = await hoy.panelHoy(pool, almacen, await sesion('jq'), { dia: '2026-11-23' });
    assert.deepEqual([otro.dia, otro.anterior, otro.tendencia.length], ['2026-11-23', null, 1]);
    assert.equal((await hoy.panelHoy(pool, almacen, await sesion('jq'), { dia: 'cualquier cosa' })).dia, '2026-11-25');
});

test('cada pendiente dice quién responde, y una causa anotada en el MES entra a las primeras', { skip: SALTAR }, async () => {
    const jq = await sesion('jq');
    let x = await hoy.panelHoy(pool, almacen, jq, { dia: '2026-11-23' });
    assert.ok(x.retenidos > 0);
    assert.ok(x.pendientes.every((p) => p.que && p.quien && p.ir));
    assert.ok(x.pendientes.some((p) => p.grave && p.quien === 'Calidad' && p.id));
    assert.ok(x.pendientes.some((p) => /Completar el turno/.test(p.que)), 'hay un turno provisional ese día');
    assert.deepEqual(x.causas.primeras, []);
    const antes = x.causas.sin_anotar_s;
    const turno = turnos.find((t) => t.id === 'TURNO-E16-20261123-0600');
    for (const paro of turno.paros.filter((q) => q.desde === turno.paros[0].desde)) {
        await pool.query('INSERT INTO mes.paro_clasificacion (turno, equipo, desde, causa, persona) VALUES ($1, $2, $3, $4, $5)', [turno.id, paro.equipo, paro.desde, 'LIMPIEZA', jq.persona]);
    }
    x = await hoy.panelHoy(pool, almacen, jq, { dia: '2026-11-23' });
    assert.deepEqual(x.causas.primeras.map((c) => c.causa), ['Limpieza']);
    assert.ok(x.causas.sin_anotar_s < antes);
});

test('un turno de ensayo se lista pero no entra en las cuentas', { skip: SALTAR }, async () => {
    const jq = await sesion('jq');
    const antes = await hoy.panelHoy(pool, almacen, jq, { dia: '2026-11-25' });
    const ensayo = { ...turnos.find((t) => t.inicio.startsWith('2026-11-25')), id: 'TURNO-E16-20261125-2000', inicio: '2026-11-26T01:00:00Z', fin: '2026-11-26T03:00:00Z', datos_de_ensayo: true, orden: null, ordenes_cerradas: [], paros: [] };
    assert.equal((await importar(almacen, JSON.stringify(ensayo), { simulado: true })).estado, 'nuevo');
    const x = await hoy.panelHoy(pool, almacen, jq, { dia: '2026-11-25' });
    assert.equal(x.turnos.length, antes.turnos.length + 1);
    assert.deepEqual(x.indicadores, antes.indicadores);
});

test('las acciones tienen responsable y fecha; las cierra quien responde o la jefatura, y no se borran', { skip: SALTAR }, async () => {
    const jq = await sesion('jq'), op = await sesion('op'), ca = await sesion('ca'), mt = await sesion('mt');
    const manana = new Date(Date.now() + 86400000).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
    const buena = { texto: 'Revisar el sensor de la banda', responsable: mt.persona, para: manana, dia: '2026-11-25' };
    await assert.rejects(hoy.anotarAccion(pool, op, buena), /las anotan la jefatura/);
    await assert.rejects(hoy.anotarAccion(pool, jq, { ...buena, texto: 'x' }), /qué hay que hacer/);
    await assert.rejects(hoy.anotarAccion(pool, jq, { ...buena, responsable: '' }), /quién responde/);
    await assert.rejects(hoy.anotarAccion(pool, jq, { ...buena, responsable: 99999 }), /quién responde/);
    await assert.rejects(hoy.anotarAccion(pool, jq, { ...buena, para: '2020-01-01' }), /no puede ser anterior/);
    await assert.rejects(hoy.anotarAccion(pool, jq, { ...buena, para: '' }), /para cuándo/);
    await hoy.anotarAccion(pool, jq, buena);
    await hoy.anotarAccion(pool, ca, { ...buena, texto: 'Repetir la prueba de pH', responsable: ca.persona });

    let x = await hoy.panelHoy(pool, almacen, op);
    assert.deepEqual([x.acciones.length, x.puede_anotar, x.personas.length], [2, false, 0]);
    assert.ok(x.acciones.every((a) => !a.puedo_cerrar && !a.vencida));
    x = await hoy.panelHoy(pool, almacen, mt);
    const mia = x.acciones.find((a) => a.texto === buena.texto), ajena = x.acciones.find((a) => a !== mia);
    assert.deepEqual([mia.puedo_cerrar, ajena.puedo_cerrar, x.puede_anotar], [true, false, true]);
    await assert.rejects(hoy.cerrarAccion(pool, mt, { num: ajena.num, resultado: 'HECHA' }), /quien responde por ella/);
    await assert.rejects(hoy.cerrarAccion(pool, mt, { num: mia.num, resultado: 'DESCARTADA' }), /escribe por qué/);
    await hoy.cerrarAccion(pool, mt, { num: mia.num, resultado: 'HECHA' });
    await assert.rejects(hoy.cerrarAccion(pool, jq, { num: mia.num, resultado: 'HECHA' }), /ya estaba cerrada/);
    await hoy.cerrarAccion(pool, jq, { num: ajena.num, resultado: 'DESCARTADA', nota: 'se repitió ayer' });
    x = await hoy.panelHoy(pool, almacen, jq);
    assert.deepEqual(x.acciones.map((a) => a.resultado).sort(), ['DESCARTADA', 'HECHA']);
    await assert.rejects(pool.query('DELETE FROM mes.accion'), /permission denied|permiso denegado/);
    // la base también lo exige, aunque el programa fallara
    await assert.rejects(pool.query(`INSERT INTO mes.accion (dia, texto, responsable, para, creada_por) VALUES ('2026-11-25', 'sin permiso', $1, '2026-11-30', $1)`, [op.persona]), /las anotan|Las acciones/);
});

test('sin sesión la pantalla no entrega el resumen', { skip: SALTAR }, async () => {
    const { crearPantalla } = require('../src/pantalla');
    const pantalla = crearPantalla({ entorno: 'pruebas', config: servidor.config, usuarios: path.join(servidor.tmp, 'no-existe.json') });
    const v = await pantalla.atender('x', { accion: 'hoy' });
    assert.deepEqual([v.sesion, v.hoy], [null, null]);
    await pantalla.cerrar();
});
