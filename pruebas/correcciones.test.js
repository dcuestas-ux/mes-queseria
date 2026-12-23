// Corregir un dato mal escrito: lo de antes se conserva, cada quien corrige solo lo suyo y nunca destraba solo.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { conTina, sinReglaDelDetector } = require('./tina_de_prueba');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
let servidor, pool, almacen, calidad, prod, corr, rastreo, simular, empaques, cadena;

const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id', [usuario + '.prueba']);
    return { persona: r.rows[0].id, roles: r.rows[0].roles };
};
const uno = async (sql, args) => (await pool.query(sql, args)).rows[0];
const estado = async (u) => ((await uno('SELECT estado FROM mes.estado_calidad WHERE unidad::text = $1', [u])) || {}).estado || null;
const ultima = async (u) => (await uno('SELECT max(num)::int AS n FROM mes.decision_calidad WHERE unidad = $1', [u])).n;
const liberar = async (u) => calidad.decidir(pool, await sesion('ca'), { unidad: u, estado: 'LIBERADO', motivo: 'resultados conformes', visto: await ultima(u) });
const lista = async (quien, u) => corr.corregibles(pool, await sesion(quien), u);
const MOTIVO = 'se escribió mal al anotarlo';
const usados = (ids) => ids.map((id) => ({ id, cantidad: 1 }));
// como lo hace una persona: mira la lista, escoge y manda lo que veía
async function corregir(quien, u, id, valor, mas = {}) {
    const s = await sesion(quien);
    const item = (await corr.corregibles(pool, s, u)).find((x) => (typeof id === 'string' ? x.id === id : id.test(x.id + ' ' + x.nombre)));
    return corr.corregir(pool, s, { unidad: u, item: item ? item.id : String(id), antes: item ? item.actual : '', valor, motivo: MOTIVO, ...mas });
}

const LECHE = {
    ruta: 'Ruta 3', litros: 4500, temperatura_c: 5, acidez_pct: 0.15, densidad: 1.031, grasa_pct: 3.6, proteina_pct: 3.2,
    alcohol: 'ESTABLE', antibioticos: 'NEGATIVO', adulteracion: 'NEGATIVO', hora: '2026-11-22T06:00'
};
const recibir = async (cambios) => (await prod.recibirLeche(pool, await sesion('op'), { ...LECHE, ...cambios })).id;
async function nuevaTina(leche, litros, mas = {}) {
    const op = await sesion('op'), insumos = [];
    for (const material of ['CULTIVO_MESOFILO', 'CACL2', 'CUAJO']) {
        insumos.push((await prod.registrarInsumo(pool, op, { material, cantidad: 100, lote_proveedor: 'P-1', vence: '2027-01-31', hora: '2026-11-22T05:00' })).id);
    }
    const r = await prod.abrirLoteTina(pool, op, { leches: [{ id: leche, litros }], insumos: usados(insumos), pasteurizacion_c: 73, pasteurizacion_s: 16, hora: '2026-11-22T08:00', ...mas });
    return { id: r.id, insumos };
}

