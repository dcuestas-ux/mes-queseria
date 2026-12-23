// Cuatro fallos que encontró la revisión de literatura (28-nov): lote liberado sin tina, motivos de retención mal
// rotulados, horas futuras aceptadas y código del producto perdido en B2MML.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { sinReglaDelDetector } = require('./tina_de_prueba');
const { NOMBRE_REGLA, causaAlProducir } = require('../src/reglas');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const archivos = ['tres_turnos', 'dia_tipico'].flatMap((d) => fs.readdirSync(path.join(BASE, d)).filter((f) => f.endsWith('.json') && /^(TURNO|ORDEN)-/.test(f)).map((f) => path.join(BASE, d, f)));
let servidor, pool, almacen, calidad, prod, corr, servicio, negocio;
const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id', [usuario + '.prueba']);
    return { persona: r.rows[0].id, roles: r.rows[0].roles };
};
const estado = async (u) => ((await pool.query('SELECT estado FROM mes.estado_calidad WHERE unidad::text = $1', [u])).rows[0] || {}).estado || null;
const visto = async (u) => (await pool.query('SELECT max(num)::int AS n FROM mes.decision_calidad WHERE unidad::text = $1', [u])).rows[0].n;
const decidir = async (u, a) => calidad.decidir(pool, await sesion('ca'), { unidad: u, estado: a, motivo: 'decisión de la prueba', visto: await visto(u) });
const LECHE = {
    ruta: 'Ruta 1', litros: 1500, temperatura_c: 5, acidez_pct: 0.15, densidad: 1.031, grasa_pct: 3.6, proteina_pct: 3.2,
    alcohol: 'ESTABLE', antibioticos: 'NEGATIVO', adulteracion: 'NEGATIVO', hora: '2026-11-22T05:00'
};
async function tinaDeCampesino(mas = {}) {
    const op = await sesion('op');
    const leche = (await prod.recibirLeche(pool, op, LECHE)).id, insumos = [];
    for (const material of ['CULTIVO_MESOFILO', 'CACL2', 'CUAJO']) {
        insumos.push({ id: (await prod.registrarInsumo(pool, op, { material, cantidad: 50, lote_proveedor: 'P-1', vence: '2027-01-31', hora: '2026-11-22T05:00' })).id, cantidad: 1 });
    }
    return prod.abrirLoteTina(pool, op, { leches: [{ id: leche, litros: 500 }], insumos, pasteurizacion_c: 73, pasteurizacion_s: 16, hora: '2026-11-22T08:00', ...mas });
}
// dos lotes de campesino que el SCADA contó, terminados, sin decisión de Calidad y sin tina
async function sinTina() {
    const r = await pool.query(`SELECT u.id::text AS id FROM mes.unidad u JOIN mes.estado_calidad e ON e.unidad = u.id
        WHERE u.tipo = 'LOTE_PRODUCTO' AND u.producto = 'Q1' AND u.cantidad > 10 AND u.vence IS NOT NULL AND e.estado = 'PENDIENTE' AND NOT mes.tiene_tina(u.id::text) ORDER BY u.id`);
    assert.ok(r.rows.length, 'no quedan lotes sin tina para la prueba');
    return r.rows[0].id;
}

