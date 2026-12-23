// Los silos (la leche queda mezclada), las cámaras, sus temperaturas, el lavado de los demás equipos y el suero.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { conTina } = require('./tina_de_prueba');
const { suero } = require('../src/rendimiento');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
let servidor, pool, almacen, calidad, prod, corr, rastreo, dep;

const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id', [usuario + '.prueba']);
    return { persona: r.rows[0].id, roles: r.rows[0].roles };
};
const uno = async (sql, args) => (await pool.query(sql, args)).rows[0];
const estado = async (u) => ((await uno('SELECT estado FROM mes.estado_calidad WHERE unidad::text = $1', [u])) || {}).estado || null;
const motivo = async (u) => ((await uno('SELECT motivo FROM mes.estado_calidad WHERE unidad::text = $1', [u])) || {}).motivo || '';
const ultima = async (u) => (await uno('SELECT max(num)::int AS n FROM mes.decision_calidad WHERE unidad = $1', [u])).n;
const liberar = async (u) => calidad.decidir(pool, await sesion('ca'), { unidad: u, estado: 'LIBERADO', motivo: 'resultados conformes', visto: await ultima(u) });
// cada prueba usa su propio día para que lo que quede en un silo no estorbe a las demás
const a = (dia, hora) => `2026-11-${dia}T${hora}`;
const LECHE = { ruta: 'Ruta 4', litros: 1000, temperatura_c: 5, acidez_pct: 0.15, densidad: 1.031, grasa_pct: 3.6, proteina_pct: 3.2,
    alcohol: 'ESTABLE', antibioticos: 'NEGATIVO', adulteracion: 'NEGATIVO' };
const leche = async (hora, litros, silo, extra) => prod.recibirLeche(pool, await sesion('op'), { ...LECHE, litros, hora, silo, ...extra });
const insumo = async (material, cantidad, hora) => (await prod.registrarInsumo(pool, await sesion('op'),
    { material, cantidad, lote_proveedor: 'P-' + material, vence: '2027-01-31', hora })).id;
async function abrir(dia, hora, origen) {
    const insumos = [];
    for (const [m, n] of [['CULTIVO_MESOFILO', 5], ['CACL2', 150], ['CUAJO', 250]]) insumos.push({ id: await insumo(m, n * 2, a(dia, '00:30')), cantidad: n });
    return prod.abrirLoteTina(pool, await sesion('op'), { producto: 'Q1', insumos, pasteurizacion_c: 73, pasteurizacion_s: 16, hora: a(dia, hora), ...origen });
}
const partes = async (tina) => (await pool.query(`SELECT g.desde::text AS id, g.cantidad::float8 AS litros FROM mes.genealogia_vigente g
    JOIN mes.unidad u ON u.id = g.desde WHERE g.hacia::text = $1 AND u.material = 'LECHE' ORDER BY u.creada_en`, [tina])).rows;
const temperatura = async (equipo, t, hora, quien = 'op') => dep.anotarTemperatura(pool, await sesion(quien), { equipo, temperatura_c: t, hora });
const enSilo = async (silo, hora) => (await dep.contenidoSilo(pool, silo, new Date(hora + ':00-05:00'))).map((x) => [x.id, Math.round(x.queda * 1000) / 1000]);
const limpiar = async (equipo, inicio, fin) => prod.anotarLimpieza(pool, await sesion('op'), { equipo, resultado: 'CONFORME', inicio, fin });
// un lote empacado de mozzarella anotado directamente, para probar las cámaras
let nEmpacado = 0;
async function empacado(piezas, vence) {
    const id = 'M-PRUEBA-' + (++nEmpacado);
    await pool.query(`INSERT INTO mes.unidad (id, tipo, producto, cantidad, unidad_medida, origen, vence) VALUES ($1, 'LOTE_PRODUCTO', 'Q3', $2, 'piezas', 'PERSONA', $3)`, [id, piezas, vence]);
    await conTina(servidor, id);
    return id;
}

