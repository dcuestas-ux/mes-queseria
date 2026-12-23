// Doble crema y mozzarella: cada receta con sus ingredientes, lo que exige el hilado y el empaque de la mozzarella en E17.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
let servidor, pool, almacen, calidad, prod, corr, rastreo, servicio, simular, empaques;

const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id', [usuario + '.prueba']);
    return { persona: r.rows[0].id, roles: r.rows[0].roles };
};
const uno = async (sql, args) => (await pool.query(sql, args)).rows[0];
const estado = async (u) => ((await uno('SELECT estado FROM mes.estado_calidad WHERE unidad::text = $1', [u])) || {}).estado || null;
const ultima = async (u) => (await uno('SELECT max(num)::int AS n FROM mes.decision_calidad WHERE unidad = $1', [u])).n;
const decidir = async (u, a) => calidad.decidir(pool, await sesion('ca'), { unidad: u, estado: a, motivo: 'decisión de prueba', visto: await ultima(u) });
const MOTIVO = 'se escribió mal al anotarlo';
const usados = (ids) => ids.map((id) => ({ id, cantidad: 1 }));
async function corregir(quien, u, patron, valor) {
    const s = await sesion(quien);
    const item = (await corr.corregibles(pool, s, u)).find((x) => (typeof patron === 'string' ? x.id === patron : patron.test(x.id + ' ' + x.nombre)));
    return corr.corregir(pool, s, { unidad: u, item: item ? item.id : String(patron), antes: item ? item.actual : '', valor, motivo: MOTIVO });
}

// los lotes que repiten tina van en días distintos: dos no pueden tenerla a la vez
let fecha = '2026-11-22';
const dia = (hora) => fecha + 'T' + hora;
const LECHE = {
    ruta: 'Ruta 5', litros: 1500, temperatura_c: 5, acidez_pct: 0.15, densidad: 1.031, grasa_pct: 3.6, proteina_pct: 3.2,
    alcohol: 'ESTABLE', antibioticos: 'NEGATIVO', adulteracion: 'NEGATIVO', hora: dia('04:00')
};
const insumo = async (material, mas = {}) => (await prod.registrarInsumo(pool, await sesion('op'),
    { material, cantidad: 100, lote_proveedor: 'P-' + material, vence: '2027-01-31', hora: dia('04:00'), ...mas })).id;
