// Pasar al MES lo anotado en papel (N-13): qué queda marcado, qué se exige y qué no se puede hacer.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const path = require('path');
const { levantar, SALTAR } = require('./pg_temporal');
const papel = require('../src/papel');
const { conHoja } = require('../src/papel_contexto');
const produccion = require('../src/produccion');
const calidad = require('../src/calidad');
const { HECHO } = require('../src/servicio_produccion');

// tablas con origen del dato que no se llenan desde una hoja
// disposicion es la decisión de Calidad sobre el destino: se toma en el momento. En devolucion todavía no escribe
// ninguna pantalla; cuando la haya, necesita la marca
const SIN_MARCA = ['devolucion', 'disposicion'];
// lo que se hace en el momento y no sale de un papel
// una devolución retiene lo que quedó en la planta y no se puede marcar como pasada de papel: se anota con su hora real
const EN_EL_MOMENTO = ['aprobar_receta', 'corregir', 'devolver'];

test('cada cosa que se anota está clasificada: o puede venir de una hoja o se hace en el momento', () => {
    for (const accion of Object.keys(HECHO)) {
        assert.notEqual(papel.esDePapel(accion), EN_EL_MOMENTO.includes(accion), `«${accion}» debe estar en una de las dos listas, y solo en una`);
    }
    assert.ok(papel.esDePapel('verificar'), 'la prueba del detector también se anota en papel');
    for (const a of ['decidir', 'disponer', 'pedido_orden', 'aprobar_turno', 'envio_encender', 'simular']) assert.equal(papel.esDePapel(a), false, a);
});

let servidor, pool;
const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, x.nombre, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id, x.nombre', [usuario + '.prueba']);
    return { persona: r.rows[0].id, nombre: r.rows[0].nombre, roles: r.rows[0].roles };
};
const hace = (horas) => new Date(Date.now() - horas * 3600000 - 5 * 3600000).toISOString().slice(0, 16);      // como lo manda un campo de fecha y hora
const leche = (extra = {}) => ({ ruta: 'Ruta de prueba', litros: 900, temperatura_c: 4, acidez_pct: 0.15, densidad: 1.031, grasa_pct: 3.5, proteina_pct: 3.2,
    alcohol: 'ESTABLE', antibioticos: 'NEGATIVO', adulteracion: 'NEGATIVO', ...extra });
const cuantos = async (tabla) => (await pool.query(`SELECT count(*)::int AS n FROM mes.${tabla}`)).rows[0].n;
const marcados = async () => (await pool.query('SELECT accion, tabla, unidad, persona, hoja::int AS hoja FROM mes.dato_en_papel ORDER BY num')).rows;
const HOJA = { numero: ' f-0012 ', motivo: 'MES_APAGADO', escrita_por: 'Operaria del turno' };
let hoja, op;
const desde = (accion, f, quien = op) => conHoja({ id: hoja.id, persona: quien.persona, accion }, f);

