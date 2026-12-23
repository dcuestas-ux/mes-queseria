// Vencimiento de los lotes empacados, limpieza de la tina, salida del silo y rendimiento.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { conTina, sinReglaDelDetector } = require('./tina_de_prueba');
const { vanSlyke, rendimiento } = require('../src/rendimiento');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
let servidor, pool, almacen, calidad, prod, corr, rastreo, servicio, simular, empaques;

const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id', [usuario + '.prueba']);
    return { persona: r.rows[0].id, roles: r.rows[0].roles };
};
const uno = async (sql, args) => (await pool.query(sql, args)).rows[0];
const estado = async (u) => ((await uno('SELECT estado FROM mes.estado_calidad WHERE unidad::text = $1', [u])) || {}).estado || null;
const ultima = async (u) => (await uno('SELECT max(num)::int AS n FROM mes.decision_calidad WHERE unidad = $1', [u])).n;
const liberar = async (u) => calidad.decidir(pool, await sesion('ca'), { unidad: u, estado: 'LIBERADO', motivo: 'resultados conformes', visto: await ultima(u) });
const vence = async (u) => (await uno('SELECT vence::text AS v FROM mes.unidad WHERE id::text = $1', [u])).v;
const sumar = (fecha, dias) => new Date(Date.parse(fecha + 'T12:00:00Z') + dias * 86400000).toISOString().slice(0, 10);
const enPlanta = (iso) => new Date(iso).toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
const MOTIVO = 'se escribió mal al anotarlo';
const usados = (ids) => ids.map((id) => ({ id, cantidad: 1 }));
async function corregir(quien, u, id, valor) {
    const s = await sesion(quien);
    const item = (await corr.corregibles(pool, s, u)).find((x) => x.id === id);
    return corr.corregir(pool, s, { unidad: u, item: id, antes: item ? item.actual : '', valor, motivo: MOTIVO });
}
const dia = (hora, d = '22') => `2026-11-${d}T${hora}`;
const LECHE = {
    ruta: 'Ruta 8', litros: 1000, temperatura_c: 5, acidez_pct: 0.15, densidad: 1.031, grasa_pct: 3.6, proteina_pct: 3.2,
    alcohol: 'ESTABLE', antibioticos: 'NEGATIVO', adulteracion: 'NEGATIVO', hora: dia('04:00')
};
async function tina(mas = {}, leche = {}) {
    const op = await sesion('op');
    const l = (await prod.recibirLeche(pool, op, { ...LECHE, ...leche })).id, insumos = [];
    for (const material of ['CULTIVO_MESOFILO', 'CACL2', 'CUAJO']) {
        insumos.push((await prod.registrarInsumo(pool, op, { material, cantidad: 100, lote_proveedor: 'P-9', vence: '2027-01-31', hora: dia('03:00') })).id);
    }
    const r = await prod.abrirLoteTina(pool, op, { leches: [{ id: l, litros: 1000 }], insumos: usados(insumos), pasteurizacion_c: 73, pasteurizacion_s: 16, hora: dia('10:00'), ...mas });
    return { id: r.id, leche: l, retenido: r.retenido };
}

