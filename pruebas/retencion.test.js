// Retenciones automáticas con las reglas tal como quedan instaladas, sobre un PostgreSQL temporal.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, pg, SALTAR, RAIZ } = require('./pg_temporal');
const { conTina, sinReglaDelDetector } = require('./tina_de_prueba');
const { evaluar } = require('../src/reglas');
const { crearAlmacen } = require('../src/almacen_memoria');
const { importar } = require('../src/importador');
const { proyectar } = require('../src/proyeccion');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const textos = (carpetas = ['tres_turnos', 'dia_tipico']) => carpetas.flatMap((d) => fs.readdirSync(path.join(BASE, d)).sort()
    .map((f) => fs.readFileSync(path.join(BASE, d, f), 'utf8')));
const turno = (carpeta, nombre) => JSON.parse(fs.readFileSync(path.join(BASE, carpeta, nombre + '.json'), 'utf8'));
const turnoA = () => turno('tres_turnos', 'TURNO-E16-20261123-0600');
const turnoC = () => turno('tres_turnos', 'TURNO-E16-20261123-2200');
const E = { rechazo_linea_g: 495, promedio_lote_min_g: 500, legal_t1_g: 485, legal_t1_max_pct: 2.5, legal_t2_g: 470 };
const SPEC = { Q1: E, Q2: E };

// reglas puras, sin base
async function motivosDe(registros, { tolerado = 0, verificaciones = [] } = {}) {
    const a = crearAlmacen();
    for (const t of registros) assert.notEqual((await importar(a, t, { simulado: true })).estado, 'rechazado');
    const p = await proyectar(a);
    const mapa = new Map((await a.vigentes()).filter((m) => m.tipo === 'registro_turno').map((m) => [m.id, m.registro]));
    return evaluar(p, mapa, SPEC, { descuadre_rechazos_tolerado: tolerado }, verificaciones);
}
const lotes = (motivos, regla) => [...new Set(motivos.filter((m) => !regla || m.regla === regla).map((m) => m.unidad))].sort();
const conPeso = (cambios, causas) => {
    const r = turnoC();
    const rechazos = causas || { 'Bajo peso': r.produccion.fallidas };          // que los dos conteos sigan cuadrando
    return JSON.stringify({ ...r, produccion: { ...r.produccion, rechazos_por_causa: rechazos },
        peso_inspeccion: { ...r.peso_inspeccion, aceptadas_bajo_limite_orden: 0, especificaciones_sincronizadas: true, minimo_g: 495, ...cambios } });
};

// ───────── metal: lo que se expulsa no retiene ─────────
test('una detección de metal que se expulsa ya no retiene: con los datos simulados solo queda el lote del límite de la orden', async () => {
    const todos = textos();
    assert.ok(todos.filter((t) => t.includes('"Metal detectado"')).length >= 5, 'hay detecciones de metal en todos los turnos');
    const m = await motivosDe(todos);
    assert.deepEqual(lotes(m), ['B-Q1-0237']);                 // el 0235 se cerró antes de que entrara el límite de 500 g
    assert.deepEqual([...new Set(m.map((x) => x.regla))], ['C-02']);
    assert.match(m[0].texto, /mínimo 500 g.*bajo 495 g.*205 piezas/);
});

test('si los dos conteos de rechazos no cuadran, en cualquier sentido, se retiene lo del turno', async () => {
    for (const diferencia of [1, -1]) {
        const a = turnoA();
        a.produccion.rechazos_por_causa['Metal detectado'] += diferencia;
        const m = await motivosDe([JSON.stringify(a)]);
        assert.deepEqual(lotes(m, 'C-01-CONTEO'), ['B-Q1-0231', 'B-Q1-0232'], String(diferencia));
        assert.match(m[0].texto, new RegExp(`contó 9 rechazos y la inspección informó ${9 + diferencia}`));
    }
});