test.before(async () => {
    if (SALTAR) return;
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    pool = await require('../src/conexion').conectar('pruebas', servidor.config);
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

test('una hoja dice su número, por qué hubo papel y quién la llenó; el número no se repite', { skip: SALTAR }, async () => {
    op = await sesion('op');
    const co = await sesion('co');
    await assert.rejects(papel.abrirHoja(pool, co, HOJA), /no anota datos/);
    for (const [mal, texto] of [[{ numero: '' }, /número de la hoja/], [{ motivo: 'NADA' }, /por qué hubo/], [{ escrita_por: 'X' }, /quién llenó/],
        [{ motivo: 'OTRO' }, /Cuenta qué pasó/]]) {
        await assert.rejects(papel.abrirHoja(pool, op, { ...HOJA, ...mal }), texto);
    }
    hoja = await papel.abrirHoja(pool, op, HOJA);
    assert.deepEqual([hoja.numero, hoja.motivo_nombre, hoja.escrita_por], ['F-0012', 'El MES estaba apagado o caído', 'Operaria del turno']);
    await assert.rejects(papel.abrirHoja(pool, op, { ...HOJA, numero: 'F-0012' }), /ya existe.*Seguir pasando/);
    assert.equal((await papel.seguirHoja(pool, await sesion('ca'), { id: hoja.id })).numero, 'F-0012');
    await assert.rejects(papel.seguirHoja(pool, op, { id: 999 }), /no existe/);
    for (const raro of ['1; DROP', -1, 1.5, null, {}]) assert.equal(await papel.hojaPorId(pool, raro), null, String(raro));
});

test('sin hoja nada se marca; con hoja, la base marca todo lo que se guarda y exige la hora', { skip: SALTAR }, async () => {
    await produccion.recibirLeche(pool, op, leche({ hora: hace(2) }));
    assert.deepEqual(await marcados(), []);

    const antes = await cuantos('unidad');
    await assert.rejects(desde('recibir', () => produccion.recibirLeche(pool, op, leche())), /Escribe la hora que dice la hoja/);
    await assert.rejects(desde('recibir', () => produccion.recibirLeche(pool, op, leche({ hora: hace(-3) }))), /todavía no ha llegado/);
    assert.equal(await cuantos('unidad'), antes, 'lo rechazado no deja nada');

    const r = await desde('recibir', () => produccion.recibirLeche(pool, op, leche({ hora: hace(1) })));
    const m = await marcados();
    assert.ok(m.length >= 9 && m.every((x) => x.accion === 'recibir' && x.hoja === hoja.id && x.persona === op.persona), JSON.stringify(m));
    assert.ok(m.some((x) => x.tabla === 'unidad' && x.unidad === r.id) && m.filter((x) => x.tabla === 'lectura' && x.unidad === r.id).length === 8);

    // la marca no se queda pegada a lo siguiente que se anote en la misma conexión
    for (let i = 0; i < 6; i++) await produccion.recibirLeche(pool, op, leche({ hora: hace(0.5) }));
    assert.equal((await marcados()).length, m.length);
});

test('dos personas a la vez no se mezclan: solo queda marcado lo de quien está pasando la hoja', { skip: SALTAR }, async () => {
    const antes = (await marcados()).length;
    const todas = await Promise.all([1, 2, 3, 4].flatMap(() => [
        desde('recibir', () => produccion.recibirLeche(pool, op, leche({ ruta: 'De la hoja', hora: hace(1) }))),
        produccion.recibirLeche(pool, op, leche({ ruta: 'En el momento' }))]));
    const nuevas = (await marcados()).slice(antes).filter((x) => x.tabla === 'unidad').map((x) => x.unidad).sort();
    assert.deepEqual(nuevas, todas.filter((_, i) => i % 2 === 0).map((x) => x.id).sort());
});

test('pasadas 24 h se carga igual y queda como tarde; el lote dice qué le llegó en papel, también por su leche', { skip: SALTAR }, async () => {
    const ca = await sesion('ca'), jq = await sesion('jq');
    const vieja = await desde('recibir', () => produccion.recibirLeche(pool, op, leche({ hora: hace(30) })));
    assert.deepEqual((await papel.marcas(pool, [vieja.id])).map((x) => [x.numero, x.que, x.tarde]), [['F-0012', 'Leche recibida', true]]);

    // la tina se abre en el momento: no tiene marca propia, pero su leche sí
    await produccion.aprobarReceta(pool, ca, { receta: 'RM-Q1', version: 4 });
    const pide = (await pool.query(`SELECT material::text AS m FROM mes.receta_ingrediente WHERE receta = 'RM-Q1' AND version = 4 AND momento = 'INICIO'`)).rows;
    const insumos = [];
    for (const x of pide) {
        const i = await produccion.registrarInsumo(pool, op, { material: x.m, cantidad: 50, lote_proveedor: 'P-' + x.m, vence: '2027-12-31', hora: hace(40) });
        insumos.push({ id: i.id, cantidad: 1 });
    }
    const tina = await produccion.abrirLoteTina(pool, jq, { producto: 'Q1', leches: [{ id: vieja.id, litros: 500 }], insumos, pasteurizacion_c: 73, pasteurizacion_s: 16, hora: hace(0.2) });
    assert.deepEqual(await papel.marcas(pool, [tina.id]), []);
    assert.deepEqual((await papel.marcasDeLote(pool, tina.id)).map((x) => x.unidad), [vieja.id]);

    const panel = await papel.panelPapel(pool, op);
    const h = panel.hojas.find((x) => x.id === hoja.id);
    assert.equal(panel.horas, 24);
    assert.equal(h.tarde, 1);
    assert.equal(h.anotaciones.length, 6, 'una por cada vez que se guardó, no una por fila de la base: ' + JSON.stringify(h.anotaciones.map((a) => a.que)));
});

test('el papel no se salta las reglas, y la prueba del detector también pide su hora', { skip: SALTAR }, async () => {
    const ca = await sesion('ca');
    // una leche que no pasa los controles queda retenida igual que en el momento
    const mala = await desde('recibir', () => produccion.recibirLeche(pool, op, leche({ antibioticos: 'POSITIVO', hora: hace(1) })));
    assert.equal(mala.aceptada, false);
    assert.equal((await pool.query('SELECT estado FROM mes.estado_calidad WHERE unidad::text = $1', [mala.id])).rows[0].estado, 'RETENIDO');

    const prueba = { equipo: 'DETECTOR', resultado: 'CONFORME' };
    await assert.rejects(desde('verificar', () => calidad.registrarVerificacion(pool, ca, prueba), ca), /hora que dice la hoja/);
    await assert.rejects(desde('verificar', () => calidad.registrarVerificacion(pool, ca, { ...prueba, hecha_en: hace(-5) }), ca), /todavía no ha llegado/);
    await calidad.registrarVerificacion(pool, ca, { ...prueba, hecha_en: hace(3) });
    await desde('verificar', () => calidad.registrarVerificacion(pool, ca, { ...prueba, hecha_en: hace(2) }), ca);
    assert.deepEqual((await calidad.listarVerificaciones(pool)).map((v) => v.hoja), ['F-0012', null]);
});

test('toda tabla donde se anota un dato con su origen lleva la marca de papel, o está dicho por qué no', { skip: SALTAR }, async () => {
    const sin = (await pool.query(`SELECT c.relname AS t FROM pg_class c
        JOIN pg_attribute a ON a.attrelid = c.oid AND a.attname = 'origen' AND a.atttypid = 'mes.origen_dato'::regtype
        WHERE c.relnamespace = 'mes'::regnamespace AND c.relkind = 'r'
          AND NOT EXISTS (SELECT 1 FROM pg_trigger g WHERE g.tgrelid = c.oid AND g.tgname = 'marca_papel') ORDER BY 1`)).rows.map((x) => x.t);
    assert.deepEqual(sin, SIN_MARCA, 'una tabla nueva donde se anota a mano necesita el disparador marca_papel (ver la migración 016)');
});

test('el usuario del MES no puede inventar, cambiar ni borrar una marca o una hoja', { skip: SALTAR }, async () => {
    for (const sql of [
        `INSERT INTO mes.dato_en_papel (hoja, anotacion, accion, tabla, registro, ocurrido, persona) SELECT hoja, 1, 'x', 'x', 'x', now(), persona FROM mes.dato_en_papel LIMIT 1`,
        'DELETE FROM mes.dato_en_papel', `UPDATE mes.dato_en_papel SET accion = 'x'`, 'DELETE FROM mes.hoja_papel', `UPDATE mes.hoja_papel SET escrita_por = 'otra persona'`
    ]) await assert.rejects(pool.query(sql), /permiso|permission|no se (puede|modifica)|historia/i, sql);
});

test('desde la pantalla: la hoja viaja con lo que se anota; si no vale, no se guarda nada', { skip: SALTAR }, async () => {
    const { crearPantalla } = require('../src/pantalla');
    const { guardar } = require('../scripts/usuarios');
    const usuarios = path.join(servidor.tmp, 'usuarios-papel.local.json');
    const clave = 'prueba-' + require('crypto').randomBytes(6).toString('hex');
    guardar(['op.prueba', 'ca.prueba'], clave, usuarios);
    const pantalla = crearPantalla({ entorno: 'pruebas', config: servidor.config, usuarios });
    try {
        const sin = await pantalla.atender('a', { accion: 'papel' });
        assert.deepEqual([sin.papel, sin.hoja], [null, null], 'sin entrar no se entrega nada');
        await pantalla.atender('a', { accion: 'entrar', usuario: 'op.prueba', clave });
        const abierta = await pantalla.atender('a', { accion: 'hoja_abrir', datos: { numero: 'F-0020', motivo: 'SIN_RED', escrita_por: 'Operaria del turno' }, vista: 'papel' });
        assert.equal(abierta.hoja.numero, 'F-0020', JSON.stringify(abierta.aviso));
        assert.ok(abierta.papel.hojas.some((h) => h.numero === 'F-0020'));

        const antes = await cuantos('unidad');
        for (const mala of [999999, 'F-0020', 0]) {
            const r = await pantalla.atender('a', { accion: 'recibir', datos: leche({ hora: hace(1) }), hoja: mala });
            assert.match(r.aviso.texto, /no existe: no se guardó nada/, String(mala));
        }
        assert.equal(await cuantos('unidad'), antes);

        const bien = await pantalla.atender('a', { accion: 'recibir', datos: leche({ hora: hace(1) }), hoja: abierta.hoja.id, vista: 'produccion' });
        assert.match(bien.aviso.texto, /Leche recibida.*de la hoja F-0020/);
        const ultima = (await marcados()).at(-1);
        assert.deepEqual([ultima.accion, ultima.hoja], ['recibir', abierta.hoja.id]);

        const id = ultima.unidad;
        const rastreo = await pantalla.atender('a', { accion: 'rastrear', buscado: id, vista: 'rastreo' });
        assert.deepEqual(rastreo.rastreo.papel.map((m) => m.numero), ['F-0020']);

        // aprobar una receta se hace en el momento: aunque viaje la hoja, no queda marcado
        const cuantas = (await marcados()).length;
        await pantalla.atender('b', { accion: 'entrar', usuario: 'ca.prueba', clave });
        const aprobada = await pantalla.atender('b', { accion: 'aprobar_receta', datos: { receta: 'RM-Q2', version: 4 }, hoja: abierta.hoja.id });
        assert.equal(aprobada.aviso.bien, true, aprobada.aviso.texto);
        assert.equal((await marcados()).length, cuantas);
    } finally { await pantalla.cerrar(); }
});
