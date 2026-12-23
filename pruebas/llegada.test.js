// Los informes llegan solos desde una carpeta (aquí, una temporal que hace las veces de la del SCADA).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const crypto = require('crypto');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { revisar, crearRecolector, carpetaScada, pdfCompleto, POR_DEFECTO } = require('../src/traer_scada');

const TRES = path.join(RAIZ, 'datos_prueba', 'scada_simulado', 'tres_turnos');
const T1 = 'TURNO-E16-20261123-0600', T2 = 'TURNO-E16-20261123-1400';
const pdf = (texto) => Buffer.from('%PDF-1.4\n' + texto.padEnd(200, '.') + '\n%%EOF\n');
let servidor, pool, almacen, carpeta, informes, calidad;

const poner = (nombre, contenido) => fs.writeFileSync(path.join(carpeta, nombre), contenido);
const copiar = (nombre) => fs.copyFileSync(path.join(TRES, nombre), path.join(carpeta, nombre));
const fotos = () => Object.fromEntries(fs.readdirSync(carpeta).filter((f) => fs.statSync(path.join(carpeta, f)).isFile())
    .map((f) => [f, crypto.createHash('sha256').update(fs.readFileSync(path.join(carpeta, f))).digest('hex') + fs.statSync(path.join(carpeta, f)).mtimeMs]));
const cuantos = async (tabla) => (await pool.query(`SELECT count(*)::int AS n FROM mes.${tabla}`)).rows[0].n;

test.before(async () => {
    carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'mes-informes-'));
    if (SALTAR) return;
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    pool = await require('../src/conexion').conectar('pruebas', servidor.config);
    almacen = require('../src/almacen_pg').crearAlmacenPg(pool);
    informes = require('../src/informes'); calidad = require('../src/calidad');
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); fs.rmSync(carpeta, { recursive: true, force: true }); });

test('la carpeta se puede cambiar o apagar, y un PDF a medias no cuenta', () => {
    assert.equal(carpetaScada({}), POR_DEFECTO);
    assert.equal(carpetaScada({ MES_SCADA_INFORMES: 'C:\\otra' }), 'C:\\otra');
    assert.equal(carpetaScada({ MES_SCADA_INFORMES: 'no' }), null);
    assert.equal(pdfCompleto(pdf('completo')), true);
    assert.equal(pdfCompleto(pdf('cortado').subarray(0, 150)), false);
    assert.equal(pdfCompleto(Buffer.from('no es un pdf'.padEnd(300, ' ') + '%%EOF')), false);
});

test('llegan los registros con su PDF, una sola vez, y no se toca nada de la carpeta', { skip: SALTAR }, async () => {
    copiar(T1 + '.json');
    poner(T1 + '.pdf', pdf('primer turno'));
    poner('correo.local.json', '{"contrasena":"esto no se abre"}');
    poner('turno.html', '<h1>no es un registro</h1>');
    poner('TURNO-E16-20261199-0000.json', '{ a medio escribir');
    fs.mkdirSync(path.join(carpeta, 'ORDEN-carpeta.json'));
    const antes = fotos(), vistos = new Map();
    const r = await revisar(pool, almacen, carpeta, vistos);
    assert.deepEqual(r, { existe: true, nuevos: 1, corregidos: 0, pdfs: 1, rechazados: ['TURNO-E16-20261199-0000.json'] });
    assert.deepEqual(fotos(), antes, 'la carpeta del SCADA queda igual');
    assert.ok(![...vistos.keys()].some((n) => /correo|html/.test(n)), 'lo que no es un informe ni se abre');
    // segunda revisión: nada nuevo, aunque se empiece sin memoria
    assert.deepEqual(await revisar(pool, almacen, carpeta, vistos), { existe: true, nuevos: 0, corregidos: 0, pdfs: 0, rechazados: [] });
    const sinMemoria = await revisar(pool, almacen, carpeta);
    assert.deepEqual([sinMemoria.nuevos, sinMemoria.pdfs], [0, 0]);
    assert.deepEqual([await cuantos('mensaje_scada'), await cuantos('informe_pdf')], [1, 1]);
    const guardado = await informes.pdfDe(pool, T1);
    assert.deepEqual(Buffer.from(guardado.base64, 'base64'), pdf('primer turno'));
});

