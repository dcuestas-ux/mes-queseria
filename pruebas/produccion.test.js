// De la leche al despacho: los tres criterios de la fase 4 (rastreo, retenido no se despacha, tiempo completo).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { conTina, sinReglaDelDetector } = require('./tina_de_prueba');
const { lineaDeTiempo } = require('../src/rastreo');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const usados = (ids) => ids.map((id) => ({ id, cantidad: 1 }));
const min = (m) => new Date(Date.parse('2026-11-23T00:00:00Z') + m * 60000);

// ───────── la línea de tiempo, sin base ─────────
test('la línea de tiempo no deja huecos: los tramos suman exactamente el total', () => {
    const l = lineaDeTiempo({
        recepcion: min(0), pasos: [{ fase: 'A', inicio: min(60), fin: min(90) }, { fase: 'B', inicio: min(100), fin: min(300) }],
        empaque: { inicio: min(360).toISOString(), fin: min(480).toISOString() }, despacho: min(2000)
    });
    assert.equal(l.tramos.reduce((s, t) => s + t.s, 0), l.total_s);
    assert.deepEqual(l.tramos.map((t) => [t.clase, t.s / 60]), [['espera', 60], ['paso', 30], ['espera', 10], ['paso', 200], ['espera', 60], ['empaque', 120], ['espera', 1520]]);
    assert.equal(l.completo, true);
    assert.match(l.tramos[0].nombre, /^Silo y pasteurización/);
    assert.match(l.tramos[2].nombre, /^Espera entre «A»/);
});

test('horas que se pisan no cuentan dos veces y se avisan; un paso en curso queda fuera', () => {
    const l = lineaDeTiempo({
        recepcion: min(0), pasos: [{ fase: 'A', inicio: min(10), fin: min(50) }, { fase: 'B', inicio: min(30), fin: min(70) }, { fase: 'C', inicio: min(80), fin: null }],
        empaque: null, despacho: null
    });
    assert.equal(l.tramos.reduce((s, t) => s + t.s, 0), l.total_s);
    assert.equal(l.total_s, 70 * 60);
    assert.match(l.avisos.join(' '), /antes de que termine/);
    assert.match(l.avisos.join(' '), /sigue en curso/);
    assert.equal(l.completo, false);
});

// ───────── con la base ─────────
let servidor, pool, almacen, calidad, prod, rastreo, simular, empaques;
const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id', [usuario + '.prueba']);
    return { persona: r.rows[0].id, roles: r.rows[0].roles };
};
const estado = async (u) => ((await pool.query('SELECT estado FROM mes.estado_calidad WHERE unidad::text = $1', [u])).rows[0] || {}).estado || null;
const ultima = async (u) => (await pool.query('SELECT max(num)::int AS n FROM mes.decision_calidad WHERE unidad = $1', [u])).rows[0].n;
const LECHE = {
    ruta: 'Ruta 3', litros: 4500, temperatura_c: 5, acidez_pct: 0.15, densidad: 1.031, grasa_pct: 3.6, proteina_pct: 3.2,
    alcohol: 'ESTABLE', antibioticos: 'NEGATIVO', adulteracion: 'NEGATIVO', hora: '2026-11-22T06:00'
};
const insumos = async (op) => {
    const ids = [];
    for (const material of ['CULTIVO_MESOFILO', 'CACL2', 'CUAJO']) {
        ids.push((await prod.registrarInsumo(pool, op, { material, cantidad: 1000, lote_proveedor: 'P-1', vence: '2027-01-31', hora: '2026-11-22T05:00' })).id);
    }
    return ids;
};
let cadena;                                                   // el lote simulado

