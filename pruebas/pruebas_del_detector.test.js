// Un lote no se libera ni se despacha sin una prueba buena del detector y otra del expulsor que lo cubran.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { conTina } = require('./tina_de_prueba');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const archivos = ['tres_turnos', 'dia_tipico'].flatMap((d) => fs.readdirSync(path.join(BASE, d)).filter((f) => f.endsWith('.json') && /^(TURNO|ORDEN)-/.test(f)).map((f) => path.join(BASE, d, f)));
let servidor, pool, almacen, calidad, prod, servicio;
const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id', [usuario + '.prueba']);
    return { persona: r.rows[0].id, roles: r.rows[0].roles };
};
const uno = async (q, p = []) => (await pool.query(q, p)).rows[0];
const estado = async (u) => ((await uno('SELECT estado FROM mes.estado_calidad WHERE unidad::text = $1', [u])) || {}).estado || null;
const falta = async (u) => (await uno('SELECT mes.falta_prueba($1) AS f', [u])).f;
const decidir = async (u, a) => calidad.decidir(pool, await sesion('ca'), { unidad: u, estado: a, motivo: 'decisión de la prueba', visto: (await uno('SELECT max(num)::int AS n FROM mes.decision_calidad WHERE unidad::text = $1', [u])).n });
const despachar = async (lote, remision) => prod.despachar(pool, await sesion('jq'), { lote, cliente: 'Cadena', remision, piezas: 5 });
const enPlanta = (ms) => new Date(ms - 5 * 3600000).toISOString().slice(0, 16);       // la hora como se escribe en la pantalla
const MIN = 60000, HORA = 60 * MIN;
async function probar(equipo, cuando, resultado = 'CONFORME') {
    await calidad.registrarVerificacion(pool, await sesion('ca'), { equipo, resultado, hecha_en: enPlanta(cuando), nota: resultado === 'CONFORME' ? '' : 'no respondió al patrón' });
    await calidad.sincronizarLotes(pool, almacen);
}
const horas = async (u) => {
    const { p } = await calidad.leer(pool, almacen);
    const l = calidad.todosLosLotes(p).find((x) => x.id === u);
    return { inicio: Date.parse(l.inicio), fin: Date.parse(l.fin) };
};
const admin = async (f) => {
    const c = new (require('pg').Client)({ host: '127.0.0.1', port: servidor.puerto, user: 'postgres', password: servidor.claveAdmin, database: 'mes_pruebas' });
    await c.connect();
    try { await f(c); } finally { await c.end(); }
};