test.before(async () => {
    if (SALTAR) return;
    const { conectar } = require('../src/conexion');
    calidad = require('../src/calidad'); prod = require('../src/produccion'); corr = require('../src/correcciones');
    servicio = require('../src/servicio_produccion'); negocio = require('../src/mes_negocio');
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    await sinReglaDelDetector(servidor);          // aquí se prueban otras reglas (ver tina_de_prueba.js)
    pool = await conectar('pruebas', servidor.config);
    almacen = require('../src/almacen_pg').crearAlmacenPg(pool);
    const { importar } = require('../src/importador');
    for (const f of archivos) await importar(almacen, fs.readFileSync(f, 'utf8'), { simulado: true });
    await calidad.sincronizarLotes(pool, almacen);
    await require('./tina_de_prueba').sinVencer(servidor);
    await prod.aprobarReceta(pool, await sesion('ca'), { receta: 'RM-Q1', version: 3 });
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

test('un lote sin tina no se libera ni con concesión; unido sí; si se quita la unión vuelve a quedar retenido', { skip: SALTAR }, async () => {
    const lote = await sinTina(), jq = await sesion('jq');
    const pedido = { lote, cliente: 'Cadena', remision: 'R-1', piezas: 5 };
    await assert.rejects(() => decidir(lote, 'LIBERADO'), /no se sabe de qué tina salió/);
    await assert.rejects(() => decidir(lote, 'CONCESION'), /no se sabe de qué tina salió/);
    await decidir(lote, 'RETENIDO');                                             // retener siempre se puede
    await assert.rejects(() => decidir(lote, 'LIBERADO'), /no se sabe de qué tina salió/);
    assert.equal((await calidad.detalle(pool, almacen, lote)).falta_tina, true);

    const tina = (await tinaDeCampesino()).id;
    await prod.enlazarEmpaque(pool, await sesion('op'), { lote: tina, empacado: lote });
    assert.equal((await calidad.detalle(pool, almacen, lote)).falta_tina, false);
    await decidir(lote, 'LIBERADO');
    await prod.despachar(pool, jq, pedido);

    const ca = await sesion('ca');
    const item = (await corr.corregibles(pool, ca, lote)).find((x) => x.id.startsWith('desunir:') && x.nombre.includes(tina));
    assert.ok(item, 'Calidad debe poder quitar la unión con la tina');
    await corr.corregir(pool, ca, { unidad: lote, item: item.id, antes: item.actual, valor: null, motivo: 'se unió la tina que no era' });
    assert.equal(await estado(lote), 'RETENIDO');
    await assert.rejects(() => decidir(lote, 'LIBERADO'), /no se sabe de qué tina salió/);
    await assert.rejects(() => prod.despachar(pool, jq, { ...pedido, remision: 'R-2' }), /no lo ha liberado|no se sabe/);
});

test('lo que se hubiera liberado sin tina antes de la regla tampoco se despacha', { skip: SALTAR }, async () => {
    const lote = await sinTina(), ca = await sesion('ca');
    const c = JSON.parse(fs.readFileSync(servidor.config, 'utf8'));
    const nombre = (await pool.query('SELECT current_database() AS d')).rows[0].d;
    assert.ok(c, 'hay configuración temporal');
    const admin = new (require('pg').Client)({ host: '127.0.0.1', port: servidor.puerto, user: 'postgres', password: servidor.claveAdmin, database: nombre });
    await admin.connect();
    try {                                                   // así quedó lo decidido con la versión anterior de la base
        await admin.query('ALTER TABLE mes.decision_calidad DISABLE TRIGGER regla_con_tina');
        await admin.query('INSERT INTO mes.decision_calidad (unidad, estado, motivo, persona) VALUES ($1, $2, $3, $4)', [lote, 'LIBERADO', 'antes de la regla', ca.persona]);
        await admin.query('ALTER TABLE mes.decision_calidad ENABLE TRIGGER regla_con_tina');
    } finally { await admin.end(); }
    assert.deepEqual((await calidad.detalle(pool, almacen, lote)).despacho, { puede: false, porque: 'no se sabe de qué tina salió' });
    const panel = await servicio.panelRastreo(pool, almacen, await sesion('jq'), lote);
    assert.equal(panel.despachables.find((x) => x.id === lote).porque, 'no se sabe de qué tina salió');
    await assert.rejects(async () => prod.despachar(pool, await sesion('jq'), { lote, cliente: 'Cadena', remision: 'R-3', piezas: 5 }), /no se sabe de qué tina salió/);
});

test('cada regla que retiene tiene su nombre, y cada motivo de producción su causa', () => {
    const codigos = [...new Set([...fs.readFileSync(path.join(RAIZ, 'src', 'reglas.js'), 'utf8').matchAll(/(?:regla: |anotar\(\w+, |\), )'(C-\d\d(?:-[A-Z]+)?)'/g)].map((m) => m[1]))].sort();
    assert.deepEqual(codigos, Object.keys(NOMBRE_REGLA).sort());
    assert.deepEqual(['Recepción: llegó a 9 °C', 'Pasteurización: retención de 10 s', 'Leche con más de 24 h en silo: LECHE-1', 'Leche de SILO-1 a 8 °C el 22/11 10:00 (máximo 6 °C)',
        'CAMARA-2 a 12 °C el 22/11 10:00 (de 2 a 6 °C)', 'Coagular y cortar: corte de 3 cm', 'Al corregir un dato: x', 'Corrección: se quitó que A venía de B', 'algo suelto'].map(causaAlProducir),
    ['Controles de la leche al recibirla', 'Pasteurización bajo el límite', 'Leche demasiado tiempo en silo', 'Silo caliente mientras guardaba la leche', 'Cámara fuera de temperatura',
        'Un paso de la receta fuera de sus condiciones', 'Al corregir un dato', 'Al corregir un dato', 'Otro motivo (está en la ficha)']);
});

test('el informe del mes llama bien a la regla y cuenta lo retenido al producir', { skip: SALTAR }, async () => {
    const mala = await tinaDeCampesino({ pasteurizacion_c: 65, hora: '2026-11-22T09:00' });
    assert.equal(mala.retenido, true);
    // cada retención cuenta en el mes en que quedó anotada: la de la tina, con la hora de la tina (noviembre); las de los
    // informes del SCADA, cuando el MES las tomó (hoy). Se miran los dos meses, que en noviembre son el mismo
    const esteMes = new Date().toLocaleDateString('en-CA', { timeZone: 'America/Bogota' }).slice(0, 7);
    const reglas = [];
    for (const mes of new Set(['2026-11', esteMes])) {
        reglas.push(...(await negocio.resumenMes(pool, almacen, { mes })).decisiones.retenciones_automaticas.reglas);
    }
    assert.match(reglas.find((x) => x.regla === 'C-02').nombre, /pedía un peso mínimo mayor/);
    assert.ok(reglas.every((x) => x.nombre && x.nombre !== x.regla), JSON.stringify(reglas));
    assert.ok(reglas.some((x) => x.regla === null && x.nombre === 'Pasteurización bajo el límite' && x.lotes >= 1), JSON.stringify(reglas));
});

test('lo que se anota ya pasó: una hora futura se rechaza', { skip: SALTAR }, async () => {
    const op = await sesion('op'), futuro = '2099-01-01T10:00';
    const no = /todavía no ha llegado/;
    await assert.rejects(() => prod.recibirLeche(pool, op, { ...LECHE, hora: futuro }), no);
    await assert.rejects(() => prod.registrarInsumo(pool, op, { material: 'CUAJO', cantidad: 1, lote_proveedor: 'P-2', vence: '2100-01-31', hora: futuro }), no);
    await assert.rejects(() => tinaDeCampesino({ hora: futuro }), no);
    const tina = (await tinaDeCampesino({ hora: '2026-11-22T10:00' })).id;
    await assert.rejects(() => prod.anotarPaso(pool, op, { lote: tina, paso: 'Verificar la tina', accion: 'iniciar', hora: futuro }), no);
    await assert.rejects(() => prod.anotarMuestra(pool, op, { lote: tina, ph: 5.2, elasticidad: 'SATISFACTORIA', hora: futuro }), no);
    await assert.rejects(() => prod.anotarQueso(pool, op, { lote: tina, kg: 60, humedad_pct: 55, hora: futuro }), no);
    await assert.rejects(() => prod.enlazarEmpaque(pool, op, { lote: tina, empacado: 'B-Q1-0233', hora: futuro }), no);
    await assert.rejects(async () => prod.despachar(pool, await sesion('jq'), { lote: 'B-Q1-0233', cliente: 'Cadena', remision: 'R-9', piezas: 1, hora: futuro }), no);
    await assert.rejects(async () => calidad.registrarVerificacion(pool, await sesion('ca'), { equipo: 'DETECTOR', resultado: 'CONFORME', hecha_en: futuro }), no);
});

test('el código del producto no se pierde: por la orden guardada, por el código al comienzo o por el nombre', { skip: SALTAR }, async () => {
    const nombre = (await pool.query(`SELECT nombre FROM mes.producto WHERE id = 'Q2'`)).rows[0].nombre;
    const r = await negocio.conCodigo(pool, [{ id: 'A', producto: nombre }, { id: 'B', producto: 'Q1 campesino 500 g' }, { id: 'C', producto: 'otro queso' }, { id: 'D', producto: null }]);
    assert.deepEqual(r.map((x) => x.codigo), ['Q2', 'Q1', null, null]);
    const informe = await negocio.resumenMes(pool, almacen, { mes: '2026-11' });
    informe.ordenes = [{ ...informe.ordenes[0], id: 'OP-PRUEBA', producto: nombre, codigo: 'Q2' }];
    const xml = require('../src/b2mml').desempenoDelMes(informe);
    assert.match(xml.slice(xml.indexOf('OP-PRUEBA')), /<MaterialDefinitionID>Q2<\/MaterialDefinitionID>/);
});
