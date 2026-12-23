// El MES entra a un broker que exige usuario: un Mosquitto TEMPORAL con los permisos que el guion del SCADA le da al
// usuario «mes» (se leen de ese guion; solo se lee). Nunca usa el broker del SCADA ni sus archivos de claves.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const crypto = require('crypto');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { SCADA } = require('./scada_de_mentira');
const claves = require('../src/claves_broker');
const { crearEscucha, configuracion, TOPICOS } = require('../src/escucha_scada');
const { TOPICOS_PEDIDO } = require('../src/pedidos');

const MOSQUITTO = process.env.MES_MOSQUITTO || path.join(process.env.ProgramFiles || 'C:\\Program Files', 'mosquitto');
const RED = path.join(process.env.APPDATA || '', 'npm', 'node_modules', 'node-red', 'red.js');
const GUION = path.join(SCADA, 'scripts', 'asegurar_broker.ps1');
const SIN_GUION = fs.existsSync(GUION) ? false : 'no está la carpeta del SCADA (SCADA_DIR)';
const saltar = SALTAR || SIN_GUION || (!fs.existsSync(path.join(MOSQUITTO, 'mosquitto_passwd.exe')) ? 'falta Mosquitto'
    : !fs.existsSync(RED) || !fs.existsSync(path.join(RAIZ, 'node-red', 'node_modules', '@flowfuse', 'node-red-dashboard')) ? 'falta Node-RED o el panel' : false);

const permisosDe = (usuario) => {
    const m = new RegExp(`\\n\\s*${usuario}\\s*=\\s*@\\(([^)]*)\\)`).exec(fs.readFileSync(GUION, 'utf8'));
    assert.ok(m, `el guion del SCADA ya no define los permisos de «${usuario}» como se esperaba`);
    return [...m[1].matchAll(/'((?:read|write|readwrite) [^']+)'/g)].map((x) => x[1]);
};
const cubre = (filtro, topico) => {
    const f = filtro.split('/'), t = topico.split('/');
    return f.every((p, i) => p === '#' || (t[i] !== undefined && (p === '+' || p === t[i]))) && (f[f.length - 1] === '#' || f.length === t.length);
};
const puede = (permisos, accion, topico) => permisos.some((p) => { const [que, filtro] = p.split(' '); return (que === accion || que === 'readwrite') && cubre(filtro, topico); });

const puertoLibre = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const pausa = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function hasta(condicion, que, segundos = 60, detalle = () => '') {
    for (const fin = Date.now() + segundos * 1000; Date.now() < fin;) {
        if (await condicion()) return;
        await pausa(300);
    }
    assert.fail('no pasó: ' + que + '\n' + detalle().slice(-3000));
}
const terminar = (p) => new Promise((ok) => { if (!p || p.exitCode !== null || p.signalCode) return ok(); p.once('exit', ok); p.kill(); });

test('el archivo de la clave: sin él se entra sin usuario; dañado se dice, sin mostrar lo que tiene', () => {
    const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'mes-clave-'));
    const ruta = path.join(carpeta, 'mqtt.local.json');
    try {
        assert.equal(claves.leer(ruta), null);
        assert.equal(claves.leer('no'), null);
        claves.guardar('mes', 'una clave de usar y tirar', ruta);
        assert.deepEqual(claves.leer(ruta), { usuario: 'mes', clave: 'una clave de usar y tirar' });
        assert.throws(() => claves.guardar('mes', '', ruta), /no pueden estar vacíos/);
        for (const dañado of ['{"usuario":"mes","clave":"secreto-visible"', '{"usuario":"mes"}', '[]']) {
            fs.writeFileSync(ruta, dañado);
            const x = claves.leer(ruta);
            assert.ok(x.mal && !x.usuario, dañado);
            assert.doesNotMatch(x.mal, /secreto-visible/);
        }
        assert.equal(claves.borrar(ruta), true);
        assert.equal(claves.borrar(ruta), false);
    } finally { fs.rmSync(carpeta, { recursive: true, force: true }); }
    assert.match(fs.readFileSync(path.join(RAIZ, '.gitignore'), 'utf8'), /^\*\.local\.json$/m, 'el archivo de la clave no puede entrar a Git');
});

