// Un PostgreSQL temporal y aparte para las pruebas: carpeta temporal, puerto libre, solo este PC, y se borra al final.
// No usa el PostgreSQL instalado como servicio ni la clave de nadie. Las claves de aquí son de usar y tirar.
'use strict';
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

const BIN = process.env.PG_BIN || 'C:\\Program Files\\PostgreSQL\\17\\bin';
const HAY_PG = fs.existsSync(path.join(BIN, 'initdb.exe'));
const SALTAR = HAY_PG ? false : 'no está instalado PostgreSQL';
const RAIZ = path.join(__dirname, '..');

const puertoLibre = () => new Promise((ok) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); });
});
const pg = (programa, args, opciones) => spawnSync(path.join(BIN, programa + '.exe'), args, opciones);

async function levantar() {
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mes-pg-'));
    const datos = path.join(tmp, 'datos');
    const claveAdmin = 'prueba' + crypto.randomBytes(12).toString('hex');
    const config = path.join(tmp, 'mes.local.json');
    const puerto = await puertoLibre();
    const claveArchivo = path.join(tmp, 'clave.txt');
    fs.writeFileSync(claveArchivo, claveAdmin);
    const ini = pg('initdb', ['-D', datos, '-U', 'postgres', '-E', 'UTF8', '--locale=C', '--auth=scram-sha-256',
        '--pwfile=' + claveArchivo], { encoding: 'utf8' });
    assert.equal(ini.status, 0, ini.stderr);

    // stdio ignorado: en Windows el servidor hereda las tuberías y la llamada no volvería
    const arrancar = () => assert.equal(pg('pg_ctl', ['-D', datos, '-l', path.join(tmp, 'servidor.log'), '-w',
        '-o', `-p ${puerto} -c listen_addresses=127.0.0.1`, 'start'], { stdio: 'ignore', timeout: 60000 }).status, 0,
    'no arrancó el PostgreSQL temporal');
    const detener = () => pg('pg_ctl', ['-D', datos, '-m', 'immediate', '-w', 'stop'], { stdio: 'ignore', timeout: 60000 });
    arrancar();

    // El mismo programa que prepara las bases de verdad
    const preparar = (clave = claveAdmin, rutaConfig = config) => spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass',
        '-File', path.join(RAIZ, 'db', 'crear_bases.ps1'), '-Puerto', String(puerto), '-Bin', BIN, '-Config', rutaConfig],
    { encoding: 'utf8', env: { ...process.env, MES_PG_ADMIN_CLAVE: clave }, timeout: 120000 });

    return {
        tmp, puerto, config, claveAdmin, preparar, arrancar, detener,
        borrar() {
            detener();
            fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
        }
    };
}

module.exports = { levantar, pg, BIN, HAY_PG, SALTAR, RAIZ };
