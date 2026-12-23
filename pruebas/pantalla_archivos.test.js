// Comprobaciones de la pantalla que no necesitan navegador ni base: el flujo generado, la configuración de Node-RED
// y la escritura de la contraseña.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { EventEmitter } = require('events');
const { construir, texto, DESTINO } = require('../tools/generar_flujo');
const { leerOculto, guardar } = require('../scripts/usuarios');
const { leerUsuarios } = require('../src/acceso');

const nodo = (id) => construir().find((n) => n.id === id);

test('el flujo guardado es el que sale de las plantillas (no se editó a mano)', () => {
    assert.equal(fs.readFileSync(DESTINO, 'utf8').replace(/\r\n/g, '\n'), texto());
});

// Encontrado en el navegador: con cualquier cosa antes de «export default» la pantalla sale en blanco.
test('el script de la pantalla empieza por «export default» y no tiene errores de sintaxis', () => {
    const formato = nodo('mes.calidad.pantalla').format;
    const guion = formato.match(/<script>\n([\s\S]*?)\n<\/script>/)[1];
    assert.ok(guion.startsWith('export default {'), guion.slice(0, 80));
    assert.doesNotThrow(() => new Function(guion.replace('export default', 'return')));
});

test('cada respuesta va solo al navegador que preguntó y el panel no la guarda', () => {
    const base = nodo('mes.ui.base');
    assert.equal(base.includeClientData, true);
    assert.ok(base.acceptsClientConfig.includes('ui-template'), 'sin esto cada respuesta llega a todos los navegadores');
    const p = nodo('mes.calidad.pantalla');
    assert.deepEqual([p.storeOutMessages, p.passthru, p.resendOnRefresh], [false, false, false]);
});

test('el MES solo puede publicar en cuatro tópicos fijos, sin retener, y no se conecta solo', () => {
    const todos = construir();
    assert.deepEqual(todos.filter((n) => /^mqtt/.test(n.type)).map((n) => n.type).sort(), ['mqtt in', 'mqtt out', 'mqtt out', 'mqtt out', 'mqtt out', 'mqtt-broker']);
    const salidas = todos.filter((n) => n.type === 'mqtt out');
    assert.deepEqual(salidas.map((n) => n.topic).sort(), ['apm/mes/orden', 'apm/mes/paro', 'apm/mes/solicitud', 'apm/mes/turno/ack']);
    for (const n of salidas) assert.deepEqual([n.qos, n.retain], ['1', 'false'], `${n.topic}: tópico fijo en el nodo y sin retener`);
    // a cada nodo que publica le entrega UNA sola función
    const quienLeEntrega = (id) => todos.filter((n) => (n.wires || []).flat().includes(id)).map((n) => n.id);
    assert.deepEqual(quienLeEntrega('mes.scada.acusar'), ['mes.scada.porenviar']);
    for (const id of ['mes.scada.orden', 'mes.scada.paro', 'mes.scada.solicitud']) assert.deepEqual(quienLeEntrega(id), ['mes.scada.pedidos']);
    // las tres salidas de los pedidos van en el orden de src/pedidos.js
    const { TOPICOS_PEDIDO } = require('../src/pedidos');
    assert.deepEqual(nodo('mes.scada.pedidos').wires.map((w) => nodo(w[0]).topic), TOPICOS_PEDIDO);
    const broker = nodo('mes.mqtt.broker');
    assert.deepEqual([broker.birthTopic, broker.closeTopic, broker.willTopic], ['', '', ''], 'serían publicaciones');
    assert.deepEqual([broker.autoConnect, broker.autoUnsubscribe], [false, false]);
    assert.equal(nodo('mes.scada.recibir').inputs, 1);
});

test('Node-RED del MES: solo en este computador, sin editor y en otro puerto que el SCADA', () => {
    const fuente = fs.readFileSync(path.join(__dirname, '..', 'node-red', 'settings.js'), 'utf8');
    assert.match(fuente, /uiHost: '127\.0\.0\.1'/);
    assert.match(fuente, /httpAdminRoot: false/);
    assert.match(fuente, /MES_PUERTO \|\| 1882/);
});

test('la función de Node-RED responde a una sola conexión y borra la contraseña', async () => {
    const codigo = nodo('mes.calidad.atender').func;
    const AsyncFunction = Object.getPrototypeOf(async () => { }).constructor;
    const vistos = [];
    const mes = { atender: async (c, p) => { vistos.push([c, p.clave]); return { eco: false }; } };
    const correr = (msg) => new AsyncFunction('msg', 'global', 'node', codigo)(msg, { get: () => mes }, { error() { } });
    const pedido = { accion: 'entrar', usuario: 'ca.prueba', clave: 'secreta-de-prueba' };
    const r = await correr({ payload: pedido, _client: { socketId: 'abc' }, otro: 'del navegador' });
    assert.deepEqual(r, { payload: { eco: false }, _client: { socketId: 'abc' } });
    assert.deepEqual(vistos, [['abc', 'secreta-de-prueba']]);
    assert.ok(!('clave' in pedido) && !('usuario' in pedido));
    assert.equal(await correr({ payload: pedido }), null, 'sin conexión no se responde a nadie');
});

const teclado = () => Object.assign(new EventEmitter(), { isTTY: true, crudo: [], setRawMode(x) { this.crudo.push(x); }, resume() { }, pause() { }, setEncoding() { } });

test('la contraseña se escribe sin que se vea, con borrar y cancelar', async () => {
    const escrito = [];
    const salida = { write: (t) => escrito.push(t) };
    const t = teclado();
    const p = leerOculto('Contraseña: ', t, salida);
    for (const c of ['s', 'e', 'c', 'x', '\u007f', 'reta', '\r']) t.emit('data', c);
    assert.equal(await p, 'secreta');
    assert.ok(!escrito.join('').includes('secreta'));
    assert.deepEqual(t.crudo, [true, false]);
    const t2 = teclado();
    const q = leerOculto('x', t2, salida);
    t2.emit('data', '\u0003');
    await assert.rejects(() => q, /cancelado/);
    await assert.rejects(() => leerOculto('x', { isTTY: false }, salida), /ventana de comandos/);
});

test('se guarda solo el resumen, y no se admiten contraseñas cortas', () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'mes-usuarios-'));
    const ruta = path.join(dir, 'usuarios.local.json');
    try {
        assert.throws(() => guardar(['ca.prueba'], 'corta', ruta), /al menos 8/);
        guardar(['ca.prueba', 'op.prueba'], 'una-clave-larga', ruta);
        assert.ok(!fs.readFileSync(ruta, 'utf8').includes('una-clave-larga'));
        const u = leerUsuarios(ruta);
        assert.equal(u.length, 2);
        assert.notEqual(u[0].hash, u[1].hash, 'la misma contraseña no debe dar el mismo resumen');
    } finally { fs.rmSync(dir, { recursive: true, force: true }); }
});
