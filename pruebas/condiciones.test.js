// Cuánto se usó de cada partida y las condiciones que cada paso exige (receta versión 4).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { consumos } = require('../src/rendimiento');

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
const MOTIVO = 'se escribió mal al anotarlo';
async function corregir(quien, u, patron, valor) {
    const s = await sesion(quien);
    const item = (await corr.corregibles(pool, s, u)).find((x) => (typeof patron === 'string' ? x.id === patron : patron.test(x.id + ' ' + x.nombre)));
    return corr.corregir(pool, s, { unidad: u, item: item ? item.id : String(patron), antes: item ? item.actual : '', valor, motivo: MOTIVO });
}
// los lotes que usan la misma tina van en días distintos: dos no pueden tenerla a la vez
let fecha = '2026-11-20';
const dia = (hora) => fecha + 'T' + hora;
const LECHE = {
    ruta: 'Ruta 4', litros: 1000, temperatura_c: 5, acidez_pct: 0.15, densidad: 1.031, grasa_pct: 3.6, proteina_pct: 3.2,
    alcohol: 'ESTABLE', antibioticos: 'NEGATIVO', adulteracion: 'NEGATIVO', hora: dia('01:00')
};
const insumo = async (material, cantidad) => (await prod.registrarInsumo(pool, await sesion('op'),
    { material, cantidad, lote_proveedor: 'P-' + material, vence: '2027-01-31', hora: dia('01:00') })).id;
