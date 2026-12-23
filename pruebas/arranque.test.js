// El arranque de verdad («Iniciar MES.cmd»): sobre una base temporal y en un puerto de prueba.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const http = require('http');
const net = require('net');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { huellaDelCodigo, identificar, rutaMarca, leerMarca, escribirMarca } = require('../scripts/instancia');

const HAY_RED = fs.existsSync(path.join(process.env.APPDATA || '', 'npm', 'node_modules', 'node-red', 'red.js'))
    && fs.existsSync(path.join(RAIZ, 'node-red', 'node_modules', '@flowfuse', 'node-red-dashboard'));
const saltar = SALTAR || (HAY_RED ? false : 'falta Node-RED o el panel');

const puertoLibre = () => new Promise((ok) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); });
});

test('solo se da por bueno el MES abierto con el código de ahora, y otro programa nunca se toca', () => {
    const huella = huellaDelCodigo(RAIZ);
    assert.match(huella, /^[0-9a-f]{64}$/);
    const mio = { pid: 7, comando: `node red.js -u ${path.join(RAIZ, 'node-red')} -s ${path.join(RAIZ, 'node-red', 'settings.js')}` };
    assert.equal(identificar(mio, { pid: 7, huella }, huella, RAIZ), 'al-dia');
    assert.equal(identificar({ ...mio, comando: mio.comando.replace(/\\/g, '/') }, { pid: 7, huella }, huella, RAIZ), 'al-dia');
    // sin nota (los que se abrieron antes), con el código cambiado o con la nota de otro proceso
    assert.equal(identificar(mio, null, huella, RAIZ), 'anterior');
    assert.equal(identificar(mio, { pid: 7, huella: 'otra' }, huella, RAIZ), 'anterior');
    assert.equal(identificar(mio, { pid: 8, huella }, huella, RAIZ), 'anterior');
    const scada = { pid: 9, comando: 'node red.js -u C:\\otra\\P3_SCADA\\node-red -s C:\\otra\\P3_SCADA\\node-red\\settings.js' };
    assert.equal(identificar(scada, null, huella, RAIZ), 'otro');
    assert.equal(identificar(null, { pid: 7, huella }, huella, RAIZ), 'otro');
});

test('arranca, sirve la pantalla, no tiene administración y avisa si ya estaba abierto', { skip: saltar, timeout: 360000 }, async () => {
    const { guardar } = require('../scripts/usuarios');
    const servidor = await levantar();
    let hijo = null;
    try {
        assert.equal(servidor.preparar().status, 0);
        const usuarios = path.join(servidor.tmp, 'usuarios.local.json');
        guardar(['ca.prueba'], 'clave-de-usar-y-tirar', usuarios);
        const puerto = await puertoLibre();
        const env = { ...process.env, MES_PUERTO: String(puerto), MES_CONFIG: servidor.config, MES_USUARIOS: usuarios, MES_SCADA_INFORMES: 'no', MES_MARCAS: servidor.tmp,
            MES_SALIDA_CORREO: path.join(servidor.tmp, 'salida_correo'), MES_CORREO_CONFIG: path.join(servidor.tmp, 'sin-correo.json'),
            MES_MQTT: 'no' };
        let salida = '';
        hijo = spawn(process.execPath, [path.join(RAIZ, 'scripts', 'iniciar.js'), '--sin-navegador'], { env });
        for (const t of [hijo.stdout, hijo.stderr]) t.on('data', (d) => { salida += d; });
        for (let i = 0; i < 260 && !salida.includes('MES abierto'); i++) {
            assert.equal(hijo.exitCode, null, 'se cerró antes de abrir:\n' + salida.slice(-1500));
            await new Promise((ok) => setTimeout(ok, 500));
        }
        assert.match(salida, /MES abierto en http:\/\/127\.0\.0\.1:\d+\/dashboard\/calidad/);
        // una conexión nueva cada vez: mientras se corre el segundo arranque, una guardada se vence y daría un error falso
        const pedir = (ruta) => new Promise((ok, mal) => http.get(`http://127.0.0.1:${puerto}${ruta}`, { agent: false },
            (r) => { r.resume(); ok({ status: r.statusCode }); }).on('error', mal));
        assert.equal((await pedir('/dashboard/calidad')).status, 200);
        for (const ruta of ['/flows', '/settings', '/nodes']) assert.equal((await pedir(ruta)).status, 404, ruta);
        const otraVez = () => spawnSync(process.execPath, [path.join(RAIZ, 'scripts', 'iniciar.js'), '--sin-navegador'], { env, encoding: 'utf8', timeout: 60000 });
        for (let i = 0; i < 20 && !fs.existsSync(rutaMarca(servidor.tmp, puerto)); i++) await new Promise((ok) => setTimeout(ok, 250));
        const otra = otraVez();
        assert.match(otra.stdout, /Ya está abierto, y al día/);
        assert.equal(otra.status, 0, otra.stderr);

        // si el que está abierto es anterior a un cambio, se dice, no se abre como si nada y no se cierra sin permiso
        const marca = leerMarca(servidor.tmp, puerto);
        escribirMarca(servidor.tmp, puerto, { ...marca, huella: 'de-antes' });
        const vieja = otraVez();
        assert.equal(vieja.status, 1);
        assert.match(vieja.stdout, /MES ANTERIOR/);
        assert.match(vieja.stderr, /cierra la ventana/);
        assert.equal((await pedir('/dashboard/calidad')).status, 200, 'el anterior sigue abierto');
    } finally {
        // en Windows hay que cerrar también el Node-RED que abrió
        if (hijo && hijo.exitCode === null) spawnSync('taskkill', ['/PID', String(hijo.pid), '/T', '/F'], { stdio: 'ignore' });
        servidor.borrar();
    }
});
