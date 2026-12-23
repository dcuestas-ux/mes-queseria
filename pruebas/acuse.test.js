// El acuse de recibo al SCADA: solo después de guardar, uno por turno, nunca desde una prueba temporal y nunca mientras
// el SCADA no esté para recibirlo. Aquí no hay broker; el de verdad se prueba en escucha_broker.test.js.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { crearEscucha, configuracion, TOPICO_ACUSE } = require('../src/escucha_scada');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const leer = (d, prefijo) => fs.readdirSync(path.join(BASE, d)).filter((f) => f.startsWith(prefijo) && f.endsWith('.json')).sort()
    .map((f) => fs.readFileSync(path.join(BASE, d, f), 'utf8'));
const TURNOS = [...leer('tres_turnos', 'TURNO-'), ...leer('dia_tipico', 'TURNO-')];
const ORDEN = [...leer('tres_turnos', 'ORDEN-'), ...leer('dia_tipico', 'ORDEN-')][0];
const idDe = (t) => JSON.parse(t).id;
const DESTINO = { equipo: '127.0.0.1', puerto: 1883, cliente: 'mes-fuquene-pruebas', temporal: false, acusar: true };
let servidor, pool, hora = Date.parse('2026-11-26T12:00:00Z');

test.before(async () => {
    if (SALTAR) return;
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    pool = await require('../src/conexion').conectar('pruebas', servidor.config);
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

const nueva = (extra = {}) => crearEscucha({ base: async () => pool, destino: DESTINO, registrar: () => { }, reintentarMs: 60000, ahora: () => new Date(hora), ...extra });
const listo = async (x) => { x.broker('green'); await x.recibir('apm/scada/online', '1', true); return x; };
const pedidos = async () => (await pool.query(`SELECT cuerpo ->> 'id' AS id FROM mes.envio WHERE tipo = 'ACUSE' ORDER BY id`)).rows.map((f) => f.id);
const turnoDe = (m) => JSON.parse(m.payload).id;

test('solo una sesión de verdad puede acusar recibo', () => {
    assert.equal(configuracion({}, 'pruebas').acusar, true);
    assert.equal(configuracion({ MES_ACUSE: 'no' }, 'pruebas').acusar, false);
    assert.equal(configuracion({ MES_ACUSE: 'NO' }, 'pruebas').acusar, false);
    assert.equal(configuracion({ MES_MQTT_TEMPORAL: '1' }, 'pruebas').acusar, false);
    assert.equal(configuracion({}, 'real'), null);
    assert.equal(TOPICO_ACUSE, 'apm/mes/turno/ack');
});

test('el acuse sale después de guardar, con el SCADA conectado, una vez', { skip: SALTAR }, async () => {
    const x = nueva();
    x.broker('green');
    await x.recibir('apm/mes/turno', TURNOS[0], true);
    assert.deepEqual(await pedidos(), [idDe(TURNOS[0])], 'queda pedido en la base al guardar');
    assert.deepEqual(await x.acusesPorEnviar(), [], 'todavía no se sabe si el SCADA está');
    await x.recibir('apm/scada/online', '0', true);
    assert.deepEqual(await x.acusesPorEnviar(), [], 'con el SCADA apagado no sale: no lo recibiría');
    await x.recibir('apm/scada/online', '1', true);
    const [m] = await x.acusesPorEnviar();
    assert.deepEqual(JSON.parse(m.payload), { id: idDe(TURNOS[0]), ts: new Date(hora).toISOString(), emisor: 'mes-fuquene-pruebas' });
    assert.ok(!('topic' in m) && !('action' in m) && !('retain' in m), 'el tópico y el retenido los fija el nodo');
    assert.deepEqual(await x.acusesPorEnviar(), [], 'mientras va en camino no se manda otra vez');
    let a = await x.acuses(pool);
    assert.deepEqual([a.activo, a.pendientes, a.ultimos[0].enviado], [true, 1, null]);
    // el broker no confirmó: se vuelve a intentar un rato después
    hora += 31000;
    assert.equal((await x.acusesPorEnviar()).length, 1);
    await x.acuseEnviado(m.envio);
    await x.acuseEnviado(m.envio);
    await x.acuseEnviado('ACUSE-no-existe');
    assert.equal((await pool.query(`SELECT count(*)::int AS n FROM mes.envio_resultado WHERE estado = 'ENVIADO' AND fuente = 'MES'`)).rows[0].n, 1);
    hora += 3600000;
    assert.deepEqual(await x.acusesPorEnviar(), []);
    // el mismo informe vuelve a llegar al reconectar: no se acusa otra vez
    await x.recibir('apm/mes/turno', TURNOS[0], true);
    assert.deepEqual(await x.acusesPorEnviar(), []);
    a = await x.acuses(pool);
    assert.deepEqual([a.pendientes, a.ultimos.length, !!a.ultimos[0].enviado], [0, 1, true]);
    assert.match(x.estado().ultimos.map((u) => u.resumen).join(' | '), /acusó recibo/);
    await x.detener();
});

test('lo que esperaba sale aunque el MES se haya cerrado entre tanto', { skip: SALTAR }, async () => {
    const antes = nueva();
    antes.broker('green');
    await antes.recibir('apm/mes/turno', TURNOS[1]);
    await antes.detener();
    const despues = await listo(nueva());
    const m = await despues.acusesPorEnviar();
    assert.deepEqual(m.map(turnoDe), [idDe(TURNOS[1])]);
    await despues.acuseEnviado(m[0].envio);
    await despues.detener();
});

test('si la base falla no hay acuse; cuando vuelve, se guarda y entonces se acusa', { skip: SALTAR }, async () => {
    let sirve = false;
    const x = await listo(nueva({ base: async () => { if (!sirve) throw new Error('base apagada'); return pool; } }));
    const antes = (await pedidos()).length;
    await x.recibir('apm/mes/turno', TURNOS[2]);
    assert.deepEqual(await x.acusesPorEnviar(), []);
    assert.equal((await pedidos()).length, antes);
    sirve = true;
    await x.reintentar();
    const m = await x.acusesPorEnviar();
    assert.deepEqual(m.map(turnoDe), [idDe(TURNOS[2])]);
    await x.acuseEnviado(m[0].envio);
    await x.detener();
});

test('no se acusa lo que no es un informe de turno válido, ni nada en una sesión temporal o sin acuse', { skip: SALTAR }, async () => {
    const antes = (await pedidos()).length;
    const x = await listo(nueva());
    await x.recibir('apm/mes/orden/cierre', ORDEN);
    await x.recibir('apm/mes/turno', 'no es un informe');
    await x.recibir('apm/mes/turno', JSON.stringify({ ...JSON.parse(TURNOS[3]), id: 'TURNO-DE-OTRA-FORMA' }));
    for (const destino of [{ ...DESTINO, temporal: true }, { ...DESTINO, acusar: false }]) {
        const y = await listo(nueva({ destino }));
        await y.recibir('apm/mes/turno', TURNOS[3]);
        assert.deepEqual([await y.acusesPorEnviar(), (await y.acuses(pool)).activo], [[], false]);
        await y.detener();
    }
    assert.equal((await pedidos()).length, antes);
    assert.deepEqual(await x.acusesPorEnviar(), []);
    await x.detener();
});

test('el acuse propio que vuelve no es «otro MES»; el de otro sí', async () => {
    const x = nueva();
    await x.recibir(TOPICO_ACUSE, JSON.stringify({ id: 'TURNO-E16-20261126-0600', emisor: 'mes-fuquene-pruebas' }));
    assert.equal(x.estado().otro_mes, null);
    assert.match(x.estado().ultimos[0].resumen, /que mandó este MES/);
    await x.recibir(TOPICO_ACUSE, JSON.stringify({ id: 'TURNO-E16-20261126-0600' }));       // como el MES simulado
    assert.equal(x.estado().otro_mes.topico, TOPICO_ACUSE);
});