test.before(async () => {
    if (SALTAR) return;
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    ({ conectar: servidor.conectar } = require('../src/conexion'));
    pool = await servidor.conectar('pruebas', servidor.config);
    const { crearAlmacenPg } = require('../src/almacen_pg');
    const { importar } = require('../src/importador');
    calidad = require('../src/calidad'); prod = require('../src/produccion'); corr = require('../src/correcciones');
    rastreo = require('../src/rastreo'); dep = require('../src/depositos');
    almacen = crearAlmacenPg(pool);
    for (const carpeta of ['tres_turnos', 'dia_tipico']) {
        for (const f of fs.readdirSync(path.join(BASE, carpeta))) await importar(almacen, fs.readFileSync(path.join(BASE, carpeta, f), 'utf8'), { simulado: true });
    }
    await prod.aprobarReceta(pool, await sesion('ca'), { receta: 'RM-Q1', version: 3 });
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

test('en el silo la leche se mezcla: lo que se saca se reparte entre las partidas que había', { skip: SALTAR }, async () => {
    const x = await leche(a('01', '01:00'), 3000, 'SILO-1'), y = await leche(a('01', '02:00'), 1000, 'SILO-1');
    assert.deepEqual([x.silo, y.silo], ['SILO-1', 'SILO-1']);
    assert.deepEqual(await enSilo('SILO-1', a('01', '02:30')), [[x.id, 3000], [y.id, 1000]]);
    const tina = await abrir('01', '04:00', { silos: [{ silo: 'SILO-1', litros: 1000 }], salida_silo: a('01', '03:00') });
    assert.deepEqual(await partes(tina.id), [{ id: x.id, litros: 750 }, { id: y.id, litros: 250 }]);
    assert.deepEqual(await enSilo('SILO-1', a('01', '04:00')), [[x.id, 2250], [y.id, 750]]);
    const carga = await uno('SELECT silo::text AS silo, litros::float8 AS litros FROM mes.carga_silo WHERE unidad::text = $1', [tina.id]);
    assert.deepEqual(carga, { silo: 'SILO-1', litros: 1000 });
    // rastrear la ruta chica también llega a la tina
    const r = await rastreo.rastrear(pool, y.id);
    assert.ok(r.adelante.some((u) => u.id === tina.id));

    // un reparto con decimales sigue sumando exactamente lo que se sacó
    const z = await abrir('01', '05:00', { silos: [{ silo: 'SILO-1', litros: 1000.5 }] });
    assert.equal(Math.round((await partes(z.id)).reduce((s, p) => s + p.litros, 0) * 1000) / 1000, 1000.5);
});

test('lo que no se puede: sacar más de lo que hay, escoger por fuera la leche de un silo, meterla antes o sin que quepa', { skip: SALTAR }, async () => {
    const x = await leche(a('02', '01:00'), 2000, 'SILO-2');
    await assert.rejects(abrir('02', '04:00', { silos: [{ silo: 'SILO-2', litros: 2500 }] }), /solo hay 2000 L/);
    await assert.rejects(abrir('02', '04:00', { leches: [{ id: x.id, litros: 500 }] }), /entró a SILO-2: saca la leche del silo/);
    await assert.rejects(abrir('02', '00:45', { silos: [{ silo: 'SILO-2', litros: 500 }] }), /no hay leche anotada en SILO-2/);
    await assert.rejects(abrir('02', '04:00', { silos: [{ silo: 'SILO-3', litros: 500 }] }), /Escoge de qué silo/);
    await assert.rejects(leche(a('02', '02:00'), 14000, 'SILO-2'), /no caben 14000 L más/);
    const suelta = await leche(a('02', '02:00'), 500);
    await assert.rejects(dep.pasarASilo(pool, await sesion('op'), { partida: x.id, silo: 'SILO-1', hora: a('02', '03:00') }), /ya está anotada en SILO-2/);
    await assert.rejects(dep.pasarASilo(pool, await sesion('op'), { partida: suelta.id, silo: 'SILO-2', hora: a('02', '01:00') }), /se recibió después/);
    await abrir('02', '04:00', { silos: [{ silo: 'SILO-2', litros: 500 }] });
    await assert.rejects(dep.pasarASilo(pool, await sesion('op'), { partida: suelta.id, silo: 'SILO-2', hora: a('02', '03:00') }), /no puede haber entrado antes/);
    await assert.rejects(dep.pasarASilo(pool, await sesion('co'), { partida: suelta.id, silo: 'SILO-2' }), /no puede recibir leche/);
});

test('la leche que no pasa los controles no se manda al silo; si de todos modos entró, bloquea toda la mezcla', { skip: SALTAR }, async () => {
    await limpiar('SILO-1', a('03', '00:00'), a('03', '00:30'));
    const buena = await leche(a('03', '01:00'), 2000, 'SILO-1');
    const mala = await leche(a('03', '02:00'), 1000, 'SILO-1', { antibioticos: 'POSITIVO' });
    assert.deepEqual([mala.aceptada, mala.silo], [false, null]);
    const antes = await abrir('03', '02:30', { silos: [{ silo: 'SILO-1', litros: 500 }] });
    assert.equal(antes.retenido, false);
    const r = await dep.pasarASilo(pool, await sesion('op'), { partida: mala.id, silo: 'SILO-1', hora: a('03', '03:00') });
    assert.match(r.avisos.join(' '), /toda la leche de SILO-1 queda sin poderse usar/);
    await assert.rejects(abrir('03', '04:00', { silos: [{ silo: 'SILO-1', litros: 500 }] }), new RegExp('mezclada con ' + mala.id));
    // lo que se sacó antes de que entrara no queda tocado
    assert.ok(!(await rastreo.rastrear(pool, mala.id)).adelante.some((u) => u.id === antes.id));
    assert.equal(await estado(buena.id), null);
});

test('lavar el silo lo vacía en las cuentas y avisa si quedaba leche; uno usado sin lavar se señala', { skip: SALTAR }, async () => {
    await limpiar('SILO-2', a('04', '00:00'), a('04', '00:30'));
    const x = await leche(a('04', '01:00'), 1000, 'SILO-2');
    await abrir('04', '02:00', { silos: [{ silo: 'SILO-2', litros: 990 }] });
    const lavado = await limpiar('SILO-2', a('04', '03:00'), a('04', '03:30'));
    assert.equal(Math.round(lavado.sobraba), 10);
    assert.deepEqual(await enSilo('SILO-2', a('04', '04:00')), []);
    await assert.rejects(abrir('04', '05:00', { leches: [{ id: x.id, litros: 5 }] }), /entró a SILO-2/);
    // limpio: entra sin aviso. Después de usarlo y sin lavarlo, el siguiente ingreso avisa
    const y = await leche(a('04', '05:00'), 800, 'SILO-2');
    assert.deepEqual(y.avisos, []);
    await abrir('04', '06:00', { silos: [{ silo: 'SILO-2', litros: 800 }] });
    const z = await leche(a('04', '07:00'), 800, 'SILO-2');
    assert.match(z.avisos.join(' '), /no tiene lavado anotado/);
});

test('un silo a más de 4 °C retiene los lotes que se saquen mientras esa leche esté en él, y los ya sacados después', { skip: SALTAR }, async () => {
    await limpiar('SILO-1', a('05', '00:00'), a('05', '00:30'));
    await leche(a('05', '01:00'), 3000, 'SILO-1');
    const antes = await abrir('05', '02:00', { silos: [{ silo: 'SILO-1', litros: 500 }] });
    assert.deepEqual(await temperatura('SILO-1', 3.8, a('05', '02:30')), { fuera: false, retenidos: [] });
    assert.deepEqual(await temperatura('SILO-1', 6, a('05', '03:00')), { fuera: true, retenidos: [] });
    assert.equal(await estado(antes.id), null);
    const despues = await abrir('05', '04:00', { silos: [{ silo: 'SILO-1', litros: 500 }] });
    assert.equal(despues.retenido, true);
    assert.match(await motivo(despues.id), /SILO-1 a 6 °C el 05\/11 03:00 \(máximo 4 °C\)/);
    // anotada tarde, la temperatura alcanza a los lotes que ya se habían sacado después de esa hora
    await liberar(despues.id);
    const tarde = await temperatura('SILO-1', 7, a('05', '01:30'), 'ca');
    assert.deepEqual(tarde.retenidos.sort(), [antes.id, despues.id].sort());
    // lavado el silo, la leche nueva ya no carga con eso
    await limpiar('SILO-1', a('05', '05:00'), a('05', '05:30'));
    await leche(a('05', '06:00'), 1000, 'SILO-1');
    assert.equal((await abrir('05', '07:00', { silos: [{ silo: 'SILO-1', litros: 500 }] })).retenido, false);
});

test('las cámaras: sale primero lo que vence primero y una temperatura fuera de rango retiene lo que había dentro', { skip: SALTAR }, async () => {
    const tarde = await empacado(60, '2027-03-01'), pronto = await empacado(40, '2027-01-01'), otro = await empacado(30, '2027-02-01');
    const guardar = async (lote, camara, hora, quien = 'op') => dep.guardarEnCamara(pool, await sesion(quien), { lote, camara, hora });
    await guardar(tarde, 'CAMARA-1', a('06', '08:00'));
    await guardar(pronto, 'CAMARA-1', a('06', '09:00'), 'jq');
    await guardar(otro, 'CAMARA-2', a('06', '09:00'));
    let panel = await dep.panelDepositos(pool);
    assert.deepEqual(panel.camaras[0].lotes.map((x) => x.id), [pronto, tarde]);
    await liberar(pronto).catch(async () => calidad.decidir(pool, await sesion('ca'), { unidad: pronto, estado: 'LIBERADO', motivo: 'resultados conformes', visto: null }));
    assert.deepEqual(await temperatura('CAMARA-1', 3, a('06', '10:00')), { fuera: false, retenidos: [] });
    // fuera de rango por arriba: retiene también lo que Calidad ya había liberado, y no toca la otra cámara
    const r = await temperatura('CAMARA-1', 6.5, a('06', '11:00'), 'mt');
    assert.deepEqual(r.retenidos.sort(), [pronto, tarde].sort());
    assert.match(await motivo(pronto), /CAMARA-1 a 6,5 °C el 06\/11 11:00 \(de 2 a 4 °C\)/);
    assert.equal(await estado(otro), null);
    // por debajo del rango también
    assert.deepEqual((await temperatura('CAMARA-2', 0.5, a('06', '12:00'))).retenidos, [otro]);

    // guardar un lote con una hora pasada le aplica lo que la cámara tuvo desde entonces
    const atrasado = await empacado(20, '2027-02-01');
    assert.match((await guardar(atrasado, 'CAMARA-1', a('06', '10:30'))).retenido.join(' '), /6,5 °C/);
    // quien entra después no carga con lo de antes
    const nuevo = await empacado(20, '2027-02-01');
    assert.deepEqual((await guardar(nuevo, 'CAMARA-1', a('06', '13:00'))).retenido, []);
    assert.equal(await estado(nuevo), null);

    await assert.rejects(guardar(nuevo, 'CAMARA-1', a('06', '14:00')), /ya está anotado en CAMARA-1/);
    await assert.rejects(guardar(nuevo, 'CAMARA-2', a('06', '12:00')), /no puede ser anterior/);
    await assert.rejects(guardar(nuevo, 'CAMARA-2', a('06', '14:00'), 'mt'), /no puede guardar lotes/);
    await assert.rejects(temperatura('CAMARA-1', 3, '2099-01-01T00:00'), /todavía no ha llegado/);
    await assert.rejects(temperatura('TQ-301', 3, a('06', '14:00')), /Escoge el silo o la cámara/);
    // movido a la otra cámara, deja de contar en la primera
    await guardar(nuevo, 'CAMARA-2', a('06', '14:00'));
    assert.ok(!(await dep.lotesEnCamara(pool, 'CAMARA-1', new Date())).some((x) => x.id === nuevo));
    panel = await dep.panelDepositos(pool);
    assert.equal(panel.camaras[1].temperaturas[0].valor, 0.5);
});

test('la base no deja guardar leche en una cámara ni queso en un silo, y la historia no se borra', { skip: SALTAR }, async () => {
    const x = await leche(a('07', '01:00'), 100);
    const q = await empacado(10, '2027-02-01');
    const op = await sesion('op');
    const meter = (unidad, equipo) => pool.query(`INSERT INTO mes.ubicacion (unidad, equipo, en, persona, origen) VALUES ($1, $2, now(), $3, 'PERSONA')`, [unidad, equipo, op.persona]);
    await assert.rejects(meter(x.id, 'CAMARA-1'), /solo entran lotes empacados/);
    await assert.rejects(meter(q, 'SILO-1'), /solo entra leche/);
    await assert.rejects(meter(q, 'TQ-301'), /no se guardan lotes/);
    await assert.rejects(pool.query('DELETE FROM mes.ubicacion'), /permission denied|permiso denegado/i);
    await assert.rejects(pool.query('UPDATE mes.carga_silo SET litros = 1'), /permission denied|permiso denegado/i);
});

test('el lavado de los demás equipos se anota y se ve si se usaron después', { skip: SALTAR }, async () => {
    await limpiar('HX-104', a('08', '00:00'), a('08', '00:40'));
    await limpiar('HI-306', a('08', '00:00'), a('08', '00:40'));
    const hora = new Date(a('08', '23:00') + ':00-05:00');
    assert.equal((await prod.estadoLimpieza(pool, 'HX-104', hora)).lista, true);
    await leche(a('08', '01:00'), 1000, 'SILO-2');
    await limpiar('SILO-2', a('08', '00:00'), a('08', '00:20'));
    const tina = await abrir('08', '03:00', { silos: [{ silo: 'SILO-2', litros: 1000 }] });
    const pasteurizador = await prod.estadoLimpieza(pool, 'HX-104', hora);
    assert.equal(pasteurizador.lista, false);
    assert.match(pasteurizador.porque, new RegExp('HX-104 se usó con ' + tina.id));
    // la hiladora no la usa el campesino
    assert.equal((await prod.estadoLimpieza(pool, 'HI-306', hora)).lista, true);
    for (const e of prod.EQUIPOS_CIP) assert.equal(typeof (await prod.estadoLimpieza(pool, e, hora)).lista, 'boolean', e);
    assert.match((await prod.estadoLimpieza(pool, 'AC-312', hora)).porque, /no hay ninguna limpieza/);
});

test('la cuenta del suero: lo que se fue frente a lo que traía la leche, y lo que no se sabe se dice', () => {
    const r = suero({ litros: 4500, grasa_tina: 2.6, proteina_tina: 3.2, kg: 4114, grasa: 0.4, proteina: 0.85 });
    assert.equal(Math.round(r.grasa.kg * 10) / 10, 16.5);
    assert.equal(Math.round(r.grasa.pct * 10) / 10, 13.7);           // 16,46 kg de 120,51 que entraron
    assert.equal(Math.round(r.proteina.pct * 10) / 10, 23.6);
    assert.equal(r.porque, null);
    const sinTina = suero({ litros: 4500, grasa_tina: null, proteina_tina: null, kg: 4114, grasa: 0.4, proteina: 0.85 });
    assert.deepEqual([sinTina.grasa.pct, Math.round(sinTina.grasa.kg)], [null, 16]);
    assert.match(sinTina.porque, /leche en la tina/);
    const sinAnalisis = suero({ litros: 4500, grasa_tina: 2.6, proteina_tina: 3.2, kg: 4114 });
    assert.deepEqual([sinAnalisis.grasa.kg, sinAnalisis.grasa.pct], [null, null]);
    assert.match(sinAnalisis.porque, /análisis del suero/);
    assert.equal(suero({ litros: 1000, grasa_tina: 0.5, proteina_tina: 3, kg: 900, grasa: 4, proteina: 1 }).no_cuadra, true);
    assert.equal(suero({ litros: 1000 }), null);
});

test('el suero se anota después de cortar, una sola vez, y se corrige con motivo', { skip: SALTAR }, async () => {
    const x = await leche(a('09', '01:00'), 1000);
    const tina = (await abrir('09', '03:00', { leches: [{ id: x.id, litros: 1000 }], grasa_tina: 2.6, proteina_tina: 3.2, pasteurizacion_fin: a('09', '02:50') })).id;
    const op = await sesion('op');
    const datos = { lote: tina, kg: 900, grasa_pct: 0.4, proteina_pct: 0.85, destino: 'PORCICULTORES', hora: a('09', '10:00') };
    await assert.rejects(prod.anotarSuero(pool, op, datos), /después de cortar/);
    await limpiar('TQ-301', a('09', '03:05'), a('09', '03:55'));
    const pasos = [['Verificar la tina', '04:00'], ['Cargar la leche', '05:00'], ['Ajustar temperatura', '06:00'], ['Dosificar', '07:00'], ['Coagular y cortar', '08:00']];
    for (const [paso, hora] of pasos) {
        await prod.anotarPaso(pool, op, { lote: tina, paso, accion: 'iniciar', hora: a('09', hora) });
        await prod.anotarPaso(pool, op, { lote: tina, paso, accion: 'terminar', hora: a('09', hora.slice(0, 3) + '50') });
    }
    await assert.rejects(prod.anotarSuero(pool, op, { ...datos, hora: a('09', '08:10') }), /anterior al corte/);
    await assert.rejects(prod.anotarSuero(pool, op, { ...datos, kg: 5000 }), /no pueden salir/);
    await assert.rejects(prod.anotarSuero(pool, op, { ...datos, proteina_pct: '' }), /la grasa y la proteína, o ninguna/);
    await assert.rejects(prod.anotarSuero(pool, op, { ...datos, destino: 'DRENAJE' }), /Escoge a dónde fue/);
    await prod.anotarSuero(pool, op, datos);
    await assert.rejects(prod.anotarSuero(pool, op, datos), /ya está anotado/);

    const ca = await sesion('ca');
    const items = await corr.corregibles(pool, ca, tina);
    const item = items.find((i) => i.id === 'medida:suero_destino');
    await corr.corregir(pool, ca, { unidad: tina, item: item.id, antes: item.actual, valor: 'ENFRIADO', motivo: 'se escribió mal el destino' });
    const kg = items.find((i) => i.id === 'medida:suero_kg');
    await corr.corregir(pool, ca, { unidad: tina, item: kg.id, antes: kg.actual, valor: 910, motivo: 'se escribió mal el peso' });
    const h = (await corr.historial(pool, [tina])).map((y) => y.que).join(' | ');
    assert.match(h, /Destino del suero: porcicultores, sin enfriar → venta, enfriado/);
    assert.match(h, /Kilos de suero: 900 → 910/);
    assert.ok((await corr.corregibles(pool, ca, tina)).some((i) => i.id === 'pasteurizacion_fin'));
});

test('una leche o un lote guardado en el sitio equivocado se corrige con motivo', { skip: SALTAR }, async () => {
    const x = await leche(a('10', '01:00'), 500, 'SILO-1');
    const jq = await sesion('jq');
    let item = (await corr.corregibles(pool, jq, x.id)).find((i) => i.id === 'sitio');
    assert.equal(item.actual, 'SILO-1');
    await corr.corregir(pool, jq, { unidad: x.id, item: 'sitio', antes: 'SILO-1', valor: 'SILO-2', motivo: 'en realidad entró al silo 2' });
    assert.equal((await dep.ubicacionDe(pool, x.id)).equipo, 'SILO-2');
    await corr.corregir(pool, jq, { unidad: x.id, item: 'sitio', antes: 'SILO-2', valor: 'NINGUNO', motivo: 'no llegó a entrar a ningún silo' });
    assert.equal(await dep.ubicacionDe(pool, x.id), null);
    assert.match((await corr.historial(pool, [x.id])).map((y) => y.que).join(' | '), /Dónde se guardó: SILO-2 → en ninguno/);
    // con leche ya sacada, el reparto no se rehace solo: se corrigen las partidas del lote de tina
    const y = await leche(a('10', '02:00'), 500, 'SILO-1');
    await abrir('10', '03:00', { silos: [{ silo: 'SILO-1', litros: 100 }] });
    item = (await corr.corregibles(pool, jq, y.id)).find((i) => i.id === 'sitio');
    assert.equal(item, undefined);

    // un lote movido de cámara por corrección carga con lo que tuvo la cámara correcta
    const q = await empacado(10, '2027-02-01');
    await dep.guardarEnCamara(pool, await sesion('op'), { lote: q, camara: 'CAMARA-1', hora: a('10', '08:00') });
    await temperatura('CAMARA-2', 9, a('10', '09:00'));
    assert.equal(await estado(q), null);
    const r = await corr.corregir(pool, jq, { unidad: q, item: 'sitio', antes: 'CAMARA-1', valor: 'CAMARA-2', motivo: 'se guardó en la otra cámara' });
    assert.deepEqual(r.retenidas, [q]);
});

test('la historia inventada usa un silo libre, deja el suero y guarda el lote en una cámara', { skip: SALTAR }, async () => {
    const { simularLote } = require('../src/simular_aguas_arriba');
    const hecho = await simularLote(pool, { producto: 'Q3' });
    assert.ok(dep.SILOS.includes(hecho.silo), 'usa un silo');
    assert.equal((await dep.ubicacionDe(pool, hecho.empacado)).equipo, 'CAMARA-1');
    assert.equal((await dep.contenidoSilo(pool, hecho.silo, new Date())).length, 0, 'el silo queda vacío');
    const servicio = require('../src/servicio_produccion');
    const t = (await servicio.panelProduccion(pool, almacen)).tinas.find((x) => x.id === hecho.tina);
    assert.deepEqual(t.silos.map((x) => [x.silo, x.litros]), [[hecho.silo, 1500]]);
    assert.equal(t.suero.kg, 1356);
    assert.ok(t.suero.grasa.pct > 0 && !t.suero.no_cuadra);
    assert.ok(t.pasteurizacion.desde < t.pasteurizacion.hasta);
    assert.equal(t.ordenes, null, 'la mozzarella no tiene orden del SCADA');
    const r = await servicio.panelRastreo(pool, almacen, await sesion('ca'), hecho.empacado);
    assert.equal(r.resultado.unidad.sitio.equipo, 'CAMARA-1');
    assert.equal(r.despachables.find((x) => x.id === hecho.empacado).camara, 'CAMARA-1');
});

test('la orden de un lote de tina es la del lote que contó el SCADA, con lo que daba el queso', { skip: SALTAR }, async () => {
    await calidad.sincronizarLotes(pool, almacen);
    const { simularLote } = require('../src/simular_aguas_arriba');
    const { p } = await calidad.leer(pool, almacen);
    const lote = calidad.todosLosLotes(p).find((l) => l.orden.producto && /campesino|Q1/i.test(l.orden.producto) && l.inicio && l.buenas > 0);
    assert.ok(lote, 'hay un lote de campesino del SCADA simulado');
    const hecho = await simularLote(pool, { id: lote.id, producto: 'Q1', inicio: lote.inicio });
    const servicio = require('../src/servicio_produccion');
    const t = (await servicio.panelProduccion(pool, almacen)).tinas.find((x) => x.id === hecho.tina);
    assert.deepEqual(t.ordenes.lotes, [{ lote: lote.id, orden: lote.orden.id, estado: lote.orden.estado, programadas: lote.piezas, buenas: lote.buenas, rechazadas: lote.rechazadas }]);
    assert.equal(t.ordenes.piezas_del_queso, 1098);                  // 549 kg en piezas de 500 g
});
