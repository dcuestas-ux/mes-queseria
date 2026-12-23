// Copia de las bases del MES y restauración PROBADA (N-06). Una copia que nunca se ha restaurado no es una copia.
//   · copiar: saca cada base con pg_dump, con el usuario del MES (solo lee), y anota cuántas filas tenía cada tabla en
//     ese mismo instante. La carpeta solo aparece con su nombre cuando está completa.
//   · probar: la restaura en un PostgreSQL temporal y aparte, compara y lo borra. No toca el PostgreSQL de verdad.
//   · restaurar: la carga en una base NUEVA, la compara y solo entonces la pone en el lugar de la actual, que no se
//     borra: queda con otro nombre. Necesita la clave del administrador.
'use strict';
const fs = require('fs');
const os = require('os');
const net = require('net');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');
const { Client } = require('pg');
const { CONFIG } = require('./conexion');
const { diaDePlanta, horaDePlanta } = require('./comun');

const BIN = process.env.PG_BIN || 'C:\\Program Files\\PostgreSQL\\17\\bin';
// fuera de OneDrive a propósito: la copia lleva todos los datos y los resúmenes de las contraseñas
const CARPETA = process.env.MES_COPIAS || path.join(os.homedir(), 'MES_copias');
const MANIFIESTO = 'manifiesto.json';
const ENTORNOS = ['pruebas', 'real'];

class FalloCopia extends Error { }

function leerConfig(ruta) {
    try { return JSON.parse(fs.readFileSync(ruta, 'utf8').replace(/^\uFEFF/, '')); } catch {
        throw new FalloCopia('No puedo leer config/mes.local.json: primero hay que correr «Crear la base del MES.cmd»');
    }
}
const huella = (ruta) => crypto.createHash('sha256').update(fs.readFileSync(ruta)).digest('hex');

// un programa de PostgreSQL; la clave va por el entorno, nunca en la línea de comandos
function programa(nombre, args, clave, bin) {
    const ejecutable = path.join(bin, nombre + '.exe');
    if (!fs.existsSync(ejecutable)) throw new FalloCopia(`No encuentro ${nombre} en ${bin}: instala PostgreSQL o indica la carpeta en PG_BIN`);
    const r = spawnSync(ejecutable, args, { encoding: 'utf8', env: { ...process.env, PGPASSWORD: clave || '', PGCLIENTENCODING: 'UTF8', PGCONNECT_TIMEOUT: '10' }, timeout: 600000 });
    if (r.status !== 0) throw new FalloCopia(`${nombre} no terminó bien: ${String(r.stderr || r.error || '').trim().slice(0, 600)}`);
    return r.stdout;
}

async function conCliente(datos, f) {
    const c = new Client({ ...datos, connectionTimeoutMillis: 10000 });
    await c.connect();
    try { return await f(c); } finally { await c.end(); }
}

// qué hay dentro de una base: la versión, las filas de cada tabla y cuántas reglas (disparadores) tiene
async function contenido(c) {
    const tablas = (await c.query("SELECT tablename FROM pg_tables WHERE schemaname = 'mes' ORDER BY tablename")).rows.map((x) => x.tablename);
    const filas = {};
    for (const t of tablas) filas[t] = Number((await c.query(`SELECT count(*) AS n FROM mes."${t.replace(/"/g, '""')}"`)).rows[0].n);
    const version = (await c.query('SELECT max(version) AS v FROM mes.esquema_version')).rows[0].v;
    const reglas = Number((await c.query(`SELECT count(*) AS n FROM pg_trigger g JOIN pg_class k ON k.oid = g.tgrelid JOIN pg_namespace s ON s.oid = k.relnamespace
        WHERE s.nspname = 'mes' AND NOT g.tgisinternal`)).rows[0].n);
    const entorno = (await c.query('SELECT nombre FROM mes.entorno')).rows[0]?.nombre || null;
    return { entorno, version, reglas, filas };
}

function diferencias(esperado, hay) {
    const d = [];
    for (const k of ['entorno', 'version', 'reglas']) if (esperado[k] !== hay[k]) d.push(`${k}: la copia decía ${esperado[k]} y quedó ${hay[k]}`);
    for (const t of new Set([...Object.keys(esperado.filas), ...Object.keys(hay.filas)])) {
        if (esperado.filas[t] !== hay.filas[t]) d.push(`tabla ${t}: la copia decía ${esperado.filas[t] ?? 'no está'} filas y quedaron ${hay.filas[t] ?? 'ninguna tabla'}`);
    }
    return d;
}