const DE = { Q2: ['CULTIVO_MESOFILO', 'CUAJO'], Q3: ['CULTIVO_TERMOFILO', 'CACL2', 'CUAJO'] };
async function abrir(producto, mas = {}) {
    const op = await sesion('op');
    const leche = (await prod.recibirLeche(pool, op, { ...LECHE, hora: dia('04:00') })).id, insumos = [];
    for (const m of DE[producto]) insumos.push(await insumo(m));
    return (await prod.abrirLoteTina(pool, op, { producto, leches: [{ id: leche, litros: 1500 }], insumos: usados(insumos), pasteurizacion_c: 73, pasteurizacion_s: 16, hora: dia('06:00'), ...mas })).id;
}
const pasosDe = async (producto) => (await pool.query('SELECT nombre, exige FROM mes.receta_fase WHERE receta = $1 AND version = 3 ORDER BY orden', ['RM-' + producto])).rows;
const verificados = {};
// adelanta un lote paso a paso, una hora cada uno, hasta ANTES del paso pedido
const reloj = (i, min = 0) => dia(String(7 + i).padStart(2, '0') + ':' + String(min).padStart(2, '0'));
async function hasta(lote, producto, nombre) {
    const op = await sesion('op'), pasos = await pasosDe(producto);
    const hechos = (await pool.query('SELECT fase FROM mes.fase_vigente WHERE unidad::text = $1 AND fin IS NOT NULL', [lote])).rows.map((x) => x.fase);
    for (let i = 0; i < pasos.length; i++) {
        if (pasos[i].nombre === nombre) return i;
        if (hechos.includes(pasos[i].nombre)) continue;
        await prod.anotarPaso(pool, op, { lote, paso: pasos[i].nombre, accion: 'iniciar', hora: reloj(i) });
        if (i === 0) {
            // cada lote se limpia y se verifica después del anterior de su tina
            const n = verificados[producto] = (verificados[producto] || 0) + 1;
            await prod.anotarLimpieza(pool, op, { equipo: 'TQ-30' + producto[1], resultado: 'CONFORME', inicio: reloj(0, n - 1), fin: reloj(0, n) });
            await prod.anotarPaso(pool, op, { lote, paso: pasos[i].nombre, accion: 'terminar', hora: reloj(0, n) });
            continue;
        }
        if (pasos[i].exige === 'PH_ELASTICIDAD') await prod.anotarMuestra(pool, op, { lote, ph: 5.2, elasticidad: 'SATISFACTORIA', hora: reloj(i, 40) });
        if (pasos[i].exige === 'CREMA') await prod.agregarIngrediente(pool, op, { lote, partida: await insumo('CREMA'), cantidad: 30, hora: reloj(i, 10) });
        await prod.anotarPaso(pool, op, { lote, paso: pasos[i].nombre, accion: 'terminar', hora: reloj(i, 50) });
    }
    return pasos.length;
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
    pool = await conectar('pruebas', servidor.config);
    almacen = require('../src/almacen_pg').crearAlmacenPg(pool);
    for (const d of ['tres_turnos', 'dia_tipico']) {
        for (const f of fs.readdirSync(path.join(BASE, d))) await importar(almacen, fs.readFileSync(path.join(BASE, d, f), 'utf8'), { simulado: true });
    }
    await calidad.sincronizarLotes(pool, almacen);
    const datos = await calidad.leer(pool, almacen);
    empaques = new Map(calidad.todosLosLotes(datos.p).map((l) => [l.id, l]));
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

test('la muestra de acidificación: dentro del rango y elástica, o no se hila sin retener (función pura)', () => {
    const { evaluarAcidez } = require('../src/produccion');
    const p = { ph_hilado_min: 5.1, ph_hilado_max: 5.3 };
    assert.deepEqual(evaluarAcidez({ ph: 5.1, elasticidad: 1 }, p), []);
    assert.deepEqual(evaluarAcidez({ ph: 5.3, elasticidad: 1 }, p), []);
    assert.equal(evaluarAcidez({ ph: 5.31, elasticidad: 1 }, p).length, 1);
    assert.equal(evaluarAcidez({ ph: 5.0, elasticidad: 0 }, p).length, 2);
    assert.equal(evaluarAcidez({ ph: 5.2 }, p).length, 1, 'sin prueba de elasticidad no pasa');
    assert.match(evaluarAcidez(null, p)[0], /no hay muestra/);
});

test('cada queso tiene su receta, sus pasos, sus ingredientes y su tina', { skip: SALTAR }, async () => {
    const panel = await servicio.panelProduccion(pool, almacen);
    assert.deepEqual(panel.recetas.map((r) => [r.producto, r.tina, r.estado, r.pasos.length]),
        [['Q1', 'TQ-301', 'borrador', 9], ['Q2', 'TQ-302', 'borrador', 8], ['Q3', 'TQ-303', 'borrador', 9]]);
    const de = (p, momento) => panel.recetas.find((r) => r.producto === p).ingredientes.filter((i) => i.momento === momento).map((i) => i.material).sort();
    assert.deepEqual(de('Q1', 'INICIO'), ['CACL2', 'CUAJO', 'CULTIVO_MESOFILO']);
    assert.deepEqual([de('Q2', 'INICIO'), de('Q2', 'HILADO')], [['CUAJO', 'CULTIVO_MESOFILO'], ['CREMA']]);
    assert.deepEqual(de('Q3', 'INICIO'), ['CACL2', 'CUAJO', 'CULTIVO_TERMOFILO']);
    assert.deepEqual(panel.recetas.flatMap((r) => r.pasos.filter((x) => x.exige).map((x) => r.producto + ':' + x.exige)),
        ['Q2:PH_ELASTICIDAD', 'Q2:CREMA', 'Q3:PH_ELASTICIDAD']);
    assert.deepEqual([panel.limites.ph_hilado_min, panel.limites.ph_hilado_max], [5.1, 5.3]);
});

test('sin aprobación no se abre; al abrir entra lo de esa receta y nada más', { skip: SALTAR }, async () => {
    const op = await sesion('op'), ca = await sesion('ca');
    await assert.rejects(() => abrir('Q2'), /receta de doble crema no está aprobada/);
    await prod.aprobarReceta(pool, ca, { receta: 'RM-Q2', version: 3 });
    await assert.rejects(() => abrir('Q3'), /receta de mozzarella no está aprobada/);
    await prod.aprobarReceta(pool, ca, { receta: 'RM-Q3', version: 3 });
    const leche = (await prod.recibirLeche(pool, op, LECHE)).id;
    const pedir = (producto, insumos) => prod.abrirLoteTina(pool, op, { producto, leches: [{ id: leche, litros: 100 }], insumos: usados(insumos), pasteurizacion_c: 73, pasteurizacion_s: 16, hora: dia('06:00') });
    const meso = await insumo('CULTIVO_MESOFILO'), cuajo = await insumo('CUAJO'), calcio = await insumo('CACL2'), crema = await insumo('CREMA');
    await assert.rejects(() => pedir('Q2', [meso, cuajo, calcio]), /no entra al abrir un lote de doble crema/);
    await assert.rejects(() => pedir('Q2', [meso, cuajo, crema]), /no entra al abrir/, 'la crema entra en la hiladora');
    await assert.rejects(() => pedir('Q3', [meso, cuajo, calcio]), /no entra al abrir un lote de mozzarella/);
    await assert.rejects(() => pedir('Q3', [cuajo, calcio]), /Falta escoger la partida de: cultivo termófilo/);
    await assert.rejects(() => pedir('Q9', [meso]), /Escoge el resultado de «queso»/);
    const lote = (await pedir('Q2', [meso, cuajo])).id;
    assert.match(lote, /^TINA-Q2-/);
    assert.equal((await uno('SELECT equipo::text AS e FROM mes.receta_control WHERE unidad::text = $1', [lote])).e, 'TQ-302');
});

test('no se termina de acidificar sin muestra; manda la última, y si no cumple el lote queda retenido', { skip: SALTAR }, async () => {
    const op = await sesion('op'), lote = await abrir('Q2');
    const muestra = (ph, e, hora) => prod.anotarMuestra(pool, op, { lote, ph, elasticidad: e, hora });
    await assert.rejects(() => muestra(5.2, 'SATISFACTORIA', dia('07:00')), /mientras el lote se está acidificando/);
    const i = await hasta(lote, 'Q2', 'Acidificar');
    await prod.anotarPaso(pool, op, { lote, paso: 'Acidificar', accion: 'iniciar', hora: reloj(i) });
    const terminar = (hora) => prod.anotarPaso(pool, op, { lote, paso: 'Acidificar', accion: 'terminar', hora });
    await assert.rejects(() => terminar(reloj(i, 50)), /anota el pH y la prueba de elasticidad/);
    await assert.rejects(() => muestra(5.2, 'SATISFACTORIA', dia('07:00')), /anterior al inicio/);
    await muestra(5.8, 'NO_SATISFACTORIA', reloj(i, 10));
    assert.equal(await estado(lote), null, 'una muestra intermedia fuera de rango es normal');
    await muestra(5.2, 'SATISFACTORIA', reloj(i, 40));
    await assert.rejects(() => muestra(5.1, 'SATISFACTORIA', reloj(i, 40)), /Ya hay una muestra/);
    assert.deepEqual((await terminar(reloj(i, 50))).retenido, []);
    assert.equal(await estado(lote), null);

    const mal = await abrir('Q3'), j = await hasta(mal, 'Q3', 'Acidificar');
    await prod.anotarPaso(pool, op, { lote: mal, paso: 'Acidificar', accion: 'iniciar', hora: reloj(j) });
    await prod.anotarMuestra(pool, op, { lote: mal, ph: 5.6, elasticidad: 'SATISFACTORIA', hora: reloj(j, 30) });
    const r = await prod.anotarPaso(pool, op, { lote: mal, paso: 'Acidificar', accion: 'terminar', hora: reloj(j, 50) });
    assert.match(r.retenido.join(), /pH 5,6/);
    assert.equal(await estado(mal), 'RETENIDO');
});

test('el hilado del doble crema no se termina sin la crema, y de la crema no se usa más de la que hay', { skip: SALTAR }, async () => {
    fecha = '2026-11-21';
    const op = await sesion('op'), lote = await abrir('Q2'), i = await hasta(lote, 'Q2', 'Hilar y agregar crema');
    const crema = await insumo('CREMA', { cantidad: 40 });
    const agregar = (partida, cantidad, hora = reloj(i, 10)) => prod.agregarIngrediente(pool, op, { lote, partida, cantidad, hora });
    await assert.rejects(() => agregar(crema, 30), /mientras el lote se está hilando/);
    await prod.anotarPaso(pool, op, { lote, paso: 'Hilar y agregar crema', accion: 'iniciar', hora: reloj(i) });
    await assert.rejects(() => prod.anotarPaso(pool, op, { lote, paso: 'Hilar y agregar crema', accion: 'terminar', hora: reloj(i, 50) }), /anota la crema/);
    await assert.rejects(async () => agregar(await insumo('CUAJO'), 1), /partida de crema/);
    await assert.rejects(() => agregar(crema, 41), /solo quedan 40 kg/);
    await assert.rejects(async () => agregar(await insumo('CREMA', { vence: '2026-01-01' }), 1), /vencida/);
    await agregar(crema, 30);
    await assert.rejects(() => agregar(crema, 5), /ya está anotada/);
    await prod.anotarPaso(pool, op, { lote, paso: 'Hilar y agregar crema', accion: 'terminar', hora: reloj(i, 50) });
    const r = await rastreo.rastrear(pool, lote);
    assert.ok(r.atras.some((x) => x.id === crema));
    assert.equal(r.unidad.litros, 1500, 'los kilos de crema no cuentan como litros de leche');
});

let mozzarella;
test('la mozzarella se empaca en E17: nace un lote pendiente de Calidad que se rastrea y se despacha', { skip: SALTAR }, async () => {
    fecha = '2026-11-21';
    const op = await sesion('op'), jq = await sesion('jq'), lote = await abrir('Q3');
    const empacar = (mas) => prod.empacarE17(pool, op, { lote, piezas: 60, inicio: dia('17:00'), fin: dia('18:00'), ...mas });
    await hasta(lote, 'Q3', 'Salmuera');
    await assert.rejects(() => empacar({}), /Falta terminar «Salmuera»/);
    await hasta(lote, 'Q3', null);
    await assert.rejects(() => empacar({ inicio: dia('10:00') }), /antes de que termine el último paso/);
    await assert.rejects(() => empacar({ fin: dia('16:00') }), /terminar después de empezar/);
    await assert.rejects(() => empacar({ piezas: 2.5 }), /enteras/);
    await assert.rejects(() => empacar({ inicio: '' }), /cuándo empezó/);
    await assert.rejects(() => empacar({ inicio: '2099-01-01T10:00', fin: '2099-01-01T11:00' }), /todavía no ha llegado/);
    await assert.rejects(async () => prod.empacarE17(pool, op, { lote: await abrir('Q2'), piezas: 5, inicio: dia('17:00'), fin: dia('18:00') }), /solo se empaca la mozzarella/);
    await assert.rejects(async () => prod.empacarE17(pool, await sesion('co'), { lote, piezas: 60, inicio: dia('17:00'), fin: dia('18:00') }), /no puede anotar/);
    mozzarella = (await empacar({})).id;
    assert.match(mozzarella, /^M-Q3-/);
    await assert.rejects(() => empacar({}), /ya está empacado/);

    assert.equal(await estado(mozzarella), 'PENDIENTE');
    const enCalidad = (await calidad.listarLotes(pool, almacen)).find((x) => x.id === mozzarella);
    assert.deepEqual([enCalidad.producto, enCalidad.buenas, enCalidad.estado, enCalidad.en_proceso], ['Queso mozzarella 2,5 kg', 60, 'PENDIENTE', false]);
    const d = await calidad.detalle(pool, almacen, mozzarella);
    assert.deepEqual([d.buenas, !!d.inicio, !!d.fin, d.receta], [60, true, true, 'RM-Q3']);
    await calidad.sincronizarLotes(pool, almacen);                                   // lo del SCADA no la toca
    assert.equal(await estado(mozzarella), 'PENDIENTE');

    const pedido = { lote: mozzarella, cliente: 'Cadena', remision: 'R-Q3', piezas: 10, hora: dia('20:00') };
    await assert.rejects(() => prod.despachar(pool, jq, pedido), /no lo ha liberado/);
    await decidir(mozzarella, 'LIBERADO');
    await assert.rejects(() => prod.despachar(pool, jq, { ...pedido, piezas: 61 }), /quedan 60 piezas/);
    await prod.despachar(pool, jq, pedido);
    const l = await rastreo.recorrido(pool, mozzarella, empaques);
    assert.ok(l.completo && l.tramos.some((t) => t.nombre === 'Empaque (E17)' && t.s === 3600));
    assert.ok(Math.abs(l.tramos.reduce((s, t) => s + t.s, 0) - l.total_s) < 1e-6);
    assert.deepEqual(l.avisos, []);
    const panel = await servicio.panelRastreo(pool, almacen, op, mozzarella);
    assert.ok(panel.resultado.unidad.cuando, 'la fecha sale del empaque anotado');
});

test('la tina de un queso no se une al lote empacado de otro', { skip: SALTAR }, async () => {
    fecha = '2026-11-22';
    const op = await sesion('op'), lote = await abrir('Q2');
    await assert.rejects(() => prod.enlazarEmpaque(pool, op, { lote, empacado: 'B-Q1-0233' }), /del mismo queso/);
    await prod.enlazarEmpaque(pool, op, { lote, empacado: 'B-Q2-0112', hora: dia('20:00') });
});

test('corregir lo del hilado: una muestra que no cumple retiene, una que ya cumple no destraba', { skip: SALTAR }, async () => {
    fecha = '2026-11-20';
    const lote = await abrir('Q2');
    await hasta(lote, 'Q2', null);
    await decidir(lote, 'LIBERADO');
    await assert.rejects(() => corregir('jq', lote, /muestra:.*pH de la muestra/, 5.9), /no se puede corregir/);
    await assert.rejects(() => corregir('jq', lote, 'fin:Acidificar', dia('12:20')), /muestras tomadas después/);
    await assert.rejects(() => corregir('jq', lote, 'inicio:Acidificar', dia('12:45')), /muestras tomadas antes/);
    assert.deepEqual((await corregir('ca', lote, /muestra:.*pH de la muestra/, 5.9)).retenidas, [lote]);
    assert.match((await corr.historial(pool, [lote]))[0].que, /^pH: 5,2 → 5,9$/);
    assert.deepEqual(await corregir('ca', lote, /muestra:.*pH de la muestra/, 5.2), { retenidas: [], sigue_retenida: true });
    assert.equal(await estado(lote), 'RETENIDO');
    await decidir(lote, 'LIBERADO');
    assert.deepEqual((await corregir('ca', lote, /muestra:.*Elasticidad/, 'NO_SATISFACTORIA')).retenidas, [lote]);
    assert.ok((await corr.historial(pool, [lote])).some((x) => x.que === 'Prueba de elasticidad: satisfactoria → no satisfactoria'));
});

test('quitar o cambiar la crema: los kilos se corrigen sin retener; sin crema el lote queda retenido', { skip: SALTAR }, async () => {
    fecha = '2026-11-19';
    const lote = await abrir('Q2');
    await hasta(lote, 'Q2', null);
    await decidir(lote, 'LIBERADO');
    assert.deepEqual((await corregir('ca', lote, /Kilos usados de CREMA/, 28)).retenidas, []);
    assert.equal(await estado(lote), 'LIBERADO');
    assert.ok((await corr.historial(pool, [lote])).some((x) => /^Cantidad \(kg\) de CREMA-.*antes 30$/.test(x.que)));
    const r = await corregir('ca', lote, /desunir:.*CREMA/, null);
    assert.deepEqual(r.retenidas, [lote]);
    const otra = await insumo('CREMA', { hora: dia('04:00') });
    await assert.rejects(() => corregir('ca', lote, 'agregar', { partida: otra }), /debe estar entre/);
    await corregir('ca', lote, 'agregar', { partida: otra, cantidad: 29 });
    assert.equal(await estado(lote), 'RETENIDO');
});

test('corregir el empaque de la mozzarella: sin bajar de lo despachado y con horas posibles', { skip: SALTAR }, async () => {
    fecha = '2026-11-21';
    const ids = async (quien) => (await corr.corregibles(pool, await sesion(quien), mozzarella)).map((x) => x.id.split(':')[0]);
    assert.ok((await ids('jq')).includes('piezas') && !(await ids('jq')).includes('desunir'));
    await assert.rejects(() => corregir('jq', mozzarella, 'piezas', 9), /Ya se despacharon más piezas/);
    await corregir('jq', mozzarella, 'piezas', 58);
    assert.equal((await calidad.listarLotes(pool, almacen)).find((x) => x.id === mozzarella).buenas, 58);
    await assert.rejects(() => corregir('jq', mozzarella, 'fin:E17', dia('21:00')), /Ya había un despacho/);
    await assert.rejects(() => corregir('jq', mozzarella, 'inicio:E17', dia('09:00')), /El último paso del queso terminó/);
    await corregir('jq', mozzarella, 'inicio:E17', dia('17:10'));
    const h = (await corr.historial(pool, [mozzarella])).map((x) => x.que);
    assert.ok(h.includes('Piezas empacadas: 60 → 58'), h.join(' | '));
    // la puerta de la base no sirve para cambiar las piezas que contó el SCADA
    await assert.rejects(async () => pool.query('SELECT mes.corregir_unidad($1, $2, $3, $4, $5)', ['B-Q1-0231', 'cantidad', '9999', 'porque sí', (await sesion('ca')).persona]),
        /Solo se corrigen así/);
});

test('las historias inventadas de doble crema y mozzarella pasan por las mismas reglas y no dejan avisos', { skip: SALTAR }, async () => {
    // otro lote de doble crema no hay: se prueba la mozzarella entera y la de doble crema sobre una base limpia de historia
    const m = await simular(pool, { producto: 'Q3' });
    const r = await rastreo.rastrear(pool, m.empacado);
    assert.ok(r.atras.some((x) => x.id === m.leche) && r.atras.some((x) => x.id === m.tina));
    assert.ok(r.atras.every((x) => !x.impedimento) && r.unidad.origen === 'SIMULADO');
    const l = await rastreo.recorrido(pool, m.empacado, empaques);
    assert.deepEqual(l.avisos, []);
    assert.equal(l.tramos.filter((t) => t.clase === 'paso').length, 9);
    assert.ok(l.tramos.some((t) => t.nombre === 'Salmuera' && t.estandar_min === 420));
    const op = await sesion('op');
    await assert.rejects(() => servicio.simular(pool, almacen, op, 'pruebas', 'B-Q2-0112'), /ya viene de/);
    const g = await uno('SELECT g.num FROM mes.genealogia_vigente g JOIN mes.receta_control k ON k.unidad = g.desde WHERE g.hacia::text = $1', ['B-Q2-0112']);
    await pool.query('INSERT INTO mes.anulacion_genealogia (genealogia, motivo, persona) VALUES ($1, $2, $3)', [g.num, 'para inventar otra', (await sesion('ca')).persona]);
    const d = await servicio.simular(pool, almacen, op, 'pruebas', 'B-Q2-0112');
    const ld = await rastreo.recorrido(pool, 'B-Q2-0112', empaques);
    assert.deepEqual([ld.tina, ld.avisos, ld.tramos.filter((t) => t.clase === 'paso').length], [d.tina, [], 8]);
    assert.equal((await uno('SELECT count(*)::int AS n FROM mes.consumo_no_permitido c WHERE c.hacia::text = ANY($1)', [[d.tina, m.tina]])).n, 0);
});
