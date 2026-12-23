// La conexión con un broker DE VERDAD: un Mosquitto temporal en otro puerto y el Node-RED del MES. Nunca usa el broker
// del SCADA. El registro del broker permite comprobar que lo ÚNICO que publica el MES es el acuse, una vez por turno.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');

const MOSQUITTO = process.env.MES_MOSQUITTO || path.join(process.env.ProgramFiles || 'C:\\Program Files', 'mosquitto');
const RED = path.join(process.env.APPDATA || '', 'npm', 'node_modules', 'node-red', 'red.js');
const saltar = SALTAR || (!fs.existsSync(path.join(MOSQUITTO, 'mosquitto.exe')) ? 'falta Mosquitto'
    : !fs.existsSync(RED) || !fs.existsSync(path.join(RAIZ, 'node-red', 'node_modules', '@flowfuse', 'node-red-dashboard')) ? 'falta Node-RED o el panel' : false);

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const TURNOS = ['tres_turnos', 'dia_tipico'].flatMap((d) => fs.readdirSync(path.join(BASE, d))
    .filter((f) => f.startsWith('TURNO-') && f.endsWith('.json')).map((f) => path.join(BASE, d, f)));
const idDe = (f) => JSON.parse(fs.readFileSync(f, 'utf8')).id;

const puertoLibre = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const pausa = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function hasta(condicion, que, segundos = 40, detalle = () => '') {
    for (const fin = Date.now() + segundos * 1000; Date.now() < fin;) {
        if (await condicion()) return;
        await pausa(300);
    }
    assert.fail('no pasó: ' + que + '\n' + detalle().slice(-3000));
}
const terminar = (p) => new Promise((ok) => { if (!p || p.exitCode !== null || p.signalCode) return ok(); p.once('exit', ok); p.kill(); });

