// Guardar en PostgreSQL de verdad (uno temporal): no duplicar, no perder y no acusar lo que no quedó guardado.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { crearAlmacen } = require('../src/almacen_memoria');
const { importar } = require('../src/importador');
const { proyectar, totales } = require('../src/proyeccion');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const TEXTOS = () => ['tres_turnos', 'dia_tipico'].flatMap((d) => fs.readdirSync(path.join(BASE, d)).sort()
    .map((f) => fs.readFileSync(path.join(BASE, d, f), 'utf8')));
const turnoBase = () => JSON.parse(fs.readFileSync(path.join(BASE, 'tres_turnos', 'TURNO-E16-20261123-1400.json'), 'utf8'));
const conId = (id, cambios = {}) => JSON.stringify({ ...turnoBase(), id, ...cambios });
const SIMULADO = { simulado: true };

let servidor, conectar, crearAlmacenPg, pool, almacen;

const meter = async (donde, lista) => {
    const r = [];
    for (const t of lista) r.push(await importar(donde, t, SIMULADO));
    return r;
};
const cuantos = async (p, id) => Number((await p.query('SELECT count(*) FROM mes.mensaje_scada WHERE id = $1', [id])).rows[0].count);

test.before(async () => {
    if (SALTAR) return;
    ({ conectar } = require('../src/conexion'));
    ({ crearAlmacenPg } = require('../src/almacen_pg'));
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    pool = await conectar('pruebas', servidor.config);
    almacen = crearAlmacenPg(pool);
});

test.after(async () => {
    if (pool) await pool.end();
    if (servidor) servidor.borrar();
});

test('importar dos veces en la base: la segunda no agrega nada', { skip: SALTAR }, async () => {
    const una = await meter(almacen, TEXTOS());
    const dos = await meter(almacen, TEXTOS());
    assert.ok(una.every((r) => r.estado === 'nuevo'), JSON.stringify(una.find((r) => r.estado !== 'nuevo')));
    assert.ok(dos.every((r) => r.estado === 'repetido'));
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM mes.mensaje_scada')).rows[0].n, TEXTOS().length);
});

test('desde la base sale exactamente lo mismo que en memoria', { skip: SALTAR }, async () => {
    const memoria = crearAlmacen();
    await meter(memoria, TEXTOS());
    const deBase = await proyectar(almacen);
    assert.deepEqual(deBase, await proyectar(memoria));
    const t = totales(deBase.turnos);
    assert.deepEqual([t.turnos, t.buenas, t.rechazadas, t.descuadrados, t.provisionales], [5, 5868, 336, 0, 1]);
});

test('lo importado sigue ahí al cerrar y volver a entrar', { skip: SALTAR }, async () => {
    const otro = await conectar('pruebas', servidor.config);
    try {
        assert.equal((await crearAlmacenPg(otro).vigentes()).length, TEXTOS().length);
    } finally { await otro.end(); }
});

test('una corrección queda como revisión y la copia vieja no la deshace', { skip: SALTAR }, async () => {
    const viejo = conId('TURNO-PRUEBA-CORRECCION');
    const completo = conId('TURNO-PRUEBA-CORRECCION', { datos_turno_completos: true, responsable: 'Supervisión de prueba · ñ 🧀' });
    const pasos = (await meter(almacen, [viejo, completo, viejo])).map((r) => r.estado);
    assert.deepEqual(pasos, ['nuevo', 'corregido', 'repetido']);
    const vigente = (await almacen.vigentes()).find((m) => m.id === 'TURNO-PRUEBA-CORRECCION');
    assert.equal(vigente.numero_revisiones, 2);
    assert.equal(vigente.registro.responsable, 'Supervisión de prueba · ñ 🧀');
});

test('el mismo registro diez veces a la vez entra una sola vez y todas se acusan', { skip: SALTAR }, async () => {
    const r = await Promise.all(Array.from({ length: 10 }, () => importar(almacen, conId('TURNO-PRUEBA-A-LA-VEZ'), SIMULADO)));
    assert.equal(r.filter((x) => x.estado === 'nuevo').length, 1, r.map((x) => x.estado).join());
    assert.equal(r.filter((x) => x.estado === 'repetido').length, 9, r.map((x) => x.estado + ' ' + (x.motivos || '')).join());
    assert.ok(r.every((x) => x.acuse && x.acuse.id === 'TURNO-PRUEBA-A-LA-VEZ'));
    assert.equal(await cuantos(pool, 'TURNO-PRUEBA-A-LA-VEZ'), 1);
});

test('con la base caída no hay acuse; cuando vuelve, el mismo registro entra', { skip: SALTAR }, async () => {
    const texto = conId('TURNO-PRUEBA-CAIDA');
    servidor.detener();
    let caida;
    try { caida = await importar(almacen, texto, SIMULADO); } finally { servidor.arrancar(); }
    assert.deepEqual([caida.estado, caida.acuse], ['error', null], JSON.stringify(caida));
    // la misma conexión del MES se recupera sola
    let despues;
    for (let i = 0; i < 10; i++) {
        despues = await importar(almacen, texto, SIMULADO);
        if (despues.estado !== 'error') break;
        await new Promise((ok) => setTimeout(ok, 500));
    }
    assert.deepEqual([despues.estado, despues.acuse], ['nuevo', { id: 'TURNO-PRUEBA-CAIDA' }], JSON.stringify(despues));
});

test('la base real no recibe datos simulados, y entonces no hay acuse', { skip: SALTAR }, async () => {
    const real = await conectar('real', servidor.config);
    try {
        const r = await importar(crearAlmacenPg(real), conId('TURNO-PRUEBA-REAL'), SIMULADO);
        assert.deepEqual([r.estado, r.acuse], ['error', null]);
        assert.match(r.motivos.join(), /no admite datos simulados/);
        assert.equal(await cuantos(real, 'TURNO-PRUEBA-REAL'), 0);
    } finally { await real.end(); }
});

test('si la configuración apunta a la base equivocada, el MES no entra', { skip: SALTAR }, async () => {
    const c = JSON.parse(fs.readFileSync(servidor.config, 'utf8'));
    const cruzada = path.join(servidor.tmp, 'cruzada.local.json');
    fs.writeFileSync(cruzada, JSON.stringify({ ...c, bases: { pruebas: c.bases.real, real: c.bases.pruebas } }));
    await assert.rejects(() => conectar('pruebas', cruzada), /dice ser «real»/);
    await assert.rejects(() => conectar(undefined, servidor.config), /hay que decir a qué base/);
    await assert.rejects(() => conectar('pruebas', path.join(servidor.tmp, 'no-existe.json')), /Crear la base del MES/);
});