test('el descuadre tolerado es un parámetro, y sin los contadores de la inspección no se compara', async () => {
    const a = turnoA();
    a.produccion.rechazos_por_causa['Metal detectado'] -= 1;
    assert.deepEqual(await motivosDe([JSON.stringify(a)], { tolerado: 1 }), []);
    a.produccion.calidad_origen = 'tomas_robot';
    assert.deepEqual(await motivosDe([JSON.stringify(a)]), []);
});

test('sin el parámetro del descuadre no se evalúa a ciegas', () => {
    assert.throws(() => evaluar({ turnos: [], ordenes: [] }, new Map(), SPEC, {}), /descuadre_rechazos_tolerado/);
});

// ───────── pruebas del detector y del expulsor ─────────
const v = (num, equipo, resultado, hecha_en) => ({ num, equipo, resultado, hecha_en });
const porPrueba = async (verificaciones) => lotes(await motivosDe(textos(), { verificaciones }), 'C-01-PRUEBA');
const TODOS = ['B-Q1-0231', 'B-Q1-0232', 'B-Q1-0233', 'B-Q1-0234', 'B-Q1-0235', 'B-Q1-0237', 'B-Q1-0241', 'B-Q2-0112'];

test('una falla retiene desde la última prueba buena hasta la siguiente que pasa', async () => {
    assert.deepEqual(await porPrueba([
        v(1, 'DETECTOR', 'CONFORME', '2026-11-23T18:00:00Z'), v(2, 'DETECTOR', 'NO_CONFORME', '2026-11-23T21:45:00Z'),
        v(3, 'DETECTOR', 'CONFORME', '2026-11-24T03:30:00Z')
    ]), ['B-Q1-0233', 'B-Q1-0234', 'B-Q1-0235']);
});

test('mientras no pase otra prueba, también se retiene lo que se produce después de la falla', async () => {
    assert.deepEqual(await porPrueba([
        v(1, 'EXPULSOR', 'CONFORME', '2026-11-25T09:00:00Z'), v(2, 'EXPULSOR', 'NO_CONFORME', '2026-11-25T16:00:00Z')
    ]), ['B-Q1-0241', 'B-Q2-0112']);
});

test('sin ninguna prueba buena anterior se retiene todo lo anterior', async () => {
    assert.deepEqual(await porPrueba([v(1, 'DETECTOR', 'NO_CONFORME', '2026-11-23T21:45:00Z')]), TODOS);
});

test('que el expulsor haya pasado no acota la falla del detector, y las pruebas buenas solas no retienen', async () => {
    assert.deepEqual(await porPrueba([
        v(1, 'EXPULSOR', 'CONFORME', '2026-11-25T09:00:00Z'), v(2, 'DETECTOR', 'NO_CONFORME', '2026-11-25T16:00:00Z')
    ]), TODOS);
    assert.deepEqual(await porPrueba([v(1, 'DETECTOR', 'CONFORME', '2026-11-23T18:00:00Z')]), []);
});

// ───────── peso (sin cambios) ─────────
test('una línea que rechaza por debajo de la regla, o un promedio que no llega, retienen', async () => {
    const baja = await motivosDe([conPeso({ limite_aplicado_g: 490 })]);
    assert.ok(lotes(baja, 'C-04-LINEA').length === 2);
    const barras = [{ desde_g: 496, n: 300 }, { desde_g: 498, n: 50 }];
    const corto = await motivosDe([conPeso({ histograma: barras, limite_aplicado_g: 495, tendencia: [] })]);
    assert.deepEqual([...new Set(corto.map((x) => x.regla))], ['C-04-PROMEDIO']);
});

test('si el histograma no permite saberlo, el peso no retiene solo (queda para que Calidad lo vea)', async () => {
    const dudoso = await motivosDe([conPeso({ histograma: [{ desde_g: 498, n: 100 }, { desde_g: 500, n: 100 }], limite_aplicado_g: 495, tendencia: [] })]);
    assert.deepEqual(dudoso, []);
});

test('un turno de ensayo no retiene nada', async () => {
    assert.deepEqual(await motivosDe([JSON.stringify({ ...turnoC(), datos_de_ensayo: true })]), []);
});