test('con un broker de verdad: llega, solo publica el acuse, se reconecta y no pierde lo que llegó con el MES cerrado', { skip: saltar, timeout: 300000 }, async () => {
    const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'mes-broker-'));
    const servidor = await levantar();
    let broker = null, red = null, oyente = null, pool = null, delBroker = '', delMes = '', oido = '';
    try {
        assert.equal(servidor.preparar().status, 0);
        pool = await require('../src/conexion').conectar('pruebas', servidor.config);
        const puerto = await puertoLibre();
        const conf = path.join(carpeta, 'mosquitto.conf');
        fs.writeFileSync(conf, `listener ${puerto} 127.0.0.1\nallow_anonymous true\npersistence false\n`);
        const abrirBroker = async () => {
            broker = spawn(path.join(MOSQUITTO, 'mosquitto.exe'), ['-c', conf, '-v'], { windowsHide: true });
            for (const t of [broker.stdout, broker.stderr]) t.on('data', (d) => { delBroker += d; });
            await hasta(() => new Promise((ok) => { const c = net.connect(puerto, '127.0.0.1', () => { c.end(); ok(true); }); c.on('error', () => ok(false)); }), 'abre el broker', 15, () => delBroker);
        };
        const abrirMes = async () => {
            const web = await puertoLibre();
            const env = { ...process.env, MES_PUERTO: String(web), MES_CONFIG: servidor.config, MES_USUARIOS: path.join(carpeta, 'sin-usuarios.json'),
                MES_SCADA_INFORMES: 'no', MES_AVISOS: 'no', MES_MQTT: `127.0.0.1:${puerto}`, MES_MQTT_TEMPORAL: '', MES_MQTT_ID: '', MES_ACUSE: '', MES_MQTT_CLAVES: 'no' };
            red = spawn(process.execPath, [RED, '-u', path.join(RAIZ, 'node-red'), '-s', path.join(RAIZ, 'node-red', 'settings.js')], { env });
            for (const t of [red.stdout, red.stderr]) t.on('data', (d) => { delMes += d; });
        };
        // quien hace de SCADA publica como él: retenido y con QoS 1
        const publicar = (topico, ...carga) => {
            const r = spawnSync(path.join(MOSQUITTO, 'mosquitto_pub.exe'), ['-h', '127.0.0.1', '-p', String(puerto), '-i', 'hace-de-scada', '-q', '1', '-r', '-t', topico, ...carga], { encoding: 'utf8', timeout: 20000 });
            assert.equal(r.status, 0, r.stderr);
        };
        const guardado = async (f) => (await pool.query(`SELECT 1 FROM mes.mensaje_scada WHERE id::text = $1 AND fuente = 'mqtt:apm/mes/turno'`, [idDe(f)])).rowCount === 1;
        const suscripciones = () => (delBroker.match(/Received SUBSCRIBE from mes-fuquene-pruebas/g) || []).length;
        // lo que oiría el SCADA: los acuses que van llegando
        const escuchar = () => {
            oyente = spawn(path.join(MOSQUITTO, 'mosquitto_sub.exe'), ['-h', '127.0.0.1', '-p', String(puerto), '-i', 'oye-como-scada', '-q', '1', '-t', 'apm/mes/turno/ack'], { windowsHide: true });
            oyente.stdout.on('data', (d) => { oido += d; });
        };
        const acusados = () => oido.split('\n').filter(Boolean).map((l) => JSON.parse(l));
        const veces = (f) => acusados().filter((a) => a.id === idDe(f)).length;
        const enviado = async (f) => (await pool.query(`SELECT 1 FROM mes.envio_resultado WHERE envio::text = $1 AND estado = 'ENVIADO'`, ['ACUSE-' + idDe(f)])).rowCount === 1;

        await abrirBroker();
        escuchar();
        publicar('apm/scada/online', '-m', '1');
        await abrirMes();
        await hasta(() => suscripciones() > 0, 'el MES se suscribe', 90, () => delMes + delBroker);
        assert.match(delBroker, /as mes-fuquene-pruebas \(p\d, c0, /, 'entra con su nombre y con sesión persistente');
        publicar('apm/mes/turno', '-f', TURNOS[0]);
        await hasta(() => guardado(TURNOS[0]), 'se guarda el turno que publica el SCADA', 40, () => delMes + delBroker);
        await hasta(async () => veces(TURNOS[0]) === 1 && await enviado(TURNOS[0]), 'el SCADA recibe el acuse y queda anotado', 30, () => delMes + delBroker);
        assert.equal(acusados()[0].emisor, 'mes-fuquene-pruebas');

        // el broker se reinicia (y olvida las suscripciones): el MES vuelve solo
        await terminar(broker);
        await terminar(oyente);
        const antes = suscripciones();
        await abrirBroker();
        escuchar();
        await hasta(() => suscripciones() > antes, 'se reconecta y se vuelve a suscribir', 60, () => delMes + delBroker);
        publicar('apm/scada/online', '-m', '1');                          // el SCADA vuelve a anunciarse al reconectarse
        publicar('apm/mes/turno', '-f', TURNOS[1]);
        await hasta(() => guardado(TURNOS[1]), 'recibe después de reconectar', 40, () => delMes + delBroker);
        await hasta(() => veces(TURNOS[1]) === 1, 'acusa después de reconectar', 30, () => delMes + delBroker);

        // con el MES cerrado se cierran dos turnos: el broker solo retiene el último, pero guarda los dos para el MES
        await terminar(red);
        publicar('apm/scada/online', '-m', '0');                          // y para cuando el MES vuelva, el SCADA está apagado
        publicar('apm/mes/turno', '-f', TURNOS[2]);
        publicar('apm/mes/turno', '-f', TURNOS[3]);
        assert.equal(await guardado(TURNOS[2]), false);
        await abrirMes();
        await hasta(async () => (await guardado(TURNOS[2])) && (await guardado(TURNOS[3])), 'al abrir llegan los dos cierres', 90, () => delMes + delBroker);
        await pausa(6000);
        assert.deepEqual([veces(TURNOS[2]), veces(TURNOS[3])], [0, 0], 'con el SCADA apagado el acuse espera');
        publicar('apm/scada/online', '-m', '1');
        await hasta(() => veces(TURNOS[2]) === 1 && veces(TURNOS[3]) === 1, 'cuando el SCADA vuelve, salen los dos', 30, () => delMes + delBroker);
        await pausa(6000);

        // un acuse por turno, ninguno repetido tras reconectar y reabrir
        assert.deepEqual(TURNOS.slice(0, 4).map(veces), [1, 1, 1, 1], oido);
        // y fuera de esos acuses el MES no publicó nada ni dejó testamento
        const delMesAlBroker = delBroker.split('\n').filter((l) => /Received PUBLISH from mes-/.test(l));
        assert.equal(delMesAlBroker.length, 4, delMesAlBroker.join('\n'));
        for (const l of delMesAlBroker) assert.match(l, /from mes-fuquene-pruebas \(d0, q1, r0, m\d+, 'apm\/mes\/turno\/ack'/);
        assert.doesNotMatch(delBroker, /Will message specified/);          // el broker dice «No will message specified» cuando no hay
        assert.match(delBroker, /Received PUBLISH from hace-de-scada/, 'el registro del broker sí muestra las publicaciones');
        assert.match(delMes, /solo publico el acuse de recibo/);
    } finally {
        await terminar(red);
        await terminar(oyente);
        await terminar(broker);
        if (pool) await pool.end();
        servidor.borrar();
        fs.rmSync(carpeta, { recursive: true, force: true });
    }
});
