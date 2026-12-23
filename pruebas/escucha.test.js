// La escucha del SCADA: qué se guarda, qué solo se muestra, qué pasa con lo que llega mal y si la base falla.
// Aquí no hay broker: se le entregan los mensajes a mano. El broker de verdad se prueba en escucha_broker.test.js.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { crearEscucha, configuracion, TOPICOS } = require('../src/escucha_scada');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const archivos = ['tres_turnos', 'dia_tipico'].flatMap((d) => fs.readdirSync(path.join(BASE, d)).map((f) => path.join(BASE, d, f)));
const deTipo = (prefijo) => archivos.filter((f) => path.basename(f).startsWith(prefijo)).map((f) => fs.readFileSync(f, 'utf8'));
const TURNOS = deTipo('TURNO-'), ORDENES = deTipo('ORDEN-');
const DESTINO = { equipo: '127.0.0.1', puerto: 1883, cliente: 'mes-fuquene-pruebas', temporal: false };
let servidor, pool;

test.before(async () => {
    if (SALTAR) return;
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    pool = await require('../src/conexion').conectar('pruebas', servidor.config);
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

const nueva = (extra = {}) => crearEscucha({ base: async () => pool, destino: DESTINO, registrar: () => { }, ...extra });
const cuantos = async (tipo) => (await pool.query('SELECT count(*)::int AS n FROM mes.mensaje_scada WHERE tipo = $1', [tipo])).rows[0].n;

test('solo escucha si está activado, en la base de pruebas y con una dirección bien escrita', () => {
    assert.deepEqual(configuracion({}, 'pruebas'), { equipo: '127.0.0.1', puerto: 1883, cliente: 'mes-fuquene-pruebas', temporal: false, acusar: true, enviar: true });
    assert.equal(configuracion({ MES_MQTT: 'no' }, 'pruebas'), null);
    assert.equal(configuracion({ MES_MQTT: '127.0.0.1:1883' }, 'real'), null, 'a la base real no le llega nada así');
    for (const mal of ['localhost', 'a:b', '127.0.0.1:0', '127.0.0.1:70000', 'http://x:1', 'x y:1883']) assert.deepEqual(configuracion({ MES_MQTT: mal }, 'pruebas'), { mal: true }, mal);
    const t = configuracion({ MES_MQTT: 'otro.equipo:2883', MES_MQTT_TEMPORAL: '1' }, 'pruebas');
    assert.deepEqual([t.equipo, t.puerto, t.temporal], ['otro.equipo', 2883, true]);
    assert.match(t.cliente, /^mes-temp-[a-z0-9]+$/, 'una comprobación temporal no usa el nombre del MES');
});

test('se suscribe antes de conectar, y solo a lo del MES y a si el SCADA está encendido', () => {
    const ordenes = nueva().ordenesDeConexion();
    assert.deepEqual(ordenes.map((o) => o.action), ['subscribe', 'connect']);
    assert.deepEqual(ordenes[0].topic.map((x) => [x.topic, x.qos]), [['apm/mes/#', 1], ['apm/scada/online', 1]]);
    assert.deepEqual(TOPICOS, ['apm/mes/#', 'apm/scada/online']);
    assert.deepEqual(ordenes[1].broker, { broker: '127.0.0.1', port: '1883', clientid: 'mes-fuquene-pruebas', cleansession: false });
    for (const destino of [null, { mal: true }]) {
        const x = crearEscucha({ base: async () => pool, destino });
        assert.deepEqual(x.ordenesDeConexion(), []);
        x.recibir('apm/scada/online', '1');
        assert.equal(x.estado().recibidos, 0);
    }
});

test('un informe se guarda una sola vez, llegue por el broker o por la carpeta', { skip: SALTAR }, async () => {
    let llegadas = 0;
    const x = nueva({ alLlegar: async () => { llegadas++; } });
    const antes = await cuantos('registro_turno');
    await x.recibir('apm/mes/turno', TURNOS[0], true);
    await x.recibir('apm/mes/turno', TURNOS[0], true);                 // el broker lo repite al reconectar
    assert.deepEqual([await cuantos('registro_turno') - antes, llegadas], [1, 1]);
    const f = (await pool.query(`SELECT fuente, simulado FROM mes.mensaje_scada WHERE tipo = 'registro_turno' ORDER BY num DESC LIMIT 1`)).rows[0];
    assert.deepEqual(f, { fuente: 'mqtt:apm/mes/turno', simulado: true });
    assert.deepEqual([x.estado().ultimo_informe.como, x.estado().ultimos[0].retenido], ['ya estaba guardado', true]);
    // el archivo de la carpeta es el mismo, con la marca de acuse que el SCADA le agrega después
    const { importar } = require('../src/importador');
    const almacen = require('../src/almacen_pg').crearAlmacenPg(pool);
    const archivado = JSON.stringify({ ...JSON.parse(TURNOS[0]), mes_ack: '2026-11-26T10:00:00Z' }, null, 1);
    assert.equal((await importar(almacen, archivado, { simulado: true })).estado, 'repetido');
    const antesOrden = await cuantos('registro_orden');
    await x.recibir('apm/mes/orden/cierre', ORDENES[0], true);
    assert.equal(await cuantos('registro_orden') - antesOrden, 1);
    // el mismo desempeño en B2MML no se usa
    await x.recibir('apm/mes/b2mml/desempeno', TURNOS[1]);
    assert.equal(await cuantos('registro_turno') - antes, 1);
    await x.detener();
});

test('lo que llega mal se cuenta y se nombra, sin guardar ni romper nada', { skip: SALTAR }, async () => {
    const x = nueva();
    const antes = await cuantos('registro_turno');
    await x.recibir('apm/mes/turno', 'esto no es json');
    await x.recibir('apm/mes/turno', '{"tipo":"registro_turno","id":"x"}');
    await x.recibir('apm/mes/turno', 'a'.repeat(3 * 1024 * 1024));
    await x.recibir('apm/scada/online', 'quizás');
    await x.recibir('apm/mes/orden/estado', '[1,2]');
    await x.recibir('apm/mes/orden/estado', Buffer.from('null'));
    assert.deepEqual([x.estado().invalidos, await cuantos('registro_turno') - antes], [6, 0]);
    // textos de fuera: cortos y sin saltos de línea ni caracteres de control
    await x.recibir('apm/mes/orden/estado', JSON.stringify({ id: 'OP-1\n\u0007' + 'x'.repeat(500), estado: 'ACEPTADA_CON_AVISO', avisos: ['y'.repeat(500)] }));
    const r = x.estado().ultimos[0].resumen;
    assert.ok(r.length <= 200 && !/[\u0000-\u001f]/.test(r), r);
    assert.match(r, /aceptada con aviso/);
    await x.recibir('apm/mes/orden/cola', JSON.stringify({ vigente: 'OP-2', cola: 'nada' }));
    assert.deepEqual([x.estado().cola.vigente, x.estado().cola.en_espera], ['OP-2', []]);
    await x.recibir('apm/mes/orden/cola', JSON.stringify({ vigente: null, cola: [{ id: 'OP-3', meta_piezas: 1098 }, 5, { meta_piezas: 'mil' }] }));
    assert.deepEqual(x.estado().cola.en_espera, [{ id: 'OP-3', meta: 1098 }, { id: 'sin número', meta: null }]);
    for (let i = 0; i < 40; i++) await x.recibir('apm/mes/paro/estado', JSON.stringify({ id: 'P-' + i, estado: 'PROGRAMADO' }));
    assert.equal(x.estado().ultimos.length, 25);
});

test('dice si el SCADA está encendido, y sin broker no muestra lo último como si fuera de ahora', async () => {
    const x = nueva();
    x.broker('yellow'); assert.equal(x.estado().broker, 'conectando');
    x.broker('green');
    await x.recibir('apm/scada/online', '1', true);
    assert.deepEqual([x.estado().broker, x.estado().scada], ['conectado', 'conectado']);
    await x.recibir('apm/scada/online', '0');
    assert.equal(x.estado().scada, 'apagado');
    await x.recibir('apm/scada/online', '1');
    x.broker('red');
    assert.deepEqual([x.estado().broker, x.estado().scada], ['sin_broker', null]);
    x.broker('yellow'); assert.equal(x.estado().broker, 'sin_broker', 'los reintentos no ocultan que no hay broker');
    x.broker('green'); assert.equal(x.estado().broker, 'conectado');
});

test('si otro programa hace de MES (como el simulador), se avisa', async () => {
    const x = nueva();
    await x.recibir('apm/mes/orden', '', true);                       // un mensaje vacío solo borra uno retenido
    assert.equal(x.estado().otro_mes, null);
    await x.recibir('apm/mes/turno/ack', '{"id":"TURNO-E16-20261126-0600"}');
    assert.equal(x.estado().otro_mes.topico, 'apm/mes/turno/ack');
    assert.match(x.estado().ultimos[0].resumen, /Este MES no lo envió/);
});

test('si la base falla, el informe espera y se guarda cuando vuelve', { skip: SALTAR }, async () => {
    let sirve = false;
    const quejas = [];
    const x = nueva({ base: async () => { if (!sirve) throw new Error('base apagada'); return pool; }, registrar: (m) => quejas.push(m), reintentarMs: 60000 });
    const antes = await cuantos('registro_turno');
    await x.recibir('apm/mes/turno', TURNOS[1]);
    await x.recibir('apm/mes/turno', TURNOS[1]);
    await x.recibir('apm/mes/turno', TURNOS[2]);
    assert.deepEqual([x.estado().por_guardar, quejas.length], [2, 1]);
    await x.reintentar();
    assert.equal(x.estado().por_guardar, 2);
    sirve = true;
    await x.reintentar();
    assert.deepEqual([x.estado().por_guardar, await cuantos('registro_turno') - antes], [0, 2]);
    await x.detener();
});

test('la pantalla solo muestra la conexión a quien entró', { skip: SALTAR }, async () => {
    const { crearPantalla } = require('../src/pantalla');
    const { guardar } = require('../scripts/usuarios');
    const usuarios = path.join(servidor.tmp, 'usuarios-escucha.local.json');
    const clave = 'prueba-' + require('crypto').randomBytes(6).toString('hex');
    guardar(['op.prueba'], clave, usuarios);
    const pantalla = crearPantalla({ entorno: 'pruebas', config: servidor.config, usuarios, mqtt: DESTINO });
    await pantalla.escucha.recibir('apm/mes/orden/estado', '{"id":"OP-SECRETA","estado":"ACEPTADA"}');
    const sin = await pantalla.atender('a', { accion: 'conexion' });
    assert.deepEqual([sin.sesion, sin.conexion, sin.enlace], [null, null, null]);
    assert.ok(!JSON.stringify(sin).includes('OP-SECRETA'));
    await pantalla.atender('a', { accion: 'entrar', usuario: 'op.prueba', clave });
    const con = await pantalla.atender('a', { accion: 'conexion' });
    assert.match(con.conexion.ultimos[0].resumen, /OP-SECRETA/);
    // quien entró ve además si el envío de pedidos está encendido (arranca apagado)
    assert.deepEqual(con.enlace, { activa: true, broker: 'conectado', scada: null, otro_mes: false, envio: false });
    const otra = await pantalla.atender('a', { accion: 'cargar' });
    assert.deepEqual([otra.conexion, otra.enlace.activa], [null, true]);
    await pantalla.cerrar();
});
