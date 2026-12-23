// Copia y restauración (N-06) contra un PostgreSQL temporal de verdad: se copia con el usuario del MES, se prueba,
// se daña, y se restaura sin borrar lo que había.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Client } = require('pg');
const { levantar, SALTAR, BIN, RAIZ } = require('./pg_temporal');
const copia = require('../src/copia');
const { conectar } = require('../src/conexion');
const { crearAlmacenPg } = require('../src/almacen_pg');
const { importar } = require('../src/importador');

const CARPETA_DATOS = path.join(RAIZ, 'datos_prueba', 'scada_simulado', 'dia_tipico');
let pg, config, carpeta, hecha;

test.before(async () => {
    if (SALTAR) return;
    pg = await levantar();
    const r = pg.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    config = pg.config;
    carpeta = path.join(pg.tmp, 'copias');
    const pool = await conectar('pruebas', config);
    try {
        const almacen = crearAlmacenPg(pool);
        for (const f of fs.readdirSync(CARPETA_DATOS).filter((x) => x.endsWith('.json')).sort()) {
            await importar(almacen, fs.readFileSync(path.join(CARPETA_DATOS, f), 'utf8'), { simulado: true, fuente: 'prueba' });
        }
    } finally { await pool.end(); }
});
test.after(() => { if (pg) pg.borrar(); });

const admin = async (base, sql) => {
    const c = new Client({ host: '127.0.0.1', port: pg.puerto, user: 'postgres', password: pg.claveAdmin, database: base });
    await c.connect();
    try { return (await c.query(sql)).rows; } finally { await c.end(); }
};
const bases = async () => (await admin('postgres', "SELECT datname FROM pg_database WHERE datname LIKE 'mes%' ORDER BY datname")).map((x) => x.datname);
const mensajes = async () => Number((await admin('mes_pruebas', 'SELECT count(*) AS n FROM mes.mensaje_scada'))[0].n);

test('se copian las dos bases con el usuario del MES y la carpeta solo aparece completa', { skip: SALTAR }, async () => {
    hecha = await copia.copiar({ config, carpeta, bin: BIN });
    assert.deepEqual(fs.readdirSync(carpeta), [path.basename(hecha.carpeta)]);
    assert.deepEqual(fs.readdirSync(hecha.carpeta).sort(), ['manifiesto.json', 'mes.dump', 'mes_pruebas.dump']);
    const b = hecha.manifiesto.bases.pruebas;
    assert.ok(b.filas.mensaje_scada > 0 && b.filas.persona > 0 && b.reglas > 20 && b.version >= 20, JSON.stringify(b));
    assert.equal(b.filas.mensaje_scada, await mensajes());
    assert.equal(hecha.manifiesto.bases.real.entorno, 'real');
    assert.equal(copia.ultimaCopia(carpeta), hecha.carpeta);
    assert.ok(!JSON.stringify(hecha.manifiesto).includes(JSON.parse(fs.readFileSync(config, 'utf8')).clave), 'el manifiesto no lleva claves');
});

test('la copia se prueba restaurándola aparte; si no coincide, se dice', { skip: SALTAR }, async () => {
    const r = await copia.probar(hecha.carpeta, { bin: BIN });
    assert.equal(r.bien, true, JSON.stringify(r.bases));
    assert.equal(r.bases.pruebas.filas, Object.values(hecha.manifiesto.bases.pruebas.filas).reduce((s, n) => s + n, 0));
    // un manifiesto que promete más de lo que hay
    const otra = path.join(pg.tmp, 'mentirosa');
    fs.cpSync(hecha.carpeta, otra, { recursive: true });
    const m = JSON.parse(fs.readFileSync(path.join(otra, 'manifiesto.json'), 'utf8'));
    m.bases.pruebas.filas.mensaje_scada += 1;
    fs.writeFileSync(path.join(otra, 'manifiesto.json'), JSON.stringify(m));
    const mal = await copia.probar(otra, { bin: BIN });
    assert.equal(mal.bien, false);
    assert.match(mal.bases.pruebas.diferencias.join(' '), /mensaje_scada/);
});