test('la clave va solo en la orden de conexión; la pantalla ve el usuario y nada más', () => {
    const destino = configuracion({ MES_MQTT: '127.0.0.1:18999' }, 'pruebas');
    const sin = crearEscucha({ base: async () => null, destino });
    assert.deepEqual(Object.keys(sin.ordenesDeConexion()[1].broker).sort(), ['broker', 'cleansession', 'clientid', 'port']);
    const con = crearEscucha({ base: async () => null, destino: { ...destino, claves: { usuario: 'mes', clave: 'muy-secreta' } } });
    const orden = con.ordenesDeConexion()[1].broker;
    assert.deepEqual([orden.username, orden.password], ['mes', 'muy-secreta']);
    assert.equal(con.estado().usuario, 'mes');
    assert.doesNotMatch(JSON.stringify(con.estado()), /muy-secreta/);
    const mal = crearEscucha({ base: async () => null, destino: { ...destino, claves: { mal: 'el archivo no está bien escrito' } } });
    assert.deepEqual([mal.estado().usuario, mal.estado().claves_mal], [null, 'el archivo no está bien escrito']);
    assert.equal(mal.ordenesDeConexion()[1].broker.password, undefined);
});

test('los permisos que el SCADA le da al usuario «mes» alcanzan para todo lo que el MES escucha y publica', { skip: SIN_GUION }, () => {
    const mes = permisosDe('mes');
    for (const t of TOPICOS) assert.ok(puede(mes, 'read', t), `no podría escuchar ${t}`);
    for (const t of [...TOPICOS_PEDIDO, 'apm/mes/turno/ack']) assert.ok(puede(mes, 'write', t), `no podría publicar ${t}`);
});