test.before(async () => {
    if (SALTAR) return;
    const { conectar } = require('../src/conexion');
    calidad = require('../src/calidad'); prod = require('../src/produccion'); rastreo = require('../src/rastreo');
    simular = require('../src/simular_aguas_arriba').simularLote;
    const { importar } = require('../src/importador');
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    await sinReglaDelDetector(servidor);          // aquí se prueban otras reglas (ver tina_de_prueba.js)
    pool = await conectar('pruebas', servidor.config);
    almacen = require('../src/almacen_pg').crearAlmacenPg(pool);
    for (const d of ['tres_turnos', 'dia_tipico']) {
        for (const f of fs.readdirSync(path.join(BASE, d))) await importar(almacen, fs.readFileSync(path.join(BASE, d, f), 'utf8'), { simulado: true });
    }
    // uno entra antes de que el MES sepa cuántas piezas tuvo (como pasa si lo retienen en proceso)
    await pool.query(`INSERT INTO mes.unidad (id, tipo, producto, unidad_medida, origen) VALUES ('B-Q1-0232', 'LOTE_PRODUCTO', 'Q1', 'piezas', 'SIMULADO'),
        ('B-Q1-0241', 'LOTE_PRODUCTO', 'Q1', 'piezas', 'SIMULADO')`);
    await calidad.sincronizarLotes(pool, almacen);
    const datos = await calidad.leer(pool, almacen);
    empaques = new Map(calidad.todosLosLotes(datos.p).map((l) => [l.id, l]));
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

test('los controles de la leche: cada uno que falle se dice', () => {
    const { evaluarLeche } = require('../src/produccion');
    const p = { leche_temperatura_max_c: 6, leche_acidez_min_pct: 0.13, leche_acidez_max_pct: 0.17, leche_densidad_min: 1.030, leche_densidad_max: 1.033 };
    assert.deepEqual(evaluarLeche(LECHE, p), []);
    assert.deepEqual(evaluarLeche({ ...LECHE, temperatura_c: 6, acidez_pct: 0.13, densidad: 1.033 }, p), [], 'los límites son inclusivos');
    const f = evaluarLeche({ ...LECHE, temperatura_c: 7, acidez_pct: 0.19, densidad: 1.028, alcohol: 'INESTABLE', antibioticos: 'POSITIVO', adulteracion: 'POSITIVO' }, p);
    assert.equal(f.length, 6);
});

test('sin receta aprobada no se abre un lote de tina, y solo Calidad la aprueba', { skip: SALTAR }, async () => {
    const op = await sesion('op'), ca = await sesion('ca');
    const leche = await prod.recibirLeche(pool, op, LECHE);
    assert.equal(leche.aceptada, true);
    const pedido = { leches: [{ id: leche.id, litros: 100 }], insumos: usados(await insumos(op)), pasteurizacion_c: 73, pasteurizacion_s: 16, hora: '2026-11-22T08:00' };
    await assert.rejects(() => prod.abrirLoteTina(pool, op, pedido), /no está aprobada/);
    await assert.rejects(() => prod.aprobarReceta(pool, op, { receta: 'RM-Q1', version: 3 }), /no puede aprobar/);
    await prod.aprobarReceta(pool, ca, { receta: 'RM-Q1', version: 3 });
    assert.equal((await prod.abrirLoteTina(pool, op, pedido)).retenido, false);
});

test('la leche con antibióticos queda retenida y no se puede cargar en una tina', { skip: SALTAR }, async () => {
    const op = await sesion('op');
    const mala = await prod.recibirLeche(pool, op, { ...LECHE, antibioticos: 'POSITIVO' });
    assert.equal(mala.aceptada, false);
    assert.equal(await estado(mala.id), 'RETENIDO');
    await assert.rejects(async () => prod.abrirLoteTina(pool, op, { leches: [{ id: mala.id, litros: 500 }], insumos: usados(await insumos(op)), pasteurizacion_c: 73, pasteurizacion_s: 16, hora: '2026-11-22T08:00' }),
        /No se puede cargar .*retenido/);
});

test('no se carga más leche de la que queda, ni sin sus insumos, ni con un insumo vencido; pasteurizar bajo el límite retiene', { skip: SALTAR }, async () => {
    const op = await sesion('op');
    const leche = (await prod.recibirLeche(pool, op, { ...LECHE, litros: 600 })).id, ins = await insumos(op);
    const abrir = (cambios) => prod.abrirLoteTina(pool, op, { leches: [{ id: leche, litros: 400 }], insumos: usados(ins), pasteurizacion_c: 73, pasteurizacion_s: 16, hora: '2026-11-22T08:00', ...cambios });
    await assert.rejects(() => abrir({ leches: [{ id: leche, litros: 700 }] }), /solo quedan 600/);
    await assert.rejects(() => abrir({ insumos: usados(ins.slice(0, 2)) }), /Falta escoger/);
    const vencido = (await prod.registrarInsumo(pool, op, { material: 'CUAJO', cantidad: 10, lote_proveedor: 'V-1', vence: '2026-01-01' })).id;
    await assert.rejects(() => abrir({ insumos: usados([ins[0], ins[1], vencido]) }), /vencido/);
    await assert.rejects(() => abrir({ hora: '2026-11-21T08:00' }), /se recibió después/);
    const frio = await abrir({ pasteurizacion_c: 70 });
    assert.equal(frio.retenido, true);
    assert.equal(await estado(frio.id), 'RETENIDO');
    await assert.rejects(() => abrir({}), /solo quedan 200/);
});

test('los pasos van en orden, uno a la vez y sin horas hacia atrás', { skip: SALTAR }, async () => {
    const op = await sesion('op');
    const leche = (await prod.recibirLeche(pool, op, LECHE)).id;
    const lote = (await prod.abrirLoteTina(pool, op, { leches: [{ id: leche, litros: 100 }], insumos: usados(await insumos(op)), pasteurizacion_c: 73, pasteurizacion_s: 16, hora: '2026-11-22T08:00' })).id;
    const paso = (nombre, accion, hora) => prod.anotarPaso(pool, op, { lote, paso: nombre, accion, hora });
    await assert.rejects(() => paso('Dosificar', 'iniciar', '2026-11-22T08:10'), /sigue es «Verificar la tina»/);
    await paso('Verificar la tina', 'iniciar', '2026-11-22T08:10');
    await assert.rejects(() => paso('Cargar la leche', 'iniciar', '2026-11-22T08:20'), /Primero termina/);
    await assert.rejects(() => paso('Verificar la tina', 'terminar', '2026-11-22T08:05'), /anterior a lo último/);
    await assert.rejects(() => paso('Verificar la tina', 'terminar', '2026-11-22T08:20'), /limpieza/);
    await prod.anotarLimpieza(pool, op, { equipo: 'TQ-301', resultado: 'CONFORME', inicio: '2026-11-22T08:05', fin: '2026-11-22T08:09' });
    await paso('Verificar la tina', 'terminar', '2026-11-22T08:20');
    await assert.rejects(() => paso('Verificar la tina', 'terminar', '2026-11-22T08:30'), /no está en curso/);
    await paso('Cargar la leche', 'iniciar', '2026-11-22T08:20');
    await assert.rejects(async () => prod.anotarPaso(pool, await sesion('co'), { lote, paso: 'Cargar la leche', accion: 'terminar' }), /no puede anotar/);
    // se sigue hasta el corte: así deja libre la tina para las pruebas que siguen
    await paso('Cargar la leche', 'terminar', '2026-11-22T08:25');
    for (const [nombre, ini, fin] of [['Ajustar temperatura', 26, 29], ['Dosificar', 31, 34], ['Coagular y cortar', 36, 40]]) {
        await paso(nombre, 'iniciar', `2026-11-22T08:${ini}`);
        await paso(nombre, 'terminar', `2026-11-22T08:${fin}`);
    }
});

test('un lote simulado completo: del queso empacado a la leche en mucho menos de 5 minutos', { skip: SALTAR }, async () => {
    cadena = await simular(pool, empaques.get('B-Q1-0231'));
    const r = await rastreo.rastrear(pool, 'B-Q1-0231');
    assert.ok(r.tardo_ms < 5000, `tardó ${r.tardo_ms} ms`);
    const ids = r.atras.map((x) => x.id);
    for (const esperado of [cadena.leche, cadena.tina, ...cadena.insumos]) assert.ok(ids.includes(esperado), esperado);
    const leche = r.atras.find((x) => x.id === cadena.leche);
    assert.ok(leche.lecturas.some((x) => x.variable === 'antibioticos_positivo' && x.valor === 0));
    assert.match(r.atras.find((x) => x.id === cadena.tina).receta, /^RM-Q1 v\d+$/);
    assert.equal(leche.origen, 'SIMULADO');
    const adelante = await rastreo.rastrear(pool, cadena.leche);
    assert.ok(adelante.adelante.some((x) => x.id === 'B-Q1-0231'));
    const cuantas = async () => (await pool.query('SELECT count(*)::int AS n FROM mes.unidad')).rows[0].n;
    const antes = await cuantas();
    await assert.rejects(() => simular(pool, empaques.get('B-Q1-0231')), /ya viene de/);
    assert.equal(await cuantas(), antes, 'repetir la simulación no deja partidas sueltas');
});

test('el lote explica su duración completa: los tramos suman de la leche al empaque, y luego al despacho', { skip: SALTAR }, async () => {
    const antes = await rastreo.recorrido(pool, 'B-Q1-0231', empaques);
    assert.equal(antes.completo, false);
    assert.ok(Math.abs(antes.tramos.reduce((s, t) => s + t.s, 0) - antes.total_s) < 1e-6);
    assert.deepEqual(antes.avisos, []);
    assert.equal(antes.tramos.filter((t) => t.clase === 'paso').length, 9);
    assert.equal(antes.hasta.toISOString(), new Date(empaques.get('B-Q1-0231').fin).toISOString());
    assert.equal(antes.tramos.find((t) => t.nombre === 'Moldear y prensar').estandar_min, 80);
});

test('un lote retenido, o hecho con leche retenida, no se despacha; liberado sí, sin pasarse de piezas', { skip: SALTAR }, async () => {
    const ca = await sesion('ca'), op = await sesion('op');
    const pedido = { lote: 'B-Q1-0231', cliente: 'Cadena de prueba', remision: 'R-100', piezas: 100, hora: '2026-11-24T06:00' };
    await assert.rejects(() => prod.despachar(pool, op, pedido), /no lo ha liberado/);
    await calidad.decidir(pool, ca, { unidad: 'B-Q1-0231', estado: 'LIBERADO', motivo: 'resultados conformes', visto: await ultima('B-Q1-0231') });
    // la leche aceptada no tenía ninguna decisión, y aun así se puede retener después
    assert.equal(await ultima(cadena.leche), null);
    await calidad.decidir(pool, op, { unidad: cadena.leche, estado: 'RETENIDO', motivo: 'resultado tardío del laboratorio', visto: null });
    await assert.rejects(() => calidad.decidir(pool, ca, { unidad: cadena.leche, estado: 'LIBERADO', motivo: 'con la pantalla vieja', visto: null }), /cambió mientras/);
    await assert.rejects(() => prod.despachar(pool, op, pedido), new RegExp(`${cadena.leche} está retenido`));
    await calidad.decidir(pool, ca, { unidad: cadena.leche, estado: 'LIBERADO', motivo: 'se repitió el análisis', visto: await ultima(cadena.leche) });
    await assert.rejects(() => prod.despachar(pool, op, { ...pedido, piezas: 5000 }), /quedan 1094 piezas/);
    await assert.rejects(async () => prod.despachar(pool, await sesion('co'), pedido), /no puede despachar/);
    await assert.rejects(() => prod.despachar(pool, op, { ...pedido, piezas: 1.5 }), /enteras/);
    await prod.despachar(pool, op, pedido);
    const r = await rastreo.rastrear(pool, cadena.leche);
    assert.deepEqual(r.despachos.map((d) => [d.unidad, d.cliente, d.cantidad]), [['B-Q1-0231', 'Cadena de prueba', 100]]);
    const l = await rastreo.recorrido(pool, 'B-Q1-0231', empaques);
    assert.equal(l.completo, true);
    assert.ok(Math.abs(l.tramos.reduce((s, t) => s + t.s, 0) - l.total_s) < 1e-6);
});

test('la simulación no corre en la base real, y sin enlace un lote no tiene recorrido', { skip: SALTAR }, async () => {
    const { conectar } = require('../src/conexion');
    const real = await conectar('real', servidor.config);
    try { await assert.rejects(() => simular(real, empaques.get('B-Q1-0233')), /solo corre en la base de pruebas/); } finally { await real.end(); }
    assert.equal(await rastreo.recorrido(pool, 'B-Q1-0233', empaques), null);
    assert.equal(await rastreo.rastrear(pool, 'NO-EXISTE'), null);
});

test('un lote que entró sin terminar no se despacha sin piezas contadas; la cantidad se completa una sola vez', { skip: SALTAR }, async () => {
    const ca = await sesion('ca'), op = await sesion('op');
    await pool.query(`INSERT INTO mes.unidad (id, tipo, producto, unidad_medida, origen) VALUES ('B-Q1-EN-CURSO', 'LOTE_PRODUCTO', 'Q1', 'piezas', 'SIMULADO')`);
    await conTina(servidor, 'B-Q1-EN-CURSO');
    await calidad.decidir(pool, ca, { unidad: 'B-Q1-EN-CURSO', estado: 'LIBERADO', motivo: 'para la prueba', visto: null });
    await assert.rejects(() => prod.despachar(pool, op, { lote: 'B-Q1-EN-CURSO', cliente: 'Cadena', remision: 'R-2', piezas: 10 }), /no ha terminado/);
    await pool.query(`UPDATE mes.unidad SET cantidad = 50 WHERE id = 'B-Q1-EN-CURSO'`);
    await assert.rejects(() => pool.query(`UPDATE mes.unidad SET cantidad = 500 WHERE id = 'B-Q1-EN-CURSO'`), /solo se puede completar/);
    await assert.rejects(() => pool.query(`UPDATE mes.unidad SET origen = 'PERSONA' WHERE id = 'B-Q1-EN-CURSO'`), /permission denied|permiso denegado/);
});

test('al sincronizar se completan las piezas del lote que ya terminó; el que sigue en proceso queda sin contar', { skip: SALTAR }, async () => {
    const de = async (id) => (await pool.query('SELECT cantidad::int AS n FROM mes.unidad WHERE id::text = $1', [id])).rows[0].n;
    assert.ok(empaques.get('B-Q1-0241').fin && !empaques.get('B-Q1-0232').fin);
    assert.equal(await de('B-Q1-0241'), empaques.get('B-Q1-0241').buenas);
    assert.equal(await de('B-Q1-0232'), null);
});

// ───────── lo mismo, con los mensajes que manda el navegador ─────────
test('con la pantalla: de la leche al despacho, con los roles de cada quien', { skip: SALTAR }, async () => {
    const { crearPantalla } = require('../src/pantalla');
    const { crear } = require('../src/acceso');
    const clave = 'p' + crypto.randomBytes(12).toString('hex');
    const usuarios = path.join(servidor.tmp, 'usuarios.local.json');
    fs.writeFileSync(usuarios, JSON.stringify({ usuarios: ['jq', 'op', 'ca', 'co'].map((x) => ({ usuario: x + '.prueba', ...crear(clave) })) }));
    const errores = [];
    const pantalla = crearPantalla({ config: servidor.config, usuarios, registrar: (x) => errores.push(x) });
    const pedir = (c, accion, mas = {}) => pantalla.atender(c, { accion, ...mas });
    try {
        for (const accion of ['produccion', 'rastrear', 'recibir', 'despachar', 'simular', 'aprobar_receta']) {
            const v = await pedir('nadie', accion, { vista: 'produccion', buscado: 'B-Q1-0231', datos: LECHE });
            assert.deepEqual([v.sesion, v.produccion, v.rastreo], [null, null, null], accion);
        }
        for (const r of ['op', 'ca', 'co']) await pedir(r, 'entrar', { usuario: r + '.prueba', clave });

        const co = await pedir('co', 'recibir', { datos: LECHE, vista: 'produccion' });
        assert.match(co.aviso.texto, /no puede recibir/);
        assert.deepEqual([co.sesion.puede.recibir, co.sesion.puede.despachar, !!co.hecho], [false, false, false]);

        // lo que el navegador diga sobre quién es o sobre «simulado» no cuenta
        const rec = await pedir('op', 'recibir', { datos: { ...LECHE, ruta: 'Ruta por pantalla', simulado: true, persona: 1 }, simulado: true, vista: 'produccion' });
        assert.match(rec.aviso.texto, /^Leche recibida: LECHE-/);
        const leche = rec.produccion.partidas.find((x) => x.referencia === 'Ruta por pantalla');
        assert.deepEqual([leche.origen, leche.queda, leche.impedimento], ['PERSONA', 4500, null]);

        const mala = await pedir('op', 'recibir', { datos: { ...LECHE, temperatura_c: '9', ruta: 'Ruta tibia' }, vista: 'produccion' });
        assert.match(mala.aviso.texto, /quedó RETENIDA: llegó a 9/);
        assert.deepEqual([mala.aviso.bien, mala.hecho], [false, true], 'se guardó, aunque quedó retenida');

        const ids = [];
        for (const material of ['CULTIVO_MESOFILO', 'CACL2', 'CUAJO']) {
            const v = await pedir('op', 'insumo', { datos: { material, cantidad: '100', lote_proveedor: 'PANT-' + material, vence: '2027-01-31', hora: '2026-11-22T05:30' }, vista: 'produccion' });
            ids.push(v.aviso.texto.split(': ')[1]);
        }
        const abierto = await pedir('op', 'tina', { datos: { leches: [{ id: leche.id, litros: '4500' }], insumos: usados(ids), pasteurizacion_c: '73', pasteurizacion_s: '16', hora: '2026-11-22T08:00' }, vista: 'produccion' });
        const lote = abierto.aviso.texto.split(': ')[1];
        let tina = abierto.produccion.tinas.find((x) => x.id === lote);
        assert.deepEqual([tina.siguiente, tina.en_curso, tina.queso_kg], ['Verificar la tina', null, null]);
        let v = await pedir('op', 'paso', { datos: { lote, paso: tina.siguiente, accion: 'iniciar', hora: '2026-11-22T08:10' }, vista: 'produccion' });
        tina = v.produccion.tinas.find((x) => x.id === lote);
        assert.deepEqual([tina.en_curso, tina.siguiente], ['Verificar la tina', null]);
        assert.ok(v.produccion.sin_tina.some((x) => x.id === 'B-Q1-0233'));
        await pedir('op', 'queso', { datos: { lote, kg: '545', humedad_pct: '55' }, vista: 'produccion' });
        v = await pedir('op', 'enlazar', { datos: { lote, empacado: 'B-Q1-0233' }, vista: 'produccion' });
        assert.deepEqual(v.produccion.tinas.find((x) => x.id === lote).empacados, ['B-Q1-0233']);

        // rastreo y decisión sobre la leche desde la misma pantalla
        v = await pedir('ca', 'rastrear', { buscado: 'B-Q1-0233' });
        assert.ok(v.rastreo.resultado.atras.some((x) => x.id === leche.id && x.referencia === 'Ruta por pantalla'));
        assert.equal(v.rastreo.resultado.unidad.cuando, empaques.get('B-Q1-0233').inicio, 'la fecha del lote empacado es la del empaque, no la de cuando se anotó');
        assert.equal(v.rastreo.recorrido_de, 'B-Q1-0233');
        v = await pedir('ca', 'decidir', { unidad: leche.id, estado: 'RETENIDO', motivo: 'el laboratorio reportó tarde', visto: null, vista: 'rastreo', buscado: leche.id });
        assert.equal(v.aviso.texto, 'Decisión guardada');
        assert.equal(v.rastreo.resultado.unidad.estado, 'RETENIDO');
        assert.match(v.rastreo.despachables.find((x) => x.id === 'B-Q1-0233').porque, new RegExp(leche.id + ' está retenido'));
        const bloqueado = await pedir('op', 'despachar', { datos: { lote: 'B-Q1-0233', cliente: 'Cadena', remision: 'R-9', piezas: '1' }, vista: 'rastreo' });
        assert.ok(!bloqueado.hecho && !bloqueado.aviso.bien);
        assert.match(bloqueado.aviso.texto, /No se puede despachar B-Q1-0233/);

        // la historia inventada es solo para lotes simulados sin historia, y la pide quien anota producción
        assert.match((await pedir('co', 'simular', { empacado: 'B-Q1-0241' })).aviso.texto, /no puede anotar/);
        assert.match((await pedir('op', 'simular', { empacado: 'B-Q1-EN-CURSO' })).aviso.texto, /no se sabe cuándo/);
        await pool.query(`INSERT INTO mes.unidad (id, tipo, producto, unidad_medida, origen) VALUES ('B-Q1-REAL', 'LOTE_PRODUCTO', 'Q1', 'piezas', 'SCADA')`);
        assert.match((await pedir('op', 'simular', { empacado: 'B-Q1-REAL' })).aviso.texto, /no es simulado/);
        const sim = await pedir('op', 'simular', { empacado: 'B-Q1-0241', vista: 'produccion' });
        assert.match(sim.aviso.texto, /Historia SIMULADA creada/);
        assert.ok(sim.produccion.tinas.some((x) => x.origen === 'SIMULADO' && x.empacados.includes('B-Q1-0241')));

        // el refresco trae la pestaña que se está mirando; mensajes raros no tumban nada
        const ref = await pedir('op', 'refrescar', { vista: 'rastreo', buscado: 'NO-EXISTE' });
        assert.equal(ref.rastreo.resultado, null);
        for (const accion of ['recibir', 'insumo', 'tina', 'paso', 'queso', 'enlazar', 'despachar', 'aprobar_receta', 'simular', 'rastrear', 'constructor', '__proto__']) {
            await pedir('op', accion, { datos: null, buscado: { x: 1 }, empacado: ["'; DROP TABLE mes.unidad; --"] });
        }
        assert.ok((await pedir('op', 'refrescar')).sesion);
        assert.deepEqual(errores, [], 'ningún mensaje raro llegó a ser un error de la base');
    } finally { await pantalla.cerrar(); }
});