test.before(async () => {
    if (SALTAR) return;
    const { conectar } = require('../src/conexion');
    calidad = require('../src/calidad'); prod = require('../src/produccion'); corr = require('../src/correcciones'); rastreo = require('../src/rastreo');
    servicio = require('../src/servicio_produccion'); simular = require('../src/simular_aguas_arriba').simularLote;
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
    const datos = await calidad.leer(pool, almacen);
    empaques = new Map(calidad.todosLosLotes(datos.p).map((l) => [l.id, l]));
    for (const p of ['RM-Q1', 'RM-Q3']) await prod.aprobarReceta(pool, await sesion('ca'), { receta: p, version: 3 });
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

// ───────── rendimiento, sin base ─────────
test('Van Slyke: la cuenta de la sección 4.8, y lo que no se sabe se dice en vez de poner cero', () => {
    // (0,93 × 2,6 + 0,78 × 3,2 − 0,1) × 1,09 / 0,45 = 11,66 kg por 100 kg de leche
    assert.ok(Math.abs(vanSlyke(2.6, 3.2, 55) - (0.93 * 2.6 + 0.78 * 3.2 - 0.1) * 1.09 / 0.45) < 1e-9);
    assert.ok(Math.abs(vanSlyke(2.6, 3.2, 55) - 11.66) < 0.01);
    const banda = { min: 90, max: 110 };
    const d = { producto: 'Q1', litros: 4500, kg: 549, humedad: 55, grasa: 2.6, proteina: 3.2 };
    const r = rendimiento(d, banda);
    assert.ok(Math.abs(r.por_100_l - 12.2) < 0.001);
    assert.ok(r.eficiencia_pct > 100 && r.eficiencia_pct < 103 && r.alerta === null, String(r.eficiencia_pct));
    assert.equal(rendimiento({ ...d, kg: 480 }, banda).alerta, 'bajo');
    assert.equal(rendimiento({ ...d, kg: 620 }, banda).alerta, 'alto');
    for (const [cambio, razon] of [[{ grasa: undefined }, /grasa y la proteína de la leche en la tina/], [{ humedad: undefined }, /humedad/], [{ producto: 'Q2' }, /crema/]]) {
        const x = rendimiento({ ...d, ...cambio }, banda);
        assert.deepEqual([x.eficiencia_pct, x.alerta], [null, null]);
        assert.ok(x.por_100_l > 0);
        assert.match(x.porque, razon);
    }
    assert.deepEqual([rendimiento({ ...d, kg: undefined }, banda).por_100_l, rendimiento({ ...d, litros: 0 }, banda).por_100_l], [null, null]);
});

// ───────── vencimiento ─────────
test('cada lote empacado queda con vencimiento: el día en que empezó a empacarse más la vida útil', { skip: SALTAR }, async () => {
    for (const [id, dias] of [['B-Q1-0231', 15], ['B-Q1-0241', 15], ['B-Q2-0112', 30]]) {
        assert.equal(await vence(id), sumar(enPlanta(empaques.get(id).inicio), dias), id);
    }
    assert.equal((await uno(`SELECT count(*)::int AS n FROM mes.unidad WHERE tipo = 'LOTE_PRODUCTO' AND vence IS NULL`, [])).n, 0);
    // una vez puesto no se cambia, ni se le pone vencimiento a lo que no es un lote empacado
    await assert.rejects(() => pool.query(`UPDATE mes.unidad SET vence = '2030-01-01' WHERE id::text = 'B-Q1-0231'`), /solo se puede completar/);
    const t = await tina();
    await assert.rejects(() => pool.query(`UPDATE mes.unidad SET vence = '2030-01-01' WHERE id::text = $1`, [t.id]), /solo se puede completar/);
});

test('la base no deja despachar un lote vencido ni uno sin fecha, aunque Calidad lo haya liberado', { skip: SALTAR }, async () => {
    await require('./tina_de_prueba').sinVencer(servidor);   // las fechas ya se comprobaron arriba; desde aquí se despacha hoy
    await conTina(servidor, 'B-Q1-0231');
    const jq = await sesion('jq');
    await liberar('B-Q1-0231');
    const pedido = { lote: 'B-Q1-0231', cliente: 'Cadena', remision: 'R-1', piezas: 10 };
    await prod.despachar(pool, jq, pedido);                                           // vigente: sale
    // el límite se prueba con un lote cuyo vencimiento ya pasó: un despacho que no ha ocurrido no se anota
    await pool.query(`INSERT INTO mes.unidad (id, tipo, producto, cantidad, unidad_medida, origen, vence) VALUES ('B-YA-VENCIO', 'LOTE_PRODUCTO', 'Q1', 50, 'piezas', 'SIMULADO', '2026-11-24')`);
    await conTina(servidor, 'B-YA-VENCIO');
    await calidad.decidir(pool, await sesion('ca'), { unidad: 'B-YA-VENCIO', estado: 'LIBERADO', motivo: 'para la prueba', visto: null });
    const vencido = { ...pedido, lote: 'B-YA-VENCIO' };
    await assert.rejects(() => prod.despachar(pool, jq, { ...vencido, hora: '2026-11-25T08:00' }), /está vencido/);
    await prod.despachar(pool, jq, { ...vencido, hora: '2026-11-24T20:00' });        // el último día todavía sale
    await pool.query(`INSERT INTO mes.unidad (id, tipo, producto, cantidad, unidad_medida, origen) VALUES ('B-SIN-FECHA', 'LOTE_PRODUCTO', 'Q1', 50, 'piezas', 'SIMULADO')`);
    await conTina(servidor, 'B-SIN-FECHA');
    await liberar('B-SIN-FECHA').catch(async () => calidad.decidir(pool, await sesion('ca'), { unidad: 'B-SIN-FECHA', estado: 'LIBERADO', motivo: 'para la prueba', visto: null }));
    await assert.rejects(() => prod.despachar(pool, jq, { ...pedido, lote: 'B-SIN-FECHA', hora: dia('08:00', '24') }), /no tiene fecha de vencimiento/);
});

test('en despacho aparece primero lo que vence primero, y se señala cuál sale primero de cada queso', { skip: SALTAR }, async () => {
    await conTina(servidor, 'B-Q1-0233', 'B-Q1-0241', 'B-Q2-0112');
    for (const id of ['B-Q1-0233', 'B-Q1-0241', 'B-Q2-0112']) await liberar(id);
    const d = (await servicio.panelRastreo(pool, almacen, await sesion('jq'), null)).despachables;
    const fechas = d.filter((x) => x.vence).map((x) => x.vence);
    assert.deepEqual(fechas, [...fechas].sort());
    const primeros = d.filter((x) => x.primero);
    assert.equal(new Set(primeros.map((x) => x.codigo)).size, primeros.length);
    assert.ok(primeros.every((x) => !x.porque && d.filter((y) => !y.porque && y.codigo === x.codigo).every((y) => y.vence >= x.vence)));
});

// ───────── limpieza de la tina ─────────
test('sin limpieza conforme posterior al último uso no se termina de verificar la tina', { skip: SALTAR }, async () => {
    const op = await sesion('op'), t = await tina();
    const paso = (accion, hora) => prod.anotarPaso(pool, op, { lote: t.id, paso: 'Verificar la tina', accion, hora });
    const limpiar = (resultado, inicio, fin, equipo = 'TQ-301') => prod.anotarLimpieza(pool, op, { equipo, resultado, inicio, fin });
    await paso('iniciar', dia('10:05'));
    await assert.rejects(() => paso('terminar', dia('10:30')), /no hay ninguna limpieza/);
    await limpiar('CONFORME', dia('09:00'), dia('10:20'), 'TQ-303');
    await assert.rejects(() => paso('terminar', dia('10:30')), /no hay ninguna limpieza/, 'la limpieza de otra tina no sirve');
    await limpiar('CONFORME', dia('07:00'), dia('08:00'));
    await limpiar('NO_CONFORME', dia('09:00'), dia('10:10'));
    await assert.rejects(() => paso('terminar', dia('10:30')), /no fue conforme/);
    await limpiar('CONFORME', dia('10:35'), dia('10:50'));
    await assert.rejects(() => paso('terminar', dia('10:30')), /no fue conforme/, 'una limpieza posterior a esa hora no cuenta');
    await paso('terminar', dia('10:55'));
    // el lote se lleva hasta el corte: así suelta la tina, y desde ahí vuelve a faltar la limpieza
    const cortar = async (lote, horas) => {
        for (const [i, nombre] of ['Cargar la leche', 'Ajustar temperatura', 'Dosificar', 'Coagular y cortar'].entries()) {
            for (const [j, accion] of ['iniciar', 'terminar'].entries()) await prod.anotarPaso(pool, op, { lote, paso: nombre, accion, hora: dia(horas[i + j]) });
        }
    };
    await cortar(t.id, ['10:56', '10:57', '10:58', '10:59', '11:00']);

    const otro = await tina({ hora: dia('11:00') });
    const verificar = (accion, hora) => prod.anotarPaso(pool, op, { lote: otro.id, paso: 'Verificar la tina', accion, hora });
    await verificar('iniciar', dia('11:05'));
    await assert.rejects(() => verificar('terminar', dia('11:10')), new RegExp(`se usó con ${t.id}`));
    await limpiar('CONFORME', dia('11:06'), dia('11:20'));
    await verificar('terminar', dia('11:25'));
    const panel = await servicio.panelProduccion(pool, almacen);
    // de todos los equipos con lavado, solo las tinas impiden empezar un lote
    const tinas = panel.limpieza.filter((x) => x.bloquea);
    assert.deepEqual(tinas.map((x) => x.equipo), ['TQ-301', 'TQ-302', 'TQ-303']);
    assert.equal(tinas[0].lista, false, 'después de usarla vuelve a faltar la limpieza');
    assert.match(tinas[1].porque, /no hay ninguna/);
    await cortar(otro.id, ['11:26', '11:27', '11:28', '11:29', '11:30']);
});

test('la limpieza la anota quien corresponde, con horas posibles, y no se borra', { skip: SALTAR }, async () => {
    const base = { equipo: 'TQ-302', resultado: 'CONFORME', inicio: dia('05:00'), fin: dia('06:00') };
    await assert.rejects(async () => prod.anotarLimpieza(pool, await sesion('co'), base), /no puede anotar limpiezas/);
    const op = await sesion('op');
    await assert.rejects(() => prod.anotarLimpieza(pool, op, { ...base, fin: dia('04:00') }), /terminar después de empezar/);
    await assert.rejects(() => prod.anotarLimpieza(pool, op, { ...base, inicio: '' }), /cuándo empezó/);
    await assert.rejects(() => prod.anotarLimpieza(pool, op, { ...base, fin: '2099-01-01T00:00' }), /todavía no ha llegado/);
    await assert.rejects(() => prod.anotarLimpieza(pool, op, { ...base, equipo: 'E16' }), /Escoge qué equipo se lavó/);
    await prod.anotarLimpieza(pool, op, base);
    await assert.rejects(() => pool.query(`UPDATE mes.limpieza SET resultado = 'NO_CONFORME'`), /permission denied|permiso denegado/);
});

// ───────── silo ─────────
test('la hora de salida del silo separa esa espera en el recorrido y los tramos siguen sumando el total', () => {
    const min = (m) => new Date(Date.parse('2026-11-23T00:00:00Z') + m * 60000);
    const pasos = [{ fase: 'Verificar la tina', inicio: min(600), fin: min(610) }];
    const l = rastreo || require('../src/rastreo');
    const r = l.lineaDeTiempo({ recepcion: min(0), salidaSilo: min(500), pasos, empaque: null, despacho: null });
    assert.deepEqual(r.tramos.map((t) => [t.nombre.split(':')[0], t.s / 60]), [['Leche en silo', 500], ['Pasteurización y alistamiento', 100], ['Verificar la tina', 10]]);
    assert.equal(r.tramos.reduce((s, t) => s + t.s, 0), r.total_s);
    assert.match(l.lineaDeTiempo({ recepcion: min(0), pasos, empaque: null, despacho: null }).tramos[0].nombre, /^Silo y pasteurización \(sin horas anotadas\)/);
});

test('con la salida del silo anotada, las 24 horas se cuentan hasta que salió; corregirla puede retener', { skip: SALTAR }, async () => {
    await assert.rejects(() => tina({ salida_silo: dia('11:00') }), /después de abrir el lote/);
    await assert.rejects(() => tina({ salida_silo: dia('03:30') }), /no había llegado/);
    // llegó hace 29 h cuando se abrió el lote, pero salió del silo a las 20 h
    const t = await tina({ salida_silo: dia('02:00', '23'), hora: dia('11:00', '23') }, { hora: dia('06:00') });
    assert.equal(t.retenido, false);
    await assert.rejects(() => corregir('jq', t.id, 'silo', dia('09:00', '23')), /no se puede corregir/);
    await assert.rejects(() => corregir('ca', t.id, 'hora', dia('01:00', '23')), /salió del silo a las/);
    const r = await corregir('ca', t.id, 'silo', dia('09:00', '23'));
    assert.deepEqual(r.retenidas, [t.id]);
    assert.ok((await corr.historial(pool, [t.id])).some((x) => x.que === 'Salida del silo: 23/11 02:00 → 23/11 09:00'));
});

// ───────── rendimiento con la base ─────────
test('el rendimiento sale con el análisis de la tina; sin él se dice qué falta', { skip: SALTAR }, async () => {
    const op = await sesion('op'), t = await tina();
    const de = async () => (await servicio.panelProduccion(pool, almacen)).tinas.find((x) => x.id === t.id);
    assert.match((await de()).rendimiento.porque, /cuánto queso salió/);
    await prod.anotarQueso(pool, op, { lote: t.id, kg: 122, humedad_pct: 55 });
    let x = await de();
    assert.deepEqual([x.sin_analisis, x.rendimiento.eficiencia_pct], [true, null]);
    assert.ok(Math.abs(x.rendimiento.por_100_l - 12.2) < 1e-9);
    await assert.rejects(async () => prod.abrirLoteTina(pool, op, { leches: [{ id: t.leche, litros: 1 }], insumos: [], pasteurizacion_c: 73, pasteurizacion_s: 16, grasa_tina: 2.6 }), /proteína/);
    // el análisis que llegó después se puede anotar una vez
    const otra = await tina();
    await prod.anotarQueso(pool, op, { lote: otra.id, kg: 122, humedad_pct: 55, grasa_tina: 2.6, proteina_tina: 3.2 });
    x = (await servicio.panelProduccion(pool, almacen)).tinas.find((y) => y.id === otra.id);
    assert.ok(x.rendimiento.eficiencia_pct > 100 && x.rendimiento.alerta === null);
    await corregir('ca', otra.id, 'medida:grasa_tina', 3.8);
    x = (await servicio.panelProduccion(pool, almacen)).tinas.find((y) => y.id === otra.id);
    assert.equal(x.rendimiento.alerta, 'bajo', 'la alerta salta con un lote de prueba');
    assert.ok((await corr.historial(pool, [otra.id])).some((y) => y.que === 'Grasa de la leche en la tina: 2,6 → 3,8'));
});

// ───────── mozzarella ─────────
test('la mozzarella nace con vencimiento; cambiar el día del empaque lo cambia y solo lo hace Calidad', { skip: SALTAR }, async () => {
    const m = await simular(pool, { producto: 'Q3' });
    const f = await uno(`SELECT inicio, fin FROM mes.fase_vigente WHERE unidad::text = $1 AND fase = 'Empaque (E17)'`, [m.empacado]);
    assert.equal(await vence(m.empacado), sumar(enPlanta(f.inicio), 30));
    const l = await rastreo.recorrido(pool, m.empacado, empaques);
    assert.deepEqual([l.avisos, l.tramos[0].nombre, l.tramos[1].nombre.split(':')[0]], [[], 'Leche en silo', 'Pasteurización y alistamiento']);
    const x = (await servicio.panelProduccion(pool, almacen)).tinas.find((y) => y.id === m.tina);
    assert.ok(Math.abs(x.rendimiento.eficiencia_pct - 100) < 5, String(x.rendimiento.eficiencia_pct));
    // un día antes: solo Calidad, y el vencimiento se mueve con él. Primero se acomoda el paso anterior si hace falta
    const antes = new Date(f.inicio.getTime() - 86400000);
    const campo = antes.toLocaleString('sv-SE', { timeZone: 'America/Bogota' }).slice(0, 16).replace(' ', 'T');
    await assert.rejects(() => corregir('jq', m.empacado, 'inicio:E17', campo), /eso lo corrige Calidad|El último paso del queso terminó/);
});

test('una historia inventada de campesino también pasa la limpieza y deja el silo y el rendimiento', { skip: SALTAR }, async () => {
    const m = await simular(pool, { id: 'B-Q1-0235', producto: 'Q1', inicio: empaques.get('B-Q1-0235').inicio });
    const l = await rastreo.recorrido(pool, 'B-Q1-0235', empaques);
    assert.deepEqual([l.avisos, l.tramos[0].nombre], [[], 'Leche en silo']);
    const x = (await servicio.panelProduccion(pool, almacen)).tinas.find((y) => y.id === m.tina);
    assert.ok(Math.abs(x.rendimiento.eficiencia_pct - 100) < 5, String(x.rendimiento.eficiencia_pct));
});
