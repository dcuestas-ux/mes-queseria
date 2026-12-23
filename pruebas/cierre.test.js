// Cerrar el mes: se cierra lo que se estaba mirando, con el motivo si queda algo pendiente; lo guardado no se cambia ni
// se borra; la operación sigue y se dice qué cambió; y la base repite las reglas por si el programa fallara.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const archivos = ['tres_turnos', 'dia_tipico'].flatMap((d) => fs.readdirSync(path.join(BASE, d)).filter((f) => f.endsWith('.json') && /^(TURNO|ORDEN)-/.test(f)).map((f) => path.join(BASE, d, f)));
const TURNOS = archivos.filter((f) => path.basename(f).startsWith('TURNO-')).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
// el mes de los registros simulados; si hoy todavía es ese mes, el cierre es «de ensayo»
const MES = '2026-11';
const mesDeHoy = () => new Date().toLocaleString('sv-SE', { timeZone: 'America/Bogota' }).slice(0, 7);

let servidor, pool, almacen, cierre, negocio;
const documentos = [];
let fallaPdf = false;
const aPdf = async (html) => {
    if (fallaPdf) throw new Error('en este computador no hay Edge ni Chrome para armar el PDF');
    documentos.push(html);
    return Buffer.from('%PDF-de mentira ' + documentos.length);
};
const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, x.nombre, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id, x.nombre', [usuario + '.prueba']);
    return { persona: r.rows[0].id, nombre: r.rows[0].nombre, roles: r.rows[0].roles };
};
const informe = (vePlata = true) => negocio.resumenMes(pool, almacen, { mes: MES, vePlata });
const revision = async (quien) => cierre.revisionCierre(pool, quien, await informe());
const cerrar = async (quien, extra = {}) => {
    const r = await revision(quien);
    return cierre.cerrarMes(pool, almacen, quien, { mes: MES, huella: r.huella, observacion: 'Se cierra para la prueba', confirmo: true, ...extra }, { aPdf });
};
const cuantos = async () => (await pool.query('SELECT count(*)::int AS n FROM mes.cierre_mes')).rows[0].n;
const leible = (html) => html.replace(/<style>[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test.before(async () => {
    if (SALTAR) return;
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    pool = await require('../src/conexion').conectar('pruebas', servidor.config);
    almacen = require('../src/almacen_pg').crearAlmacenPg(pool);
    cierre = require('../src/cierre');
    negocio = require('../src/mes_negocio');
    const { importar } = require('../src/importador');
    for (const f of archivos) await importar(almacen, fs.readFileSync(f, 'utf8'), { simulado: true });
    const calidad = require('../src/calidad');
    await calidad.sincronizarLotes(pool, almacen);
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

test('antes de cerrar dice qué queda pendiente, y solo la jefatura o la gerencia pueden', { skip: SALTAR }, async () => {
    const r = await revision(await sesion('jq'));
    assert.equal(r.puede, true, r.porque);
    assert.equal(r.ensayo, mesDeHoy() === MES);
    assert.deepEqual([r.cierres, r.cambios, r.observacion_minima], [[], [], 10]);
    for (const que of [/turnos? esperados?\./, /sin aprobar/, /sin visto bueno/]) assert.ok(r.pendientes.some((x) => que.test(x)), String(que) + ' · ' + r.pendientes.join(' | '));
    assert.match(r.huella, /^[0-9a-f]{64}$/);
    const co = await revision(await sesion('co'));
    assert.deepEqual([co.puede, co.huella], [false, null]);
    assert.match(co.porque, /jefe de quesería o la gerencia/);
    const vacio = await cierre.revisionCierre(pool, await sesion('jq'), await negocio.resumenMes(pool, almacen, { mes: '2020-01', vePlata: true }));
    assert.match(vacio.porque, /no tiene informes de turno/);
});

test('no se cierra sin confirmar, sin motivo, con cifras viejas, sin permiso ni si no sale el PDF', { skip: SALTAR }, async () => {
    const jq = await sesion('jq');
    await assert.rejects(cerrar(await sesion('co')), /jefe de quesería o la gerencia/);
    await assert.rejects(cerrar(jq, { confirmo: 'sí' }), /Confirma/);
    await assert.rejects(cerrar(jq, { observacion: 'corto' }), /escribe por qué/);
    await assert.rejects(cerrar(jq, { huella: 'f'.repeat(64) }), /cambiaron mientras las revisabas/);
    await assert.rejects(cerrar(jq, { mes: 'noviembre' }), /Escoge el mes/);
    await assert.rejects(cerrar(jq, { mes: '2020-01' }), /no tiene informes/);
    fallaPdf = true;
    await assert.rejects(cerrar(jq), /NO se cerró porque no se pudo armar su PDF: en este computador no hay Edge/);
    fallaPdf = false;
    assert.equal(await cuantos(), 0);
});

test('al cerrar quedan el PDF y los archivos de ese momento, y el documento dice que está cerrado', { skip: SALTAR }, async () => {
    const jq = await sesion('jq');
    documentos.length = 0;
    const hecho = await cerrar(jq, { observacion: 'Faltan turnos <b>porque</b> es una prueba' });
    assert.deepEqual([hecho.version, hecho.ensayo, documentos.length], [1, mesDeHoy() === MES, 1]);
    const h = documentos[0], t = leible(h);
    assert.ok(h.includes('<tr><td>Revisión</td><td>01</td></tr>') && h.includes('LF-MES-IM-202611 · Rev. 01'), 'revisión en el encabezado y en cada página');
    assert.match(t, /Mes cerrado en el MES/);
    assert.match(t, /Cerrado en el MES por/);
    assert.ok(h.includes('&lt;b&gt;porque&lt;/b&gt;') && !h.includes('<b>porque</b>'), 'la observación sale como texto');
    assert.doesNotMatch(t, /Borrador|BORRADOR|Reemplaza a la revisión/);
    // lo cerrado habla de cómo quedó: no de «hoy» ni de que no se cierre
    assert.doesNotMatch(t, /no se debe cerrar|No cerrar el mes|como está hoy ·|Hay \S+ kg de queso/);
    assert.match(t, /Al cerrar había/);
    assert.match(t, /el mes se cerró con las cifras incompletas/);
    if (hecho.ensayo) assert.match(t, /CIERRE DE ENSAYO/);
    const pdf = await cierre.pdfDeCierre(pool, jq, MES, 1);
    assert.deepEqual([pdf.nombre, Buffer.from(pdf.base64, 'base64').toString()], ['LF-MES-IM-202611-R01.pdf', '%PDF-de mentira 1']);
    const r = await revision(jq);
    assert.deepEqual([r.cierres.length, r.cierres[0].version, r.cierres[0].descarga, r.cambios], [1, 1, true, []]);
    assert.equal(r.cierres[0].archivos.length, 10);
    const csv = await cierre.archivoDeCierre(pool, jq, MES, 1, 'mes-2026-11-produccion-por-dia.csv');
    assert.equal(csv.nombre, 'mes-2026-11-produccion-por-dia-R01.csv');
    assert.match(Buffer.from(csv.base64, 'base64').toString('utf8'), /piezas_buenas/);
    const tareas = Buffer.from((await cierre.archivoDeCierre(pool, jq, MES, 1, 'mes-2026-11-tareas-erp.csv')).base64, 'base64').toString('utf8');
    assert.ok(/Completar los informes de turno que faltan/.test(tareas) && !/No cerrar el mes/.test(tareas));
    await assert.rejects(cierre.archivoDeCierre(pool, jq, MES, 1, 'otro.csv'), /no existe en ese cierre/);
    await assert.rejects(cierre.pdfDeCierre(pool, jq, MES, 7), /no existe/);
});

test('la operación sigue: se dice qué cambió, y lo cerrado no cambia', { skip: SALTAR }, async () => {
    const jq = await sesion('jq');
    const antes = { pdf: await cierre.pdfDeCierre(pool, jq, MES, 1), json: await cierre.archivoDeCierre(pool, jq, MES, 1, 'mes-2026-11.json') };
    const aprobacion = require('../src/aprobacion');
    const completo = TURNOS.find((x) => x.datos_turno_completos === true);
    const rev = await aprobacion.revisionTurno(pool, completo.id);
    await aprobacion.aprobarTurno(pool, jq, { turno: completo.id, huella: rev.huella, observacion: 'aprobado después del cierre' });
    const r = await revision(jq);
    assert.deepEqual(r.cambios.map((x) => [x.que, x.al_cerrar, x.hoy]), [['Turnos aprobados', '0', '1']]);
    assert.deepEqual(await cierre.pdfDeCierre(pool, jq, MES, 1), antes.pdf);
    assert.deepEqual(await cierre.archivoDeCierre(pool, jq, MES, 1, 'mes-2026-11.json'), antes.json);
});

test('volver a cerrar pide el motivo y agrega otra revisión: la anterior se conserva', { skip: SALTAR }, async () => {
    const jq = await sesion('jq');
    await assert.rejects(cerrar(jq, { observacion: '' }), /volver a cerrar el mes escribe por qué/);
    documentos.length = 0;
    assert.equal((await cerrar(jq, { observacion: 'Se aprobó un turno después del primer cierre' })).version, 2);
    assert.match(leible(documentos[0]), /Reemplaza a la revisión 01, que se conserva en el MES/);
    const r = await revision(jq);
    assert.deepEqual([r.cierres.map((c) => c.version), r.cambios], [[2, 1], []]);
    assert.equal(Buffer.from((await cierre.pdfDeCierre(pool, jq, MES, 1)).base64, 'base64').toString(), '%PDF-de mentira 1');
});

test('quien no ve la plata no baja lo cerrado ni ve cifras en pesos', { skip: SALTAR }, async () => {
    const op = await sesion('op');
    const r = await cierre.revisionCierre(pool, op, await informe(false));
    assert.deepEqual([r.puede, r.huella, r.cierres[0].descarga, r.cierres[0].archivos], [false, null, false, []]);
    assert.ok(!r.cambios.some((x) => /Pérdida/.test(x.que)) && !JSON.stringify(r).includes('perdida'));
    await assert.rejects(cierre.pdfDeCierre(pool, op, MES, 1), /tu cargo no las ve/);
    await assert.rejects(cierre.archivoDeCierre(pool, op, MES, 1, 'mes-2026-11.json'), /tu cargo no las ve/);
});

const insertar = (con, persona, { mes = MES, version = 1, observacion = 'motivo suficiente', pendientes = [], pdf = '%PDF-x' } = {}) => con.query(
    `INSERT INTO mes.cierre_mes (mes, version, persona, observacion, huella, cifras, pendientes, pdf, archivos, en)
     VALUES ($1, $2, $3, $4, $5, '{}', $6, $7, '{}', '2020-01-01') RETURNING ensayo, en`, [mes, version, persona, observacion, 'a'.repeat(64), JSON.stringify(pendientes), Buffer.from(pdf)]);

test('la base repite las reglas y no deja cambiar ni borrar un cierre', { skip: SALTAR }, async () => {
    const jq = await sesion('jq'), co = await sesion('co');
    await assert.rejects(insertar(pool, co.persona, { version: 3 }), /jefe de quesería o la gerencia/);
    await assert.rejects(insertar(pool, jq.persona, { mes: '2099-01' }), /todavía no ha empezado/);
    await assert.rejects(insertar(pool, jq.persona, { version: 5 }), /mientras tanto/);
    await assert.rejects(insertar(pool, jq.persona, { version: 3, observacion: 'no' }), /volver a cerrar/);
    await assert.rejects(insertar(pool, jq.persona, { mes: '2020-02', observacion: null, pendientes: ['algo'] }), /sin resolver/);
    await assert.rejects(insertar(pool, jq.persona, { mes: '2020-02', pdf: 'no es un pdf' }), /check|verifica|restricción/i);
    const viejo = (await insertar(pool, jq.persona, { mes: '2020-03', observacion: null })).rows[0];
    assert.equal(viejo.ensayo, false, 'un mes que ya terminó no es de ensayo');
    assert.ok(Date.now() - viejo.en.getTime() < 60000, 'la fecha la pone la base: no se puede atrasar');
    for (const sql of ["UPDATE mes.cierre_mes SET observacion = 'otra'", 'DELETE FROM mes.cierre_mes']) await assert.rejects(pool.query(sql), /permis|permission|historia|no se modifica/i, sql);
});

test('en la base real no se puede cerrar un mes que no ha terminado', { skip: SALTAR }, async () => {
    const admin = new Pool({ host: '127.0.0.1', port: servidor.puerto, user: 'postgres', password: servidor.claveAdmin, database: 'mes', max: 1 });
    try {
        const p = (await admin.query("INSERT INTO mes.persona (usuario, nombre) VALUES ('jefa', 'Jefatura de la base real') RETURNING id")).rows[0].id;
        await admin.query("INSERT INTO mes.persona_rol (persona, rol) VALUES ($1, 'JQ')", [p]);
        await assert.rejects(insertar(admin, p, { mes: mesDeHoy() }), /El mes no ha terminado/);
        assert.equal((await insertar(admin, p, { mes: '2020-01' })).rows[0].ensayo, false);
    } finally {
        await admin.end();
    }
});

test('desde la pantalla: cierra quien puede, y los demás ven que está cerrado sin la plata', { skip: SALTAR }, async () => {
    const { guardar } = require('../scripts/usuarios');
    const { crearPantalla } = require('../src/pantalla');
    const usuarios = path.join(servidor.tmp, 'usuarios-cierre.local.json');
    const clave = 'prueba-' + require('crypto').randomBytes(6).toString('hex');
    guardar(['jq.prueba', 'op.prueba'], clave, usuarios);
    const pantalla = crearPantalla({ entorno: 'pruebas', config: servidor.config, usuarios, aPdf });
    try {
        const total = await cuantos();
        assert.equal((await pantalla.atender('z', { accion: 'pdf_cierre', mes: MES, version: 1 })).pdf_cierre, null, 'sin entrar no se entrega nada');
        await pantalla.atender('j', { accion: 'entrar', usuario: 'jq.prueba', clave });
        await pantalla.atender('o', { accion: 'entrar', usuario: 'op.prueba', clave });
        const vista = await pantalla.atender('j', { accion: 'mensual', mes: MES });
        assert.equal(vista.mensual.cierre.puede, true);
        // lo mismo que manda el botón «Sí, cerrar el mes»
        const pedido = { accion: 'cerrar_mes', vista: 'mensual', datos: { mes: MES, huella: vista.mensual.cierre.huella, observacion: 'Cierre desde la pantalla', confirmo: true } };
        const no = await pantalla.atender('o', { ...pedido, roles: ['JQ'] });
        assert.deepEqual([no.aviso.bien, await cuantos()], [false, total]);
        const si = await pantalla.atender('j', pedido);
        assert.deepEqual([si.aviso.bien, si.hecho, si.mensual.mes, si.mensual.cierre.cierres.length], [true, true, MES, 3]);
        assert.match(si.aviso.texto, /Mes cerrado( \(de ensayo\))?: quedó guardada la revisión 03/);
        const pdf = await pantalla.atender('j', { accion: 'pdf_cierre', mes: MES, version: 3 });
        assert.deepEqual([pdf.pdf_cierre.nombre, pdf.mensual], ['LF-MES-IM-202611-R03.pdf', null]);
        const csv = await pantalla.atender('j', { accion: 'exportar_cierre', mes: MES, version: 3, archivo: 'mes-2026-11-ordenes.csv' });
        assert.equal(csv.archivo.nombre, 'mes-2026-11-ordenes-R03.csv');
        const op = await pantalla.atender('o', { accion: 'mensual', mes: MES });
        assert.deepEqual([op.mensual.cierre.cierres.length, op.mensual.cierre.puede, op.mensual.cierre.cierres[0].descarga], [3, false, false]);
        const negado = await pantalla.atender('o', { accion: 'pdf_cierre', mes: MES, version: 3 });
        assert.deepEqual([negado.pdf_cierre, negado.aviso.bien], [null, false]);
    } finally {
        await pantalla.cerrar();
    }
});