// ───────── con la base ─────────
let servidor, pool, almacen, calidad;
const estado = async () => Object.fromEntries((await pool.query('SELECT unidad::text AS u, estado FROM mes.estado_calidad ORDER BY 1')).rows.map((r) => [r.u, r.estado]));
const cuenta = async (tabla) => (await pool.query(`SELECT count(*)::int AS n FROM mes.${tabla}`)).rows[0].n;
const persona = async (u) => ({ persona: (await pool.query('SELECT id FROM mes.persona WHERE usuario = $1', [u])).rows[0].id });
const ultima = async (u) => (await pool.query('SELECT max(num)::int AS n FROM mes.decision_calidad WHERE unidad = $1', [u])).rows[0].n;
const meter = async (lista) => { for (const t of lista) await importar(almacen, t, { simulado: true }); };
const admin = (sql) => {
    const r = pg('psql', ['-X', '-w', '-q', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', String(servidor.puerto), '-U', 'postgres', '-d', 'mes_pruebas', '-c', sql],
        { encoding: 'utf8', env: { ...process.env, PGPASSWORD: servidor.claveAdmin } });
    assert.equal(r.status, 0, r.stderr);
};

test.before(async () => {
    if (SALTAR) return;
    const { conectar } = require('../src/conexion');
    calidad = require('../src/calidad');
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    await sinReglaDelDetector(servidor);          // aquí se prueban otras reglas (ver tina_de_prueba.js)
    pool = await conectar('pruebas', servidor.config);
    almacen = require('../src/almacen_pg').crearAlmacenPg(pool);
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

test('al sincronizar, lo que tuvo metal queda pendiente y a la vista; repetirlo no agrega nada', { skip: SALTAR }, async () => {
    await meter(textos(['tres_turnos']));
    await calidad.sincronizarLotes(pool, almacen);
    assert.deepEqual(await estado(), { 'B-Q1-0231': 'PENDIENTE', 'B-Q1-0233': 'PENDIENTE', 'B-Q1-0235': 'PENDIENTE', 'B-Q1-0237': 'RETENIDO' });
    const lista = await calidad.listarLotes(pool, almacen);
    assert.deepEqual(lista.filter((l) => l.alerta_metal).map((l) => l.id).sort(), ['B-Q1-0231', 'B-Q1-0233', 'B-Q1-0235', 'B-Q1-0237']);
    // con muchos lotes, lo reciente no puede quedar enterrado: van del más nuevo al más viejo
    assert.ok(lista.length > 1 && lista.every((l) => !Number.isNaN(Date.parse(l.cuando))), 'cada lote dice cuándo');
    assert.deepEqual(lista.map((l) => l.cuando), [...lista.map((l) => l.cuando)].sort().reverse());
    assert.ok(lista[0].cuando > lista[lista.length - 1].cuando, 'no están todos a la misma hora');
    assert.ok(lista.every((l) => !l.despacho.puede), 'pendiente no es despachable');
    const antes = [await cuenta('decision_calidad'), await cuenta('retencion_motivo')];
    assert.deepEqual(await calidad.sincronizarLotes(pool, almacen), { nuevos: 0, retenidos: 0 });
    assert.deepEqual([await cuenta('decision_calidad'), await cuenta('retencion_motivo')], antes);
});

test('una falla anotada retiene en el acto, una sola vez aunque se sincronice a la vez', { skip: SALTAR }, async () => {
    const op = await persona('op.prueba'), ca = await persona('ca.prueba');
    await calidad.registrarVerificacion(pool, ca, { equipo: 'DETECTOR', resultado: 'CONFORME', hecha_en: '2026-11-23T13:00' });   // hora de Colombia = 18:00 Z
    await calidad.registrarVerificacion(pool, op, { equipo: 'DETECTOR', resultado: 'NO_CONFORME', hecha_en: '2026-11-23T16:45', nota: 'no detectó el testigo' });
    await Promise.all(Array.from({ length: 4 }, () => calidad.sincronizarLotes(pool, almacen)));
    const e = await estado();
    assert.deepEqual([e['B-Q1-0231'], e['B-Q1-0233'], e['B-Q1-0234'], e['B-Q1-0235']], ['PENDIENTE', 'RETENIDO', 'RETENIDO', 'RETENIDO']);
    const repetidos = await pool.query(`SELECT unidad FROM mes.retencion_motivo WHERE regla = 'C-01-PRUEBA' GROUP BY unidad, evidencia HAVING count(*) > 1`);
    assert.deepEqual(repetidos.rows, []);
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM mes.decision_calidad WHERE unidad = 'B-Q1-0233'`)).rows[0].n, 2);
});

test('anotar después que ya pasó no cambia lo retenido, y lo que Calidad libera sabiendo el motivo no vuelve', { skip: SALTAR }, async () => {
    await conTina(servidor, 'B-Q1-0233');
    const ca = await persona('ca.prueba');
    await calidad.decidir(pool, ca, { unidad: 'B-Q1-0233', estado: 'LIBERADO', motivo: 'reinspeccionado pieza por pieza', visto: await ultima('B-Q1-0233') });
    const antes = await cuenta('retencion_motivo');
    await calidad.registrarVerificacion(pool, ca, { equipo: 'DETECTOR', resultado: 'CONFORME', hecha_en: '2026-11-23T22:30' });
    await calidad.sincronizarLotes(pool, almacen);
    assert.equal(await cuenta('retencion_motivo'), antes);
    assert.equal((await estado())['B-Q1-0233'], 'LIBERADO');
});

test('un motivo NUEVO sí vuelve a retener, y quien lo estaba mirando se entera', { skip: SALTAR }, async () => {
    const vistoAntes = await ultima('B-Q1-0233');
    await calidad.registrarVerificacion(pool, await persona('mt.prueba'),
        { equipo: 'EXPULSOR', resultado: 'NO_CONFORME', hecha_en: '2026-11-23T16:00', nota: 'el testigo no cayó al depósito' });
    await calidad.sincronizarLotes(pool, almacen);
    assert.equal((await estado())['B-Q1-0233'], 'RETENIDO');
    await assert.rejects(async () => calidad.decidir(pool, await persona('ca.prueba'),
        { unidad: 'B-Q1-0233', estado: 'LIBERADO', motivo: 'sin haber visto lo nuevo', visto: vistoAntes }), /cambió mientras lo veías/);
});

test('lo destruido se queda destruido aunque lleguen motivos nuevos', { skip: SALTAR }, async () => {
    await calidad.decidir(pool, await persona('ca.prueba'), { unidad: 'B-Q1-0235', estado: 'DESTRUIDO', motivo: 'metal sin fuente', visto: await ultima('B-Q1-0235') });
    const c = turnoC();
    c.produccion.fallidas += 4;                               // ahora además no cuadran los conteos
    await meter([JSON.stringify(c)]);
    await calidad.sincronizarLotes(pool, almacen);
    assert.equal((await estado())['B-Q1-0235'], 'DESTRUIDO');
});

test('las pruebas anotadas: solo Calidad dice que pasó, la historia no se borra y los datos se validan', { skip: SALTAR }, async () => {
    const op = await persona('op.prueba');
    await assert.rejects(() => calidad.registrarVerificacion(pool, op, { equipo: 'DETECTOR', resultado: 'CONFORME', hecha_en: '2026-11-23T05:00' }), /Solo Calidad/);
    await assert.rejects(() => calidad.registrarVerificacion(pool, op, { equipo: 'DETECTOR', resultado: 'NO_CONFORME', nota: 'x' }), /qué falló/);
    await assert.rejects(() => calidad.registrarVerificacion(pool, op, { equipo: 'BALANZA', resultado: 'NO_CONFORME', nota: 'no marca' }), /qué se probó/);
    await assert.rejects(() => calidad.registrarVerificacion(pool, op, { equipo: 'DETECTOR', resultado: 'NO_CONFORME', nota: 'no marca', hecha_en: 'ayer' }), /no son válidas/);
    await assert.rejects(() => pool.query('DELETE FROM mes.verificacion'), /permission denied|permiso denegado/);
    await assert.rejects(() => pool.query(`UPDATE mes.verificacion SET resultado = 'CONFORME'`), /permission denied|permiso denegado/);
    const lista = await calidad.listarVerificaciones(pool);
    assert.ok(lista.length >= 4 && lista.every((x) => x.persona));
});

// ───────── un solo actuador: el reproceso de lo rechazado queda cerrado ─────────
test('con un solo actuador, lo rechazado por bajo peso solo se destruye; si el metal sale aparte, se abre', { skip: SALTAR }, async () => {
    const ca = await persona('ca.prueba');
    // un lote aparte y sin retener: a estas alturas las fallas anotadas arriba retienen todos los demás
    await pool.query(`INSERT INTO mes.unidad (id, tipo, origen) VALUES ('L-ACTUADOR', 'LOTE_PRODUCTO', 'SIMULADO')`);
    const poner = (destino) => calidad.disponer(pool, ca, { unidad: 'L-ACTUADOR', causa: 'BAJO_PESO', destino, piezas: 4, motivo: 'piezas bajo peso del lote' });
    assert.equal(await calidad.metalSaleSeparado(pool), false);
    assert.deepEqual((await calidad.destinosPermitidos(pool, false, false)).BAJO_PESO, ['DESTRUCCION']);
    for (const destino of ['REPROCESO', 'OTRO_CANAL']) await assert.rejects(() => poner(destino), /mismo lado que las de metal/);
    await poner('DESTRUCCION');
    assert.equal((await calidad.panelPeso(pool, almacen)).entrada.recupera_pct, 0);
    await assert.rejects(() => pool.query(`INSERT INTO mes.parametro VALUES ('metal_sale_separado', 2, 1, 'x')`), /permission denied|permiso denegado/);
    admin("INSERT INTO mes.parametro (nombre, version, valor, nota) VALUES ('metal_sale_separado', 2, 1, 'prueba');");
    assert.deepEqual((await calidad.destinosPermitidos(pool, false, true)).BAJO_PESO, ['DESTRUCCION', 'OTRO_CANAL', 'REPROCESO']);
    await poner('REPROCESO');
    assert.equal((await calidad.panelPeso(pool, almacen)).entrada.recupera_pct, 70);
});

test('el detalle trae los motivos, y el lote que sigue en proceso aparece como tal', { skip: SALTAR }, async () => {
    const d = await calidad.detalle(pool, almacen, 'B-Q1-0237');
    assert.equal(d.en_proceso, true);
    assert.ok(d.motivos.some((m) => m.regla === 'C-02'));
    assert.equal(d.buenas, 474);
});

test('el panel de peso: tabla de opciones, turnos y valores que se salen de rango', { skip: SALTAR }, async () => {
    await meter(textos(['dia_tipico']));
    const x = await calidad.panelPeso(pool, almacen);
    assert.deepEqual([x.entrada.masa_kg, x.entrada.precio_kg, x.entrada.empaque_pct, x.entrada.limite_g], [549, 19500, 4, 495]);
    const a = x.opciones.find((o) => o.id === 'A');
    assert.deepEqual(a.frente_a_hoy.map((n) => Math.round(n / 1000)), [461, -107, -269]);
    assert.equal(x.turnos.length, 5);
    const c = x.turnos.find((t) => t.turno === 'TURNO-E16-20261123-2200');
    assert.equal(c.analisis.estable, false);
    assert.ok(c.sobrepeso.valor_min > 0 && c.sobrepeso.valor_max >= c.sobrepeso.valor_min);
    assert.deepEqual(x.turnos.find((t) => t.turno === 'TURNO-E16-20261125-1200').productos.slice().sort(), ['Q1', 'Q2']);
    for (const entrada of [{ media_g: 'abc' }, { desviacion_g: 0 }, { recupera_pct: 140 }, { masa_kg: -1 }]) {
        await assert.rejects(() => calidad.panelPeso(pool, almacen, entrada), /debe estar entre/, JSON.stringify(entrada));
    }
    assert.equal((await calidad.panelPeso(pool, almacen, { producto: 'Q2' })).entrada.masa_kg, 409.5);
});