// dosis de campesino para 1000 L: 5 L de cultivo, 150 g de cloruro y 250 mL de cuajo
const Q1 = [['CULTIVO_MESOFILO', 5], ['CACL2', 150], ['CUAJO', 250]];
async function abrir(producto = 'Q1', dosis = Q1, hora = dia('03:00')) {
    const op = await sesion('op');
    const leche = (await prod.recibirLeche(pool, op, LECHE)).id, insumos = [];
    for (const [material, cantidad] of dosis) insumos.push({ id: await insumo(material, cantidad * 2), cantidad });
    const r = await prod.abrirLoteTina(pool, op, { producto, leches: [{ id: leche, litros: 1000 }], insumos, pasteurizacion_c: 73, pasteurizacion_s: 16, hora });
    return { id: r.id, leche, insumos };
}
const reloj = (i, min = 0) => dia(String(4 + i).padStart(2, '0') + ':' + String(min).padStart(2, '0'));
const BUENAS = { cond_temp_leche: 34.5, cond_firmeza: 'SI', cond_corte: 1.8, cond_temp_oreo: 5, cond_temp_centro: 8 };
const verificados = {};
// adelanta un lote hasta ANTES del paso pedido, con medidas dentro de la receta
async function hasta(lote, producto, nombre) {
    const op = await sesion('op');
    const pasos = (await pool.query(`SELECT f.nombre, f.exige FROM mes.receta_control k JOIN mes.receta_fase f ON f.receta = k.receta AND f.version = k.version
        WHERE k.unidad::text = $1 ORDER BY f.orden`, [lote])).rows;
    const hechos = (await pool.query('SELECT fase FROM mes.fase_vigente WHERE unidad::text = $1 AND fin IS NOT NULL', [lote])).rows.map((x) => x.fase);
    for (let i = 0; i < pasos.length; i++) {
        const paso = pasos[i].nombre;
        if (paso === nombre) return i;
        if (hechos.includes(paso)) continue;
        await prod.anotarPaso(pool, op, { lote, paso, accion: 'iniciar', hora: reloj(i) });
        let fin = reloj(i, 50);
        if (i === 0) {
            const n = verificados[producto] = (verificados[producto] || 0) + 1;
            await prod.anotarLimpieza(pool, op, { equipo: 'TQ-30' + producto[1], resultado: 'CONFORME', inicio: reloj(0, n - 1), fin: reloj(0, n) });
            fin = reloj(0, n);
        }
        if (paso === 'Lavar y salar') await prod.agregarIngrediente(pool, op, { lote, partida: await insumo('SAL', 25), cantidad: 8, hora: reloj(i, 10) });
        await prod.anotarPaso(pool, op, { lote, paso, accion: 'terminar', hora: fin, valores: BUENAS });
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

// ───────── funciones puras ─────────
test('las medidas fuera de la receta se dicen; en el borde pasan; «menor de» no admite el límite', () => {
    const { evaluarCondiciones } = require('../src/produccion');
    const r = { nombre: 'Temperatura de la leche', tipo: 'RANGO', minimo: 34, maximo: 35, medida: '°C' };
    assert.deepEqual(evaluarCondiciones([{ ...r, valor: 34 }, { ...r, valor: 35 }, { ...r, tipo: 'REGISTRO', valor: 99 }]), []);
    assert.deepEqual(evaluarCondiciones([{ ...r, valor: 35.2 }]), ['temperatura de la leche 35,2 °C (de 34 a 35)']);
    const m = { nombre: 'Centro', tipo: 'MAXIMO', maximo: 10, medida: '°C' };
    assert.deepEqual(evaluarCondiciones([{ ...m, valor: 9.9 }]), []);
    assert.match(evaluarCondiciones([{ ...m, valor: 10 }])[0], /menor de 10/);
});

test('el consumo frente a la dosis: suma las partidas, no inventa lo que falta y la sal no tiene dosis fija', () => {
    const e = (material, cantidad, partida = material) => ({ partida, material, nombre: material, cantidad, medida: 'mL' });
    const ing = [{ material: 'CUAJO', por_100_l: 25 }];
    const [c] = consumos([e('CUAJO', 100, 'A'), e('CUAJO', 175, 'B')], ing, 1000, 10);
    assert.deepEqual([c.cantidad, c.teorico, Math.round(c.desvio_pct), c.fuera, c.partidas], [275, 250, 10, false, ['A', 'B']]);
    assert.equal(consumos([e('CUAJO', 276)], ing, 1000, 10)[0].fuera, true);
    assert.equal(consumos([e('CUAJO', 200)], ing, 1000, 10)[0].fuera, true);
    const [sin] = consumos([e('CUAJO', null, 'A'), e('CUAJO', 100, 'B')], ing, 1000, 10);
    assert.deepEqual([sin.cantidad, sin.desvio_pct, sin.fuera], [null, null, false]);
    assert.deepEqual(consumos([e('SAL', 8)], ing, 1000, 10).map((x) => [x.teorico, x.desvio_pct]), [[null, null]]);
});

// ───────── recetas ─────────
test('la versión 4 trae las condiciones; mientras no se apruebe, los lotes siguen saliendo con la 3 aprobada', { skip: SALTAR }, async () => {
    const op = await sesion('op'), ca = await sesion('ca');
    let panel = await servicio.panelProduccion(pool, almacen);
    assert.ok(panel.recetas.every((r) => r.version === 4 && r.estado === 'borrador' && r.en_uso === null && r.condiciones.length > 0));
    const v3 = await uno('SELECT count(*)::int AS n FROM mes.receta_condicion WHERE version = 3', []);
    assert.equal(v3.n, 0, 'la versión anterior no cambió');
    await prod.aprobarReceta(pool, ca, { receta: 'RM-Q1', version: 3 });
    const viejo = await abrir();
    assert.equal((await uno('SELECT version FROM mes.receta_control WHERE unidad::text = $1', [viejo.id])).version, 3);
    panel = await servicio.panelProduccion(pool, almacen);
    assert.deepEqual([panel.recetas[0].version, panel.recetas[0].en_uso], [4, 3]);
    await prod.aprobarReceta(pool, ca, { receta: 'RM-Q1', version: 4 });
    const nuevo = await abrir();
    assert.equal((await uno('SELECT version FROM mes.receta_control WHERE unidad::text = $1', [nuevo.id])).version, 4);
    assert.equal((await uno('SELECT version FROM mes.receta_control WHERE unidad::text = $1', [viejo.id])).version, 3, 'el lote hecho conserva la suya');
    await assert.rejects(() => pool.query(`INSERT INTO mes.receta_condicion (receta, version, paso, codigo, orden, nombre, tipo) VALUES ('RM-Q1', 4, 'Orear', 'cond_x', 9, 'x', 'REGISTRO')`),
        /aprobada no se cambian/);
});

// ───────── consumos ─────────
test('al abrir el lote se anota cuánto se usó de cada partida; no más de lo que queda', { skip: SALTAR }, async () => {
    const op = await sesion('op'), leche = (await prod.recibirLeche(pool, op, LECHE)).id;
    const cultivo = await insumo('CULTIVO_MESOFILO', 8), calcio = await insumo('CACL2', 500), cuajo = await insumo('CUAJO', 900);
    const pedir = (insumos) => prod.abrirLoteTina(pool, op, { leches: [{ id: leche, litros: 500 }], insumos, pasteurizacion_c: 73, pasteurizacion_s: 16, hora: dia('03:00') });
    const con = (c) => [{ id: cultivo, cantidad: c }, { id: calcio, cantidad: 75 }, { id: cuajo, cantidad: 125 }];
    await assert.rejects(() => pedir([cultivo, calcio, cuajo]), /cuánto usaste/);
    await assert.rejects(() => pedir(con(0)), /debe estar entre/);
    await assert.rejects(() => pedir(con(9)), /solo quedan 8 L/);
    await assert.rejects(() => pedir([...con(2), { id: cuajo, cantidad: 1 }]), /dos veces/);
    const lote = (await pedir(con(6))).id;
    const panel = await servicio.panelProduccion(pool, almacen);
    assert.equal(panel.partidas.find((x) => x.id === cultivo).queda, 2, 'se descuenta de las existencias');
    const t = panel.tinas.find((x) => x.id === lote);
    assert.deepEqual(t.consumos.map((x) => [x.material, x.cantidad, x.teorico, x.fuera]),
        [['CULTIVO_MESOFILO', 6, 2.5, true], ['CACL2', 75, 75, false], ['CUAJO', 125, 125, false]]);
    assert.equal(await estado(lote), null, 'gastar distinto a la dosis no retiene');
    const r = await rastreo.rastrear(pool, lote);
    assert.deepEqual(r.enlaces.filter((x) => x.hacia === lote).map((x) => [x.cantidad, x.unidad_medida]).sort((a, b) => a[0] - b[0]),
        [[6, 'L'], [75, 'g'], [125, 'mL'], [500, 'L']]);
});

test('corregir cuánto se usó de un insumo ajusta las existencias y no retiene', { skip: SALTAR }, async () => {
    const t = await abrir();
    await liberar(t.id);
    const r = await corregir('ca', t.id, new RegExp(`Cantidad usada de ${t.insumos[2].id}`), 260);
    assert.deepEqual(r.retenidas, []);
    assert.equal(await estado(t.id), 'LIBERADO');
    assert.equal((await servicio.panelProduccion(pool, almacen)).partidas.find((x) => x.id === t.insumos[2].id).queda, 240);
    assert.match((await corr.historial(pool, [t.id]))[0].que, /^Cantidad \(mL\) de CUAJO-.*antes 250$/);
    await assert.rejects(() => corregir('ca', t.id, new RegExp(`Cantidad usada de ${t.insumos[2].id}`), 9999), /solo hay 500/);
    await assert.rejects(() => corregir('jq', t.id, /Cantidad usada/, 1), /no se puede corregir/);
});

// ───────── condiciones ─────────
test('sin las medidas, la firmeza o la sal no se termina el paso', { skip: SALTAR }, async () => {
    const op = await sesion('op'), t = await abrir();
    const i = await hasta(t.id, 'Q1', 'Ajustar temperatura');
    const paso = (nombre, accion, hora, valores) => prod.anotarPaso(pool, op, { lote: t.id, paso: nombre, accion, hora, valores });
    await paso('Ajustar temperatura', 'iniciar', reloj(i));
    await assert.rejects(() => paso('Ajustar temperatura', 'terminar', reloj(i, 50)), /falta anotar: temperatura de la leche/);
    await assert.rejects(() => paso('Ajustar temperatura', 'terminar', reloj(i, 50), { cond_temp_leche: 345 }), /debe estar entre/);
    assert.deepEqual((await paso('Ajustar temperatura', 'terminar', reloj(i, 50), { cond_temp_leche: '34,5', cond_firmeza: 'SI' })).retenido, []);
    const j = await hasta(t.id, 'Q1', 'Coagular y cortar');
    await paso('Coagular y cortar', 'iniciar', reloj(j));
    await assert.rejects(() => paso('Coagular y cortar', 'terminar', reloj(j, 40), { cond_corte: 1.8 }), /firmeza confirmada antes de cortar/);
    await assert.rejects(() => paso('Coagular y cortar', 'terminar', reloj(j, 40), { cond_firmeza: 'NO', cond_corte: 1.8 }), /espera y vuelve a revisar/);
    await paso('Coagular y cortar', 'terminar', reloj(j, 40), BUENAS);
    const k = await hasta(t.id, 'Q1', 'Lavar y salar');
    const sal = await insumo('SAL', 25);
    await assert.rejects(() => prod.agregarIngrediente(pool, op, { lote: t.id, partida: sal, cantidad: 8, hora: reloj(k) }), /paso de salado/);
    await paso('Lavar y salar', 'iniciar', reloj(k));
    await assert.rejects(() => paso('Lavar y salar', 'terminar', reloj(k, 50)), /anota la partida de sal/);
    const en = (await servicio.panelProduccion(pool, almacen)).tinas.find((x) => x.id === t.id);
    assert.deepEqual([en.en_curso, en.agrega, en.condiciones.map((x) => x.codigo)], ['Lavar y salar', ['SAL'], ['cond_sal']]);
    assert.deepEqual(await prod.agregarIngrediente(pool, op, { lote: t.id, partida: sal, cantidad: 8, hora: reloj(k, 10) }), { material: 'SAL' });
    assert.deepEqual((await paso('Lavar y salar', 'terminar', reloj(k, 50))).retenido, []);
    assert.equal(await estado(t.id), null);
});

test('terminar un paso con una medida fuera de la receta se anota y retiene el lote', { skip: SALTAR }, async () => {
    fecha = '2026-11-21';
    const op = await sesion('op'), t = await abrir();
    const i = await hasta(t.id, 'Q1', 'Ajustar temperatura');
    await prod.anotarPaso(pool, op, { lote: t.id, paso: 'Ajustar temperatura', accion: 'iniciar', hora: reloj(i) });
    const r = await prod.anotarPaso(pool, op, { lote: t.id, paso: 'Ajustar temperatura', accion: 'terminar', hora: reloj(i, 50), valores: { cond_temp_leche: 39 } });
    assert.deepEqual(r.retenido, ['temperatura de la leche 39 °C (de 34 a 35)']);
    assert.equal(await estado(t.id), 'RETENIDO');
    assert.equal((await rastreo.rastrear(pool, t.id)).unidad.lecturas.find((x) => x.variable === 'cond_temp_leche').valor, 39);
    await hasta(t.id, 'Q1', 'Lavar y salar');                 // retenido y todo, se corta: así deja libre la tina
});

let completo;
test('corregir una medida: la que no cumple retiene, la que ya cumple no destraba, y quitar la sal retiene', { skip: SALTAR }, async () => {
    fecha = '2026-11-22';
    completo = await abrir();
    await hasta(completo.id, 'Q1', null);
    await liberar(completo.id);
    await assert.rejects(() => corregir('jq', completo.id, /Temperatura en el centro/, 12), /no se puede corregir/);
    assert.deepEqual((await corregir('ca', completo.id, /Temperatura en el centro/, 12)).retenidas, [completo.id]);
    assert.equal((await corr.historial(pool, [completo.id]))[0].que, 'Temperatura en el centro del queso: 8 → 12');
    assert.deepEqual(await corregir('ca', completo.id, /Temperatura en el centro/, 8), { retenidas: [], sigue_retenida: true });
    await liberar(completo.id);
    assert.deepEqual((await corregir('ca', completo.id, /desunir:.*SAL-/, null)).retenidas, [completo.id]);
    assert.ok(!(await corr.corregibles(pool, await sesion('ca'), completo.id)).some((x) => /firmeza/i.test(x.nombre)));
});

test('las historias inventadas usan la versión nueva, cumplen todas sus condiciones y gastan la dosis', { skip: SALTAR }, async () => {
    const ca = await sesion('ca');
    const q3 = await simular(pool, { producto: 'Q3' });
    const q1 = await simular(pool, { id: 'B-Q1-0231', producto: 'Q1', inicio: empaques.get('B-Q1-0231').inicio });
    const q2 = await simular(pool, { id: 'B-Q2-0112', producto: 'Q2', inicio: empaques.get('B-Q2-0112').inicio });
    const panel = await servicio.panelProduccion(pool, almacen);
    for (const s of [q1, q2, q3]) {
        const t = panel.tinas.find((x) => x.id === s.tina);
        assert.deepEqual([t.version, t.terminado, t.impedimento], [4, true, null], s.tina);
        assert.ok(t.consumos.every((x) => !x.fuera && x.cantidad > 0), JSON.stringify(t.consumos));
        const pedidas = (await uno(`SELECT count(*)::int AS n FROM mes.receta_control k JOIN mes.receta_condicion c ON c.receta = k.receta AND c.version = k.version
            WHERE k.unidad::text = $1 AND c.tipo <> 'INGREDIENTE'`, [s.tina])).n;
        const medidas = (await uno(`SELECT count(*)::int AS n FROM mes.lectura_vigente WHERE unidad::text = $1 AND variable LIKE 'cond\\_%'`, [s.tina])).n;
        assert.equal(medidas, pedidas, s.tina);
        assert.deepEqual((await rastreo.recorrido(pool, s.empacado, empaques)).avisos, []);
    }
    assert.ok(panel.tinas.find((x) => x.id === q2.tina).consumos.some((x) => x.material === 'SAL'));
    assert.ok(!panel.tinas.find((x) => x.id === q3.tina).consumos.some((x) => x.material === 'SAL'), 'la sal de la mozzarella va en la salmuera');
});