test('un PDF a medio escribir espera; uno distinto del mismo turno se guarda sin borrar el anterior', { skip: SALTAR }, async () => {
    const vistos = new Map();
    copiar(T2 + '.json');
    poner(T2 + '.pdf', pdf('segundo turno').subarray(0, 120));
    let r = await revisar(pool, almacen, carpeta, vistos);
    assert.deepEqual([r.nuevos, r.pdfs], [1, 0]);
    assert.equal(await informes.pdfDe(pool, T2), null);
    poner(T2 + '.pdf', pdf('segundo turno'));
    assert.equal((await revisar(pool, almacen, carpeta, vistos)).pdfs, 1);
    poner(T2 + '.pdf', pdf('segundo turno, generado otra vez'));
    assert.equal((await revisar(pool, almacen, carpeta, vistos)).pdfs, 1);
    const d = await informes.detalleInforme(pool, almacen, T2);
    assert.equal(d.pdf.copias, 2);
    assert.deepEqual(Buffer.from((await informes.pdfDe(pool, T2)).base64, 'base64'), pdf('segundo turno, generado otra vez'));
    await assert.rejects(pool.query('DELETE FROM mes.informe_pdf'), /permission denied|permiso denegado/);
});

test('un PDF sin registro no entra, y una carpeta que no existe se dice', { skip: SALTAR }, async () => {
    poner('TURNO-E16-20261130-0600.pdf', pdf('huérfano'));
    assert.equal((await revisar(pool, almacen, carpeta)).pdfs, 0);
    assert.equal((await revisar(pool, almacen, path.join(carpeta, 'no-esta'))).existe, false);
});

test('el recolector avisa para que actúen las reglas al llegar, y cuenta su estado sin rutas del computador', { skip: SALTAR }, async () => {
    let veces = 0;
    const rec = crearRecolector({ base: async () => pool, carpeta, alLlegar: async (p) => { veces++; await calidad.sincronizarLotes(p, almacen); } });
    copiar('TURNO-E16-20261123-2200.json');
    copiar('ORDEN-OP-20261123-01.json');
    await Promise.all([rec.ahora(), rec.ahora()]);
    assert.equal(veces, 1);
    const e = rec.estado();
    assert.deepEqual([e.activo, e.existe, e.problema, e.rechazados], [true, true, false, 1]);
    assert.ok(e.revisada instanceof Date && e.ultima_llegada instanceof Date);
    assert.ok(!JSON.stringify(e).includes(carpeta.replace(/\\/g, '\\\\')));
    assert.ok(await cuantos('decision_calidad') > 0, 'los lotes entraron a calidad al llegar');
    await rec.ahora();
    assert.equal(veces, 1, 'sin nada nuevo no se vuelve a avisar');
});

test('si la base falla no se da nada por leído y se vuelve a intentar', { skip: SALTAR }, async () => {
    let caida = true;
    const avisos = [];
    const rec = crearRecolector({ base: async () => { if (caida) throw new Error('sin base'); return pool; }, carpeta, registrar: (t) => avisos.push(t) });
    await rec.ahora(); await rec.ahora();
    assert.equal(rec.estado().problema, true);
    assert.equal(avisos.length, 1, 'el aviso sale una vez, no en cada revisión');
    caida = false;
    await rec.ahora();
    assert.equal(rec.estado().problema, false);
});

test('en la pantalla, sin sesión no sale el PDF; y a la base real nunca se le trae nada', { skip: SALTAR }, async () => {
    const { crearPantalla } = require('../src/pantalla');
    const pantalla = crearPantalla({ entorno: 'pruebas', config: servidor.config, usuarios: path.join(servidor.tmp, 'no-existe.json') });
    const v = await pantalla.atender('x', { accion: 'pdf', informe: T1 });
    assert.deepEqual([v.sesion, v.pdf], [null, null]);
    assert.equal(pantalla.recolector.estado().activo, false, 'sin que se le pida, no revisa nada');
    await pantalla.cerrar();
    const real = crearPantalla({ entorno: 'real', config: servidor.config, scada: { carpeta } });
    assert.equal(real.recolector.estado().activo, false);
    await real.cerrar();
});