test('un archivo dañado o una copia incompleta no se usan', { skip: SALTAR }, () => {
    const danada = path.join(pg.tmp, 'danada');
    fs.cpSync(hecha.carpeta, danada, { recursive: true });
    fs.appendFileSync(path.join(danada, 'mes_pruebas.dump'), 'x');
    assert.throws(() => copia.abrir(danada), /cambió o se dañó/);
    fs.rmSync(path.join(danada, 'mes_pruebas.dump'));
    assert.throws(() => copia.abrir(danada), /falta el archivo/);
    assert.throws(() => copia.abrir(path.join(pg.tmp, 'no_existe')), /no hay una copia completa/);
});

test('si la base no se deja copiar, no queda una carpeta a medias', { skip: SALTAR }, async () => {
    const k = JSON.parse(fs.readFileSync(config, 'utf8'));
    const mala = path.join(pg.tmp, 'config_mala.json');
    fs.writeFileSync(mala, JSON.stringify({ ...k, bases: { ...k.bases, real: 'no_existe' } }));
    const donde = path.join(pg.tmp, 'a_medias');
    await assert.rejects(copia.copiar({ config: mala, carpeta: donde, bin: BIN }));
    assert.deepEqual(fs.readdirSync(donde), []);
});

test('restaurar devuelve la base a la copia y NO borra la que había', { skip: SALTAR }, async () => {
    const antes = await mensajes();
    await admin('mes_pruebas', "INSERT INTO mes.accion (dia, texto, responsable, para, creada_por) SELECT '2026-11-26', 'Anotada después de la copia', id, '2026-12-01', id FROM mes.persona LIMIT 1");
    const abierta = await conectar('pruebas', config);
    try {
        await assert.rejects(copia.restaurar(hecha.carpeta, 'pruebas', { claveAdmin: pg.claveAdmin, config, bin: BIN }), /está usando la base/);
    } finally { await abierta.end(); }
    assert.deepEqual(await bases(), ['mes', 'mes_pruebas'], 'con la base en uso no se toca nada');
    await assert.rejects(copia.restaurar(hecha.carpeta, 'pruebas', { claveAdmin: 'otra-clave', config, bin: BIN }));
    await assert.rejects(copia.restaurar(hecha.carpeta, 'otra', { claveAdmin: pg.claveAdmin, config, bin: BIN }), /pruebas o real/);

    const r = await copia.restaurar(hecha.carpeta, 'pruebas', { claveAdmin: pg.claveAdmin, config, bin: BIN });
    assert.match(r.anterior, /^mes_pruebas_antes_\d{8}_\d{6}$/);
    assert.deepEqual(await bases(), ['mes', 'mes_pruebas', r.anterior]);
    assert.equal(await mensajes(), antes);
    assert.equal((await admin('mes_pruebas', 'SELECT count(*)::int AS n FROM mes.accion'))[0].n, 0);
    assert.equal((await admin(r.anterior, 'SELECT count(*)::int AS n FROM mes.accion'))[0].n, 1, 'la de antes se conserva entera');
    // el MES entra a la restaurada con su usuario de siempre, los consecutivos siguen donde iban y las reglas viven
    const pool = await conectar('pruebas', config);
    try {
        await pool.query("INSERT INTO mes.accion (dia, texto, responsable, para, creada_por) SELECT '2026-11-27', 'Después de restaurar', id, '2026-12-02', id FROM mes.persona LIMIT 1");
        await assert.rejects(pool.query('DELETE FROM mes.mensaje_scada'), /permission denied|no se modifica/);
    } finally { await pool.end(); }
    await assert.rejects(admin('mes_pruebas', 'DELETE FROM mes.mensaje_scada'), /no se modifica ni se borra/);
    // y se puede volver a copiar la restaurada
    const otra = await copia.copiar({ config, carpeta: path.join(pg.tmp, 'despues'), bin: BIN });
    assert.equal(otra.manifiesto.bases.pruebas.filas.accion, 1);
});