async function copiar({ config = CONFIG, carpeta = CARPETA, entornos = ENTORNOS, bin = BIN, ahora = new Date() } = {}) {
    const k = leerConfig(config);
    const sello = `${diaDePlanta(ahora)}_${horaDePlanta(ahora).slice(-5).replace(':', '')}${String(ahora.getUTCSeconds()).padStart(2, '0')}`;
    const destino = path.join(carpeta, sello);
    const haciendose = destino + '.incompleta';
    if (fs.existsSync(destino) || fs.existsSync(haciendose)) throw new FalloCopia(`Ya hay una copia en ${destino}: espera un segundo y repite`);
    fs.mkdirSync(haciendose, { recursive: true });
    const manifiesto = { creada: ahora.toISOString(), bases: {} };
    try {
        for (const entorno of entornos) {
            const base = k.bases[entorno];
            const archivo = `${base}.dump`;
            const datos = await conCliente({ host: k.host, port: k.puerto, user: k.usuario, password: k.clave, database: base }, async (c) => {
                // la misma foto para contar y para copiar: así las cifras son exactamente las de la copia
                await c.query('BEGIN ISOLATION LEVEL REPEATABLE READ READ ONLY');
                const foto = (await c.query('SELECT pg_export_snapshot() AS f')).rows[0].f;
                const x = await contenido(c);
                programa('pg_dump', ['-w', '-h', k.host, '-p', String(k.puerto), '-U', k.usuario, '-d', base, '--schema=mes', '--snapshot=' + foto,
                    '--format=custom', '--file=' + path.join(haciendose, archivo)], k.clave, bin);
                await c.query('COMMIT');
                return x;
            });
            if (datos.entorno !== entorno) throw new FalloCopia(`La base ${base} dice ser «${datos.entorno}» y debía ser «${entorno}»`);
            manifiesto.bases[entorno] = { base, archivo, sha256: huella(path.join(haciendose, archivo)), bytes: fs.statSync(path.join(haciendose, archivo)).size, ...datos };
        }
        fs.writeFileSync(path.join(haciendose, MANIFIESTO), JSON.stringify(manifiesto, null, 2) + '\n');
        fs.renameSync(haciendose, destino);
    } catch (e) {
        fs.rmSync(haciendose, { recursive: true, force: true });
        throw e;
    }
    return { carpeta: destino, manifiesto };
}

// abre una copia y comprueba que sus archivos son los que se sacaron
function abrir(carpetaCopia) {
    let m;
    try { m = JSON.parse(fs.readFileSync(path.join(carpetaCopia, MANIFIESTO), 'utf8')); } catch {
        throw new FalloCopia(`En ${carpetaCopia} no hay una copia completa del MES (falta su manifiesto)`);
    }
    for (const b of Object.values(m.bases)) {
        const ruta = path.join(carpetaCopia, path.basename(b.archivo));
        if (!fs.existsSync(ruta)) throw new FalloCopia(`A la copia le falta el archivo ${b.archivo}`);
        if (huella(ruta) !== b.sha256) throw new FalloCopia(`El archivo ${b.archivo} cambió o se dañó desde que se copió: no se usa`);
    }
    return m;
}

function ultimaCopia(carpeta = CARPETA) {
    if (!fs.existsSync(carpeta)) return null;
    const hay = fs.readdirSync(carpeta).filter((x) => /^\d{4}-\d{2}-\d{2}_\d{6}$/.test(x) && fs.existsSync(path.join(carpeta, x, MANIFIESTO))).sort();
    return hay.length ? path.join(carpeta, hay[hay.length - 1]) : null;
}

const puertoLibre = () => new Promise((ok) => {
    const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); });
});

// Restaura la copia en un PostgreSQL temporal (carpeta temporal, puerto libre, solo este PC), la compara y lo borra
async function probar(carpetaCopia, { bin = BIN } = {}) {
    const m = abrir(carpetaCopia);
    const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mes-copia-'));
    const datos = path.join(tmp, 'datos');
    const clave = crypto.randomBytes(18).toString('hex');
    let arrancado = false;
    try {
        const archivoClave = path.join(tmp, 'clave.txt');
        fs.writeFileSync(archivoClave, clave);
        programa('initdb', ['-D', datos, '-U', 'postgres', '-E', 'UTF8', '--locale=C', '--auth=scram-sha-256', '--pwfile=' + archivoClave], clave, bin);
        fs.rmSync(archivoClave);
        const puerto = await puertoLibre();
        // sin leer su salida: en Windows el servidor hereda las tuberías y la llamada no volvería
        const arranque = spawnSync(path.join(bin, 'pg_ctl.exe'), ['-D', datos, '-l', path.join(tmp, 'servidor.log'), '-w', '-o', `-p ${puerto} -c listen_addresses=127.0.0.1`, 'start'], { stdio: 'ignore', timeout: 90000 });
        if (arranque.status !== 0) throw new FalloCopia('No arrancó el PostgreSQL temporal de la prueba');
        arrancado = true;
        const admin = { host: '127.0.0.1', port: puerto, user: 'postgres', password: clave };
        await conCliente({ ...admin, database: 'postgres' }, (c) => c.query('CREATE ROLE mes_app NOLOGIN'));
        const resultado = {};
        for (const [entorno, b] of Object.entries(m.bases)) {
            const base = 'prueba_' + entorno;
            await conCliente({ ...admin, database: 'postgres' }, (c) => c.query(`CREATE DATABASE ${base} ENCODING 'UTF8' TEMPLATE template0`));
            programa('pg_restore', ['-w', '-h', '127.0.0.1', '-p', String(puerto), '-U', 'postgres', '-d', base, '--exit-on-error', path.join(carpetaCopia, b.archivo)], clave, bin);
            const hay = await conCliente({ ...admin, database: base }, contenido);
            resultado[entorno] = { filas: Object.values(hay.filas).reduce((s, n) => s + n, 0), tablas: Object.keys(hay.filas).length, version: hay.version, diferencias: diferencias(b, hay) };
        }
        return { bien: Object.values(resultado).every((x) => !x.diferencias.length), copia: carpetaCopia, creada: m.creada, bases: resultado };
    } finally {
        if (arrancado) spawnSync(path.join(bin, 'pg_ctl.exe'), ['-D', datos, '-m', 'immediate', '-w', 'stop'], { stdio: 'ignore', timeout: 60000 });
        fs.rmSync(tmp, { recursive: true, force: true, maxRetries: 5, retryDelay: 500 });
    }
}