test('con un broker que exige usuario: entra con la clave buena y recibe y acusa; con una mala o sin ella no entra', { skip: saltar, timeout: 300000 }, async () => {
    const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'mes-broker-claves-'));
    const servidor = await levantar();
    let broker = null, red = null, oyente = null, pool = null, delBroker = '', delMes = '', oido = '';
    const nueva = () => 'prueba-' + crypto.randomBytes(12).toString('hex');
    const buena = nueva(), delScada = nueva();
    try {
        assert.equal(servidor.preparar().status, 0);
        pool = await require('../src/conexion').conectar('pruebas', servidor.config);
        const puerto = await puertoLibre();
        const usuarios = path.join(carpeta, 'usuarios.txt'), permisos = path.join(carpeta, 'permisos.txt'), conf = path.join(carpeta, 'mosquitto.conf');
        for (const [args] of [[['-c', '-b', usuarios, 'mes', buena]], [['-b', usuarios, 'scada', delScada]]]) {
            const r = spawnSync(path.join(MOSQUITTO, 'mosquitto_passwd.exe'), args, { encoding: 'utf8' });
            assert.equal(r.status, 0, r.stderr);
        }
        fs.writeFileSync(permisos, ['mes', 'scada'].map((u) => `user ${u}\n` + permisosDe(u).map((p) => 'topic ' + p).join('\n')).join('\n\n') + '\n');
        fs.writeFileSync(conf, `listener ${puerto} 127.0.0.1\nallow_anonymous false\npassword_file ${usuarios}\nacl_file ${permisos}\npersistence false\n`);
        broker = spawn(path.join(MOSQUITTO, 'mosquitto.exe'), ['-c', conf, '-v'], { windowsHide: true });
        for (const t of [broker.stdout, broker.stderr]) t.on('data', (d) => { delBroker += d; });
        await hasta(() => new Promise((ok) => { const c = net.connect(puerto, '127.0.0.1', () => { c.end(); ok(true); }); c.on('error', () => ok(false)); }), 'abre el broker', 15, () => delBroker);

        const comoScada = ['-h', '127.0.0.1', '-p', String(puerto), '-u', 'scada', '-P', delScada, '-q', '1'];
        const publicar = (topico, ...carga) => {
            const r = spawnSync(path.join(MOSQUITTO, 'mosquitto_pub.exe'), [...comoScada, '-i', 'hace-de-scada', '-r', '-t', topico, ...carga], { encoding: 'utf8' });
            assert.equal(r.status, 0, r.stderr);
        };
        oyente = spawn(path.join(MOSQUITTO, 'mosquitto_sub.exe'), [...comoScada, '-i', 'oye-como-scada', '-t', 'apm/mes/turno/ack'], { windowsHide: true });
        oyente.stdout.on('data', (d) => { oido += d; });

        const archivo = path.join(carpeta, 'mqtt.local.json');
        const abrirMes = async (clave) => {
            if (clave) claves.guardar('mes', clave, archivo); else claves.borrar(archivo);
            const web = await puertoLibre();
            const env = { ...process.env, MES_PUERTO: String(web), MES_CONFIG: servidor.config, MES_USUARIOS: path.join(carpeta, 'sin-usuarios.json'),
                MES_SCADA_INFORMES: 'no', MES_AVISOS: 'no', MES_MQTT: `127.0.0.1:${puerto}`, MES_MQTT_TEMPORAL: '', MES_MQTT_ID: '', MES_ACUSE: '', MES_MQTT_CLAVES: archivo };
            delMes = '';
            red = spawn(process.execPath, [RED, '-u', path.join(RAIZ, 'node-red'), '-s', path.join(RAIZ, 'node-red', 'settings.js')], { env });
            for (const t of [red.stdout, red.stderr]) t.on('data', (d) => { delMes += d; });
        };
        const suscripciones = () => (delBroker.match(/Received SUBSCRIBE from mes-fuquene-pruebas/g) || []).length;
        const rechazos = () => (delBroker.match(/disconnected, not authorised|Client mes-fuquene-pruebas .*not authori[sz]ed/gi) || []).length;

        // sin clave y con una clave mala: el broker no lo deja entrar
        for (const clave of [null, nueva()]) {
            const antes = rechazos();
            await abrirMes(clave);
            await hasta(() => rechazos() > antes, 'el broker lo rechaza ' + (clave ? 'con la clave mala' : 'sin usuario'), 90, () => delMes + delBroker);
            assert.equal(suscripciones(), 0);
            if (clave) assert.ok(!delMes.includes(clave), 'la clave salió en los mensajes del MES');
            await terminar(red);
        }

        // con la buena: entra, escucha con los permisos del SCADA, guarda el turno y su acuse llega
        await abrirMes(buena);
        await hasta(() => suscripciones() > 0, 'con la clave buena se suscribe', 90, () => delMes + delBroker);
        assert.match(delBroker, /as mes-fuquene-pruebas \(p\d, c0, [^)]*u'mes'\)/);
        const base = path.join(RAIZ, 'datos_prueba', 'scada_simulado', 'tres_turnos');
        const turno = path.join(base, fs.readdirSync(base).find((f) => f.startsWith('TURNO-') && f.endsWith('.json')));
        const id = JSON.parse(fs.readFileSync(turno, 'utf8')).id;
        publicar('apm/scada/online', '-m', '1');
        publicar('apm/mes/turno', '-f', turno);
        await hasta(async () => (await pool.query(`SELECT 1 FROM mes.mensaje_scada WHERE id::text = $1`, [id])).rowCount === 1, 'se guarda el turno', 40, () => delMes + delBroker);
        await hasta(() => oido.includes(id), 'el acuse llega al SCADA con los permisos del usuario «mes»', 30, () => delMes + delBroker);
        assert.match(delMes, /Entro al broker con el usuario «mes»/);
        assert.ok(!delMes.includes(buena), 'la clave salió en los mensajes del MES');
    } finally {
        await terminar(red);
        await terminar(oyente);
        await terminar(broker);
        if (pool) await pool.end();
        servidor.borrar();
        fs.rmSync(carpeta, { recursive: true, force: true });
    }
});