test.before(async () => {
    if (SALTAR) return;
    const { conectar } = require('../src/conexion');
    calidad = require('../src/calidad'); prod = require('../src/produccion'); servicio = require('../src/servicio_produccion');
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    pool = await conectar('pruebas', servidor.config);
    almacen = require('../src/almacen_pg').crearAlmacenPg(pool);
    const { importar } = require('../src/importador');
    for (const f of archivos) await importar(almacen, fs.readFileSync(f, 'utf8'), { simulado: true });
    await calidad.sincronizarLotes(pool, almacen);
    await require('./tina_de_prueba').sinVencer(servidor);
    await conTina(servidor, 'B-Q1-0233', 'B-Q1-0241', 'B-Q1-0231');
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

test('la base guarda cuándo empezó cada lote del SCADA, y ponerse al día otra vez no repite', { skip: SALTAR }, async () => {
    const { inicio } = await horas('B-Q1-0233');
    assert.equal((await uno('SELECT inicio FROM mes.lote_inicio WHERE unidad::text = $1', ['B-Q1-0233'])).inicio.getTime(), inicio);
    const antes = (await uno('SELECT count(*)::int AS n FROM mes.lote_inicio')).n;
    await calidad.sincronizarLotes(pool, almacen);
    assert.equal((await uno('SELECT count(*)::int AS n FROM mes.lote_inicio')).n, antes);
    await assert.rejects(() => pool.query('DELETE FROM mes.lote_inicio'), /permission denied|permiso denegado/);
});

test('sin pruebas no se libera ni con concesión, y la pantalla dice qué falta; retener sí se puede', { skip: SALTAR }, async () => {
    const patron = /no hay una prueba del detector hecha antes de empezar; no hay una prueba del expulsor hecha antes de empezar/;
    await assert.rejects(() => decidir('B-Q1-0233', 'LIBERADO'), patron);
    await assert.rejects(() => decidir('B-Q1-0233', 'CONCESION'), patron);
    assert.match((await calidad.detalle(pool, almacen, 'B-Q1-0233')).falta_prueba, patron);
    await decidir('B-Q1-0231', 'RETENIDO');
    assert.equal(await estado('B-Q1-0231'), 'RETENIDO');
});

test('una prueba se anota con su hora: vacía no se acepta', { skip: SALTAR }, async () => {
    await assert.rejects(async () => calidad.registrarVerificacion(pool, await sesion('ca'), { equipo: 'DETECTOR', resultado: 'CONFORME' }), /Escribe cuándo se hizo la prueba/);
});

test('no cubre una prueba hecha después de producir, ni una de más de 7 horas antes; hacen falta las dos', { skip: SALTAR }, async () => {
    const { inicio, fin } = await horas('B-Q1-0233');
    for (const equipo of ['DETECTOR', 'EXPULSOR']) await probar(equipo, fin + 3 * MIN);
    await assert.rejects(() => decidir('B-Q1-0233', 'LIBERADO'), /no hay una prueba del detector hecha antes de empezar/);
    for (const equipo of ['DETECTOR', 'EXPULSOR']) await probar(equipo, inicio - 8 * HORA);
    await assert.rejects(() => decidir('B-Q1-0233', 'LIBERADO'), /del detector se hizo más de 7 horas antes/);
    await probar('DETECTOR', inicio - 30 * MIN);
    const f = await falta('B-Q1-0233');
    assert.match(f, /la prueba del expulsor se hizo más de 7 horas antes/);
    assert.doesNotMatch(f, /del detector/);
    await probar('EXPULSOR', inicio - 20 * MIN);
    assert.equal(await falta('B-Q1-0233'), null);
    await decidir('B-Q1-0233', 'LIBERADO');
    await despachar('B-Q1-0233', 'R-1');
});

test('si la última prueba antes de empezar no pasó, no cubre hasta que otra pase', { skip: SALTAR }, async () => {
    const { inicio } = await horas('B-Q1-0241');
    for (const equipo of ['DETECTOR', 'EXPULSOR']) await probar(equipo, inicio - 30 * MIN);
    assert.equal(await falta('B-Q1-0241'), null);
    await probar('DETECTOR', inicio - 10 * MIN, 'NO_CONFORME');
    assert.match(await falta('B-Q1-0241'), /la última prueba del detector antes de empezar no pasó/);
    await probar('DETECTOR', inicio - 5 * MIN);
    assert.equal(await falta('B-Q1-0241'), null);
});

test('una falla posterior bloquea el lote que alcanza hasta repetir la prueba, y no toca uno anterior ya cubierto', { skip: SALTAR }, async () => {
    const { fin } = await horas('B-Q1-0241');
    await probar('DETECTOR', fin + 10 * MIN, 'NO_CONFORME');
    assert.equal(await estado('B-Q1-0241'), 'RETENIDO', 'la regla de siempre lo retiene');
    await assert.rejects(() => decidir('B-Q1-0241', 'LIBERADO'), /una prueba del detector no pasó después y no se ha repetido con éxito/);
    // el de dos días antes tuvo pruebas buenas después: la falla de hoy no lo alcanza
    assert.equal(await falta('B-Q1-0233'), null);
    await despachar('B-Q1-0233', 'R-2');
    await probar('DETECTOR', fin + 20 * MIN);
    assert.equal(await falta('B-Q1-0241'), null);
    await decidir('B-Q1-0241', 'LIBERADO');                                       // Calidad decide, sabiendo el motivo
});

test('si llega una hora de comienzo más temprana, manda la más temprana', { skip: SALTAR }, async () => {
    const { inicio } = await horas('B-Q1-0233');
    await pool.query('INSERT INTO mes.lote_inicio (unidad, inicio) VALUES ($1, $2)', ['B-Q1-0233', new Date(inicio - 9 * HORA).toISOString()]);           // antes de todas las pruebas
    assert.match(await falta('B-Q1-0233'), /faltan pruebas que lo cubran/);
    await assert.rejects(() => despachar('B-Q1-0233', 'R-3'), /No se puede despachar B-Q1-0233: faltan pruebas/);
    const d = await calidad.detalle(pool, almacen, 'B-Q1-0233');
    assert.equal(d.despacho.puede, false);
    const panel = await servicio.panelRastreo(pool, almacen, await sesion('jq'), 'B-Q1-0233');
    assert.match(panel.despachables.find((x) => x.id === 'B-Q1-0233').porque, /faltan pruebas/);
});

test('sin hora de comienzo se dice; la mozzarella queda por fuera de la regla', { skip: SALTAR }, async () => {
    await pool.query(`INSERT INTO mes.unidad (id, tipo, producto, cantidad, unidad_medida, origen) VALUES ('B-SIN-HORA', 'LOTE_PRODUCTO', 'Q1', 10, 'piezas', 'SIMULADO'), ('M-MOZZA', 'LOTE_PRODUCTO', 'Q3', 10, 'piezas', 'PERSONA')`);
    assert.match(await falta('B-SIN-HORA'), /no se sabe cuándo empezó a producirse/);
    assert.equal(await falta('M-MOZZA'), null);
});

test('lo que se hubiera liberado antes de esta regla tampoco se despacha', { skip: SALTAR }, async () => {
    const ca = await sesion('ca');
    await conTina(servidor, 'B-SIN-HORA');
    await pool.query(`UPDATE mes.unidad SET vence = '2026-12-31' WHERE id = 'B-SIN-HORA' AND vence IS NULL`);
    await admin(async (c) => {
        await c.query('ALTER TABLE mes.decision_calidad DISABLE TRIGGER regla_pruebas');
        await c.query('INSERT INTO mes.decision_calidad (unidad, estado, motivo, persona) VALUES ($1, $2, $3, $4)', ['B-SIN-HORA', 'LIBERADO', 'antes de la regla', ca.persona]);
        await c.query('ALTER TABLE mes.decision_calidad ENABLE TRIGGER regla_pruebas');
    });
    await assert.rejects(() => despachar('B-SIN-HORA', 'R-4'), /no se sabe cuándo empezó/);
});