test.before(async () => {
    if (SALTAR) return;
    const { conectar } = require('../src/conexion');
    calidad = require('../src/calidad'); prod = require('../src/produccion'); corr = require('../src/correcciones'); rastreo = require('../src/rastreo');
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
    await calidad.sincronizarLotes(pool, almacen);
    await require('./tina_de_prueba').sinVencer(servidor);
    const datos = await calidad.leer(pool, almacen);
    empaques = new Map(calidad.todosLosLotes(datos.p).map((l) => [l.id, l]));
    await prod.aprobarReceta(pool, await sesion('ca'), { receta: 'RM-Q1', version: 3 });
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

test('cada quien ve para corregir solo lo suyo; el operador, nada', { skip: SALTAR }, async () => {
    const leche = await recibir({});
    const ids = async (q) => (await lista(q, leche)).map((x) => x.id);
    assert.deepEqual(await ids('op'), []);
    assert.deepEqual(await ids('co'), []);
    assert.deepEqual(await ids('jq'), ['referencia', 'cantidad', 'hora']);
    assert.equal((await ids('ca')).length, 3 + 8);
    await assert.rejects(() => corregir('op', leche, 'cantidad', 100), /solo los corrigen/);
    await assert.rejects(() => corregir('jq', leche, 'medida:antibioticos_positivo', 'NEGATIVO'), /no se puede corregir/);
    assert.ok((await lista('ca', leche)).every((x) => !('aplicar' in x)));
});

test('corregir una temperatura mal escrita no levanta la retención; queda lo de antes y Calidad decide', { skip: SALTAR }, async () => {
    const leche = await recibir({ temperatura_c: 9 });
    assert.equal(await estado(leche), 'RETENIDO');
    const r = await corregir('ca', leche, 'medida:temperatura_llegada', '4,9');
    assert.deepEqual(r, { retenidas: [], sigue_retenida: true });
    assert.equal(await estado(leche), 'RETENIDO');
    const todas = (await pool.query(`SELECT valor::float8 AS v FROM mes.lectura WHERE unidad::text = $1 AND variable = 'temperatura_llegada' ORDER BY num`, [leche])).rows;
    assert.deepEqual(todas.map((x) => x.v), [9, 4.9], 'lo de antes no se borra');
    assert.equal((await rastreo.rastrear(pool, leche)).unidad.lecturas.filter((x) => x.variable === 'temperatura_llegada').length, 1, 'se muestra solo lo vigente');
    const h = await corr.historial(pool, [leche]);
    assert.deepEqual([h[0].que, h[0].motivo, h[0].persona], ['Temperatura de llegada: 9 → 4,9', MOTIVO, 'Calidad de prueba']);
    await liberar(leche);
    await corregir('ca', leche, 'medida:temperatura_llegada', 4.8);                // corregir otra vez la corrección
    assert.equal(await estado(leche), 'LIBERADO');
});

test('si el dato corregido es el que no cumple, retiene; y no vuelve a retener por algo que Calidad ya vio', { skip: SALTAR }, async () => {
    const leche = await recibir({});
    const r = await corregir('ca', leche, 'medida:antibioticos_positivo', 'POSITIVO');
    assert.deepEqual(r.retenidas, [leche]);
    assert.equal(await estado(leche), 'RETENIDO');
    await liberar(leche);                                                         // Calidad la libera tras repetir el análisis
    assert.deepEqual((await corregir('jq', leche, 'referencia', 'Ruta 4')).retenidas, []);
    assert.equal(await estado(leche), 'LIBERADO');
});

test('motivo obligatorio, mismo dato rechazado y no se corrige a ciegas', { skip: SALTAR }, async () => {
    const leche = await recibir({});
    await assert.rejects(() => corregir('ca', leche, 'cantidad', 4000, { motivo: 'error' }), /por qué se corrige/);
    await assert.rejects(() => corregir('ca', leche, 'cantidad', 4500), /mismo dato/);
    await assert.rejects(() => corregir('ca', leche, 'cantidad', 4000, { antes: '3000' }), /cambió mientras/);
    await assert.rejects(() => corregir('ca', leche, 'hora', ''), /Escribe la fecha/);
    await assert.rejects(() => corregir('ca', leche, 'hora', '2099-01-01T00:00'), /todavía no ha llegado/);
    await assert.rejects(() => corregir('ca', leche, 'medida:densidad', 'mucha'), /debe estar entre/);
    await assert.rejects(() => corregir('ca', leche, 'inventado', 1), /no se puede corregir/);
});

test('litros recibidos y horas: no se dejan contradiciendo lo que ya los usó', { skip: SALTAR }, async () => {
    const leche = await recibir({}), tina = await nuevaTina(leche, 3000);
    await assert.rejects(() => corregir('jq', leche, 'cantidad', 2000), /Ya hay anotados 3000 L/);
    await corregir('jq', leche, 'cantidad', 3200);
    assert.equal((await uno('SELECT cantidad::float8 AS n FROM mes.unidad WHERE id::text = $1', [leche])).n, 3200);
    await assert.rejects(() => corregir('jq', leche, 'hora', '2026-11-22T09:00'), new RegExp('ya se usó en ' + tina.id));
    await assert.rejects(() => corregir('jq', tina.id, 'hora', '2026-11-22T05:30'), /se recibió después/);
    await corregir('jq', tina.id, 'hora', '2026-11-22T07:30');
    const h = (await corr.historial(pool, [leche, tina.id])).map((x) => x.que).sort();
    assert.deepEqual(h, ['Cantidad recibida: 4500 → 3200', 'Hora: 2026-11-22 08:00 → 2026-11-22 07:30']);
});

test('adelantar la hora de llegada retiene la tina si la leche había pasado demasiado en silo; igual un insumo vencido', { skip: SALTAR }, async () => {
    const leche = await recibir({}), tina = await nuevaTina(leche, 1000);
    const r = await corregir('jq', leche, 'hora', '2026-11-20T06:00');
    assert.deepEqual(r.retenidas, [tina.id]);
    const otra = await recibir({}), segunda = await nuevaTina(otra, 1000);
    await assert.rejects(() => corregir('jq', segunda.insumos[2], 'vence', '2026-01-01'), /no se puede corregir/);
    assert.deepEqual((await corregir('ca', segunda.insumos[2], 'vence', '2026-01-01')).retenidas, [segunda.id]);
});

test('horas de los pasos: en orden, reabrir el último y quitar uno que no se había empezado', { skip: SALTAR }, async () => {
    const tina = (await nuevaTina(await recibir({}), 1000)).id, op = await sesion('op');
    const paso = (nombre, accion, hora) => prod.anotarPaso(pool, op, { lote: tina, paso: nombre, accion, hora });
    await prod.anotarLimpieza(pool, op, { equipo: 'TQ-301', resultado: 'CONFORME', inicio: '2026-11-22T08:01', fin: '2026-11-22T08:09' });
    await paso('Verificar la tina', 'iniciar', '2026-11-22T08:10');
    await paso('Verificar la tina', 'terminar', '2026-11-22T08:20');
    await paso('Cargar la leche', 'iniciar', '2026-11-22T08:25');
    assert.deepEqual(await corr.historial(pool, [tina]), [], 'terminar un paso no es una corrección');
    await assert.rejects(() => corregir('jq', tina, 'inicio:Cargar la leche', '2026-11-22T08:15'), /antes de las 2026-11-22 08:20/);
    await assert.rejects(() => corregir('jq', tina, 'fin:Verificar la tina', '2026-11-22T08:40'), /siguiente empezó/);
    await assert.rejects(() => corregir('jq', tina, 'reabrir:Verificar la tina', null), /no se puede corregir/);
    await corregir('jq', tina, 'fin:Verificar la tina', '2026-11-22T08:22');
    await corregir('jq', tina, 'quitar:Cargar la leche', null);
    await corregir('ca', tina, 'reabrir:Verificar la tina', null);
    await assert.rejects(() => paso('Cargar la leche', 'iniciar', '2026-11-22T08:30'), /Primero termina/);
    await paso('Verificar la tina', 'terminar', '2026-11-22T08:21');
    await paso('Cargar la leche', 'iniciar', '2026-11-22T08:30');
    const v = (await pool.query('SELECT fase, fin FROM mes.fase_vigente WHERE unidad::text = $1 ORDER BY num', [tina])).rows;
    assert.deepEqual(v.map((x) => [x.fase, !!x.fin]), [['Verificar la tina', true], ['Cargar la leche', false]]);
    const h = (await corr.historial(pool, [tina])).map((x) => x.que);
    assert.equal(h.length, 3);
    assert.ok(h.some((x) => x.endsWith('→ se quitó')) && h.some((x) => x.endsWith('en curso')));
    // se sigue hasta el corte: así deja libre la tina para las pruebas que siguen
    await paso('Cargar la leche', 'terminar', '2026-11-22T08:35');
    for (const [nombre, ini, fin] of [['Ajustar temperatura', 36, 39], ['Dosificar', 41, 44], ['Coagular y cortar', 46, 50]]) {
        await paso(nombre, 'iniciar', `2026-11-22T08:${ini}`);
        await paso(nombre, 'terminar', `2026-11-22T08:${fin}`);
    }
});

test('cambiar los litros usados no retiene nada; no se pasa de lo que había', { skip: SALTAR }, async () => {
    const leche = await recibir({ litros: 2000 }), tina = (await nuevaTina(leche, 1500)).id;
    await liberar(tina);
    await assert.rejects(() => corregir('ca', tina, /^litros:.*Litros usados/, 2500), /solo hay 2000 L/);
    const r = await corregir('ca', tina, /^litros:/, 1800);
    assert.deepEqual(r.retenidas, []);
    assert.equal(await estado(tina), 'LIBERADO');
    assert.equal((await rastreo.rastrear(pool, tina)).unidad.litros, 1800);
    assert.match((await corr.historial(pool, [tina]))[0].que, new RegExp(`^Litros de ${leche} en ${tina}: antes 1500$`));
});

test('quitar de un lote la leche retenida NO lo destraba: queda retenido hasta que Calidad lo revise', { skip: SALTAR }, async () => {
    cadena = await simular(pool, empaques.get('B-Q1-0231'));
    const ca = await sesion('ca'), jq = await sesion('jq');
    await liberar('B-Q1-0231');
    await calidad.decidir(pool, ca, { unidad: cadena.leche, estado: 'RETENIDO', motivo: 'resultado tardío', visto: null });
    const pedido = { lote: 'B-Q1-0231', cliente: 'Cadena', remision: 'R-1', piezas: 10 };
    await assert.rejects(() => prod.despachar(pool, jq, pedido), /está retenido/);
    await assert.rejects(() => corregir('jq', cadena.tina, /Litros usados|no entró/, null), /no se puede corregir/);
    const r = await corregir('ca', cadena.tina, new RegExp(`desunir:.*${cadena.leche}`), null);
    assert.deepEqual(r.retenidas.sort(), ['B-Q1-0231', cadena.tina].sort());
    await assert.rejects(() => prod.despachar(pool, jq, pedido), /no lo ha liberado|está retenido/);
    assert.ok((await corr.historial(pool, [cadena.leche])).some((x) => x.que.includes('Se quitó que')), 'al rastrear la leche se ve que estuvo');
    assert.ok(!(await rastreo.rastrear(pool, cadena.leche)).adelante.length);
    assert.equal(await rastreo.recorrido(pool, 'B-Q1-0231', empaques), null, 'sin leche no hay desde cuándo contar');
});

test('anotar la partida que faltó se puede aunque esté retenida, y entonces el lote queda bloqueado', { skip: SALTAR }, async () => {
    const buena = await recibir({}), tina = (await nuevaTina(buena, 1000)).id;
    const mala = await recibir({ antibioticos: 'POSITIVO' });
    await corregir('ca', tina, 'agregar', { partida: mala, cantidad: 200 });
    assert.match((await uno('SELECT mes.impedimento(x.unidad) AS p FROM mes.atras($1) x WHERE mes.impedimento(x.unidad) IS NOT NULL', [tina])).p, /retenido/);
    assert.equal((await rastreo.rastrear(pool, tina)).unidad.litros, 1200);
    const tarde = await recibir({ hora: '2026-11-22T09:00' });
    await assert.rejects(() => corregir('ca', tina, 'agregar', { partida: tarde, cantidad: 10 }), /después de abrir el lote/);
});

test('un despacho se corrige aunque el lote se haya retenido después, pero no para sacar más', { skip: SALTAR }, async () => {
    await conTina(servidor, 'B-Q1-0241');
    const ca = await sesion('ca'), jq = await sesion('jq');
    await liberar('B-Q1-0241');
    await prod.despachar(pool, jq, { lote: 'B-Q1-0241', cliente: 'Cadena A', remision: 'R-7', piezas: 100, hora: '2026-11-25T14:00' });
    await calidad.decidir(pool, ca, { unidad: 'B-Q1-0241', estado: 'RETENIDO', motivo: 'reclamo de un cliente', visto: await ultima('B-Q1-0241') });
    const nuevo = { cliente: 'Cadena B', remision: 'R-7', piezas: 90 };
    await assert.rejects(() => corregir('op', 'B-Q1-0241', /^despacho:/, nuevo), /solo los corrigen/);
    await assert.rejects(() => corregir('jq', 'B-Q1-0241', /^despacho:/, { ...nuevo, piezas: 101 }), /no lo ha liberado/);
    assert.equal((await uno('SELECT count(*)::int AS n FROM mes.anulacion_despacho', [])).n, 0, 'si falla no queda nada a medias');
    await corregir('jq', 'B-Q1-0241', /^despacho:/, nuevo);
    const v = (await pool.query('SELECT cliente, cantidad::int AS n FROM mes.despacho_vigente WHERE unidad::text = $1', ['B-Q1-0241'])).rows;
    assert.deepEqual(v, [{ cliente: 'Cadena B', n: 90 }]);
    assert.match((await corr.historial(pool, ['B-Q1-0241']))[0].que, /Cadena A, 100 piezas: quedó R-7 a Cadena B, 90 piezas/);
    await corregir('ca', 'B-Q1-0241', /^anular:/, null);
    assert.deepEqual((await rastreo.rastrear(pool, 'B-Q1-0241')).despachos, []);
    assert.equal((await corr.historial(pool, ['B-Q1-0241'])).length, 2);
});

test('la base lo hace cumplir aunque alguien se salte la pantalla', { skip: SALTAR }, async () => {
    const op = await sesion('op'), jq = await sesion('jq');
    const leche = await recibir({}), tina = (await nuevaTina(leche, 500)).id;
    const falla = (sql, args, patron) => assert.rejects(() => pool.query(sql, args), patron);
    const g = (await uno('SELECT num FROM mes.genealogia WHERE hacia::text = $1 ORDER BY num LIMIT 1', [tina])).num;
    await falla(`INSERT INTO mes.anulacion_genealogia (genealogia, motivo, persona) VALUES ($1, 'porque sí', $2)`, [g, jq.persona], /solo lo corrige Calidad/);
    const l = (await uno(`SELECT num FROM mes.lectura WHERE unidad::text = $1 AND variable = 'antibioticos_positivo'`, [leche])).num;
    const corrige = `INSERT INTO mes.lectura (variable, valor, unidad_medida, unidad, persona, origen, en, corrige, motivo) VALUES ($1, 0, 'x', $2, $3, 'PERSONA', now(), $4, 'porque sí')`;
    await falla(corrige, ['antibioticos_positivo', leche, jq.persona, l], /solo lo corrige Calidad/);
    await falla(corrige, ['densidad', leche, jq.persona, l], /mismo dato/);
    await falla('SELECT mes.corregir_unidad($1, $2, $3, $4, $5)', [leche, 'cantidad', '9000', 'porque sí', op.persona], /Calidad o la jefatura/);
    await falla('SELECT mes.corregir_unidad($1, $2, $3, $4, $5)', [leche, 'cantidad', '9000', 'x', jq.persona], /correccion_motivo_check|violates|viola/);
    await falla('UPDATE mes.unidad SET cantidad = 9000 WHERE id::text = $1', [leche], /solo se puede completar/);
    await falla('UPDATE mes.partida_origen SET referencia = $2 WHERE unidad::text = $1', [leche, 'otra'], /permission denied|permiso denegado/);
    await falla('UPDATE mes.correccion SET motivo = $1', ['otro motivo'], /permission denied|permiso denegado/);
    await falla('DELETE FROM mes.anulacion_genealogia', [], /permission denied|permiso denegado/);
    // un reemplazo de despacho que no anule nada en la misma operación no se salta la liberación
    await falla(`INSERT INTO mes.despacho (unidad, cliente, remision, cantidad, persona, origen, reemplaza)
                 SELECT unidad, 'X', 'X-1', 1, $1, 'PERSONA', num FROM mes.despacho ORDER BY num LIMIT 1`, [jq.persona], /no es válido/);
    // y una anulación vieja no sirve para meter después un reemplazo
    const viejo = await uno('SELECT d.num, d.unidad::text AS u FROM mes.despacho d JOIN mes.anulacion_despacho a ON a.despacho = d.num WHERE NOT EXISTS (SELECT 1 FROM mes.despacho n WHERE n.reemplaza = d.num) LIMIT 1', []);
    await falla(`INSERT INTO mes.despacho (unidad, cliente, remision, cantidad, persona, origen, reemplaza) VALUES ($1, 'X', 'X-2', 1, $2, 'PERSONA', $3)`,
        [viejo.u, jq.persona, viejo.num], /no es válido/);
    await prod.anotarPaso(pool, op, { lote: tina, paso: 'Verificar la tina', accion: 'iniciar', hora: '2026-11-22T08:10' });
    const f = (await uno('SELECT num, inicio FROM mes.fase_vigente WHERE unidad::text = $1 LIMIT 1', [tina]));
    await falla(`INSERT INTO mes.lote_fase (unidad, fase, inicio, persona, origen, corrige, motivo_correccion) VALUES ($1, 'Verificar la tina', now() - interval '1 day', $2, 'PERSONA', $3, 'porque sí')`,
        [tina, op.persona, f.num], /solo las corrigen/);
});

test('desde la pantalla: la lista llega sin sorpresas y lo del navegador sobre quién es no cuenta', { skip: SALTAR }, async () => {
    const crypto = require('crypto');
    const { crearPantalla } = require('../src/pantalla');
    const { crear } = require('../src/acceso');
    const clave = 'p' + crypto.randomBytes(12).toString('hex');
    const usuarios = path.join(servidor.tmp, 'usuarios.local.json');
    fs.writeFileSync(usuarios, JSON.stringify({ usuarios: ['op', 'ca'].map((x) => ({ usuario: x + '.prueba', ...crear(clave) })) }));
    const errores = [];
    const pantalla = crearPantalla({ config: servidor.config, usuarios, registrar: (x) => errores.push(x) });
    const pedir = (c, accion, mas = {}) => pantalla.atender(c, { accion, ...mas });
    try {
        const leche = await recibir({});
        await pedir('op', 'entrar', { usuario: 'op.prueba', clave });
        await pedir('ca', 'entrar', { usuario: 'ca.prueba', clave });
        assert.deepEqual((await pedir('op', 'rastrear', { buscado: leche })).rastreo.corregibles, []);
        const v = await pedir('ca', 'rastrear', { buscado: leche });
        const item = v.rastreo.corregibles.find((x) => x.id === 'cantidad');
        const datos = { unidad: leche, item: item.id, antes: item.actual, valor: '4400', motivo: MOTIVO, persona: 1, roles: ['CA'] };
        const intento = await pedir('op', 'corregir', { datos, vista: 'rastreo', buscado: leche });
        assert.ok(!intento.hecho);
        assert.match(intento.aviso.texto, /solo los corrigen/);
        const bien = await pedir('ca', 'corregir', { datos, vista: 'rastreo', buscado: leche });
        assert.deepEqual([bien.aviso.texto, bien.hecho, bien.rastreo.correcciones.length], ['Corregido', true, 1]);
        assert.match((await pedir('ca', 'corregir', { datos })).aviso.texto, /cambió mientras/);
        for (const raro of [null, 7, {}, { unidad: {}, item: [] }, { unidad: "'; DROP TABLE mes.unidad; --", item: 'cantidad' }]) await pedir('ca', 'corregir', { datos: raro });
        assert.deepEqual(errores, []);
    } finally { await pantalla.cerrar(); }
});