const NOMBRE_BASE = /^[a-z][a-z0-9_]{0,30}$/;

// Pone una copia en el lugar de una base. La actual NO se borra: queda como <base>_antes_<fecha>
async function restaurar(carpetaCopia, entorno, { claveAdmin, admin = 'postgres', config = CONFIG, bin = BIN, ahora = new Date() } = {}) {
    if (!ENTORNOS.includes(entorno)) throw new FalloCopia('Hay que decir cuál base: pruebas o real');
    if (!claveAdmin) throw new FalloCopia('Hace falta la clave del administrador de PostgreSQL');
    const m = abrir(carpetaCopia);
    const b = m.bases[entorno];
    if (!b) throw new FalloCopia(`Esa copia no trae la base de «${entorno}»`);
    const k = leerConfig(config);
    const base = k.bases[entorno];
    if (!NOMBRE_BASE.test(base)) throw new FalloCopia('El nombre de la base en la configuración no es válido');
    const sello = `${diaDePlanta(ahora)}_${horaDePlanta(ahora).slice(-5)}${String(ahora.getUTCSeconds()).padStart(2, '0')}`.replace(/[-:]/g, '');
    const nueva = `${base}_restaurando`;
    const anterior = `${base}_antes_${sello}`;
    const comoAdmin = (database) => ({ host: k.host, port: k.puerto, user: admin, password: claveAdmin, database });
    const existe = async (c, nombre) => (await c.query('SELECT 1 FROM pg_database WHERE datname = $1', [nombre])).rowCount > 0;
    const abiertas = async (c) => Number((await c.query('SELECT count(*) AS n FROM pg_stat_activity WHERE datname = $1', [base])).rows[0].n);

    return conCliente(comoAdmin('postgres'), async (c) => {
        if (await existe(c, nueva)) throw new FalloCopia(`Quedó una base «${nueva}» de un intento anterior: revísala y bórrala a mano antes de repetir`);
        if (await abiertas(c)) throw new FalloCopia('El MES (u otro programa) está usando la base: ciérralo y repite');
        if (!(await c.query("SELECT 1 FROM pg_roles WHERE rolname = 'mes_app'")).rowCount) throw new FalloCopia('Falta el usuario del MES: corre primero «Crear la base del MES.cmd»');
        await c.query(`CREATE DATABASE ${nueva} ENCODING 'UTF8' TEMPLATE template0`);
        try {
            programa('pg_restore', ['-w', '-h', k.host, '-p', String(k.puerto), '-U', admin, '-d', nueva, '--exit-on-error', path.join(carpetaCopia, b.archivo)], claveAdmin, bin);
            const mal = diferencias(b, await conCliente(comoAdmin(nueva), contenido));
            if (mal.length) throw new FalloCopia('Lo restaurado no coincide con la copia: ' + mal.slice(0, 5).join(' · '));
        } catch (e) {
            await c.query(`DROP DATABASE ${nueva}`);          // la creó este intento y no se usó
            throw e;
        }
        const habia = await existe(c, base);
        if (habia) {
            if (await abiertas(c)) throw new FalloCopia(`Alguien abrió la base mientras se restauraba. Nada cambió; lo restaurado quedó en «${nueva}»`);
            await c.query(`ALTER DATABASE ${base} RENAME TO ${anterior}`);
        }
        try { await c.query(`ALTER DATABASE ${nueva} RENAME TO ${base}`); } catch (e) {
            if (habia) await c.query(`ALTER DATABASE ${anterior} RENAME TO ${base}`);
            throw e;
        }
        await c.query(`REVOKE CONNECT, TEMPORARY ON DATABASE ${base} FROM PUBLIC`);
        await c.query(`GRANT CONNECT ON DATABASE ${base} TO mes_app`);
        if (habia) await c.query(`REVOKE CONNECT ON DATABASE ${anterior} FROM mes_app`);
        return { base, anterior: habia ? anterior : null, creada: m.creada, version: b.version, filas: Object.values(b.filas).reduce((s, n) => s + n, 0) };
    });
}

module.exports = { copiar, probar, restaurar, abrir, ultimaCopia, diferencias, FalloCopia, CARPETA, MANIFIESTO };
