// El costo por lote y los precios con historia (F-18). Todos los precios y registros de aquí son SUPUESTOS o simulados.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { cuentaDeLote } = require('../src/costos');

const PRECIOS = { leche_planta: 1980, precio_Q1: 19500, precio_Q2: 22000, precio_Q3: 24000, insumos_empaque_Q1: 750, insumos_empaque_Q2: 900, insumos_empaque_Q3: 800, crema_venta: 9000 };
const precio = (c) => (PRECIOS[c] === undefined ? null : { valor: PRECIOS[c], version: 1, unidad: '$/kg', calidad_dato: 'SUPUESTA', fuente: 'Modelo financiero del caso (Git)' });
// el lote de referencia del diseño (4.3): 4.500 L, 549 kg, 1.098 piezas
const LOTE = { producto: 'Q1', peso_g: 500, litros: 4500, kg: 549, crema_kg: 0, reproceso: false, estandar: { litros_por_lote: 4500, piezas: 1098 },
    empacados: [{ id: 'B-1', buenas: 1098, rechazadas: 0, terminado: true, estado: 'LIBERADO' }], destinos: [] };
const cuenta = (extra = {}, p = precio) => cuentaDeLote({ ...LOTE, ...extra }, p);

test('el lote de referencia da las cifras que el diseño calculaba aparte: unos $9,3 M de costo y $10,7 M de queso', () => {
    const c = cuenta();
    assert.deepEqual(c.lineas.map((x) => [x.concepto, x.cantidad, x.valor]), [['Leche', 4500, 8910000], ['Insumos y empaque', 549, 411750]]);
    assert.equal(c.costo, 9321750);
    assert.equal(Math.round(c.costo_por_kg), 16980);
    assert.deepEqual([c.vale.vendible.piezas, c.vale.vendible.valor], [1098, 10705500]);
    assert.deepEqual([c.estandar.kg, c.estandar.diferencia_kg, c.queso_sin_contar_kg, c.no_cuadra], [549, 0, 0, false]);
    assert.equal(Math.round(c.estandar.costo_por_kg), 16980);
    assert.ok(c.precios.every((x) => x.version === 1 && x.calidad_dato === 'SUPUESTA' && x.fuente), 'cada cifra dice de qué precio salió');
});

test('lo que no se sabe sale como no disponible, nunca como cero', () => {
    const sinQueso = cuenta({ kg: null });
    assert.deepEqual([sinQueso.lineas[1].valor, sinQueso.costo, sinQueso.costo_por_kg, sinQueso.estandar.diferencia_kg], [null, null, null, null]);
    assert.match(sinQueso.lineas[1].porque, /cuánto queso salió/);
    assert.equal(sinQueso.lineas[0].valor, 8910000, 'lo que sí se sabe se muestra');
    const sinLitros = cuenta({ litros: null });
    assert.deepEqual([sinLitros.lineas[0].valor, sinLitros.costo, sinLitros.estandar.kg], [null, null, null]);
    const sinPrecio = cuenta({}, (c) => (c === 'leche_planta' ? null : precio(c)));
    assert.deepEqual([sinPrecio.costo, sinPrecio.lineas[0].porque], [null, 'falta anotar cuántos litros de alguna leche']);
    assert.match(cuenta({ estandar: { litros_por_lote: 1500, piezas: null } }).estandar.porque, /no dice cuántas piezas/);
    const vacio = cuenta({ empacados: [] });
    assert.deepEqual([vacio.empacado, vacio.vale, vacio.rechazo], [null, null, null]);
    const e17 = cuenta({ empacados: [{ id: 'M-1', buenas: 60, rechazadas: null, terminado: true, estado: 'PENDIENTE' }] });
    assert.deepEqual([e17.rechazo.piezas, e17.rechazo.valor, e17.empacado.rechazadas], [null, null, null]);
});

test('lo que el MES no puede repartir por lote se dice', () => {
    const c = cuenta();
    assert.ok(c.falta.some((x) => /Mano de obra y energía/.test(x)) && c.falta.some((x) => /sobrepeso/.test(x)));
    assert.ok(cuenta({ reproceso: true }).falta.some((x) => /reproceso/.test(x)));
});

test('la crema entra al costo a lo que se dejaría de vender; si falta cuánta entró o su precio, el total no se inventa', () => {
    assert.equal(cuenta().lineas.length, 2, 'sin crema no hay renglón de crema');
    const q2 = cuenta({ producto: 'Q2', crema_kg: 30.5 });
    assert.deepEqual(q2.lineas.map((x) => [x.concepto, x.cantidad, x.valor]), [['Leche', 4500, 8910000], ['Insumos y empaque', 549, 494100], ['Crema', 30.5, 274500]]);
    assert.equal(q2.costo, 8910000 + 494100 + 274500);
    // el estándar compara solo el queso que salió: lleva la misma crema, así que con el queso esperado cuesta igual
    assert.equal(Math.round(q2.estandar.costo_por_kg), Math.round(q2.costo_por_kg));
    const sinCuanta = cuenta({ producto: 'Q2', crema_kg: null });
    assert.deepEqual([sinCuanta.lineas[2].valor, sinCuanta.costo, sinCuanta.estandar.costo_por_kg], [null, null, null]);
    assert.match(sinCuanta.lineas[2].porque, /cuánta crema/);
    const sinPrecio = cuenta({ producto: 'Q2', crema_kg: 30.5 }, (x) => (x === 'crema_venta' ? null : precio(x)));
    assert.deepEqual([sinPrecio.costo, sinPrecio.lineas[2].porque], [null, 'no hay precio para esto']);
});

test('según de dónde salgan los precios, la cifra se llama distinto', () => {
    const { comoSonLosPrecios } = require('../src/tarifas');
    const de = (...clases) => comoSonLosPrecios(clases.map((calidad_dato) => ({ calidad_dato })));
    assert.deepEqual([de('ESTANDAR', 'MEDIDA'), de('SUPUESTA', 'SUPUESTA'), de('ESTANDAR', 'SUPUESTA')],
        ['con los precios del negocio', 'con precios supuestos', 'con precios en parte supuestos']);
});

test('lo empacado se separa según Calidad; lo recuperado de los rechazos no se supone', () => {
    const c = cuenta({ empacados: [
        { id: 'A', buenas: 500, rechazadas: 20, terminado: true, estado: 'LIBERADO' }, { id: 'B', buenas: 300, rechazadas: 5, terminado: false, estado: 'RETENIDO' },
        { id: 'C', buenas: 100, rechazadas: 0, terminado: true, estado: 'DESTRUIDO' }, { id: 'D', buenas: 50, rechazadas: 0, terminado: true, estado: 'CONCESION' }],
    destinos: [{ valor_recuperado: 40000 }, { valor_recuperado: null }] });
    assert.deepEqual([c.vale.vendible.piezas, c.vale.esperando.piezas, c.vale.perdido.piezas, c.vale.perdido.porque], [550, 300, 100, ['C destruido']]);
    assert.equal(c.vale.perdido.valor, 100 * 9750);
    assert.deepEqual([c.rechazo.piezas, c.rechazo.valor, c.rechazo.recuperado, c.rechazo.sin_dato, c.concesion], [25, 25 * 9750, 40000, 1, true]);
    assert.deepEqual([c.empacado.terminado, c.queso_sin_contar_kg], [false, null], 'mientras se empaca no se compara con el queso');
});

test('si se contaron más kilos empacados que el queso que salió, se dice que no cuadra', () => {
    assert.equal(cuenta({ empacados: [{ id: 'A', buenas: 1200, rechazadas: 0, terminado: true, estado: 'PENDIENTE' }] }).no_cuadra, true);
    assert.equal(cuenta({ empacados: [{ id: 'A', buenas: 1090, rechazadas: 4, terminado: true, estado: 'PENDIENTE' }] }).no_cuadra, false);
});

// ───────── con la base ─────────
let servidor, pool, almacen;
const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, x.nombre, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id, x.nombre', [usuario + '.prueba']);
    return { persona: r.rows[0].id, nombre: r.rows[0].nombre, roles: r.rows[0].roles };
};

test.before(async () => {
    if (SALTAR) return;
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    pool = await require('../src/conexion').conectar('pruebas', servidor.config);
    const { crearAlmacenPg } = require('../src/almacen_pg');
    const { importar } = require('../src/importador');
    almacen = crearAlmacenPg(pool);
    const base = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
    for (const d of fs.readdirSync(base)) {
        for (const f of fs.readdirSync(path.join(base, d))) await importar(almacen, fs.readFileSync(path.join(base, d, f), 'utf8'), { simulado: true });
    }
    await require('../src/calidad').sincronizarLotes(pool, almacen);
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

test('un precio nuevo no cambia nada de lo de antes: ni el costo del lote, ni el informe del mes, ni el sobrepeso de cada turno', { skip: SALTAR }, async () => {
    const { panelCostos, registrarPrecio } = require('../src/costos');
    const { simular } = require('../src/servicio_produccion');
    const { resumenMes } = require('../src/mes_negocio');
    const { panelPeso } = require('../src/calidad');
    const jq = await sesion('jq'), co = await sesion('co');
    await simular(pool, almacen, jq, 'pruebas', 'B-Q1-0233');
    const mirar = async () => {
        const antes = await panelCostos(pool, almacen, co);
        const lote = (await panelCostos(pool, almacen, co, { lote: antes.lotes[0].id })).detalle;
        const mes = await resumenMes(pool, almacen, { mes: '2026-11', vePlata: true });
        const peso = await panelPeso(pool, almacen, {});
        return { lote: [lote.id, lote.cuenta.costo, lote.cuenta.vale.esperando.valor], perdidas: mes.perdidas, sobrepeso: peso.turnos.map((t) => t.sobrepeso), hoy: peso.entrada.precio_kg };
    };
    const antes = await mirar();
    assert.equal(antes.lote[1], 4500 * 1980 + 549 * 750);
    assert.ok(antes.perdidas.rechazos.valor > 0 && antes.perdidas.sobrepeso.maximo > 0);

    for (const [concepto, valor] of [['leche_planta', 2500], ['precio_Q1', 30000], ['insumos_empaque_Q1', 1000]]) {
        await registrarPrecio(pool, co, { concepto, valor, calidad_dato: 'MEDIDA', fuente: 'Factura de prueba' });
    }
    const despues = await mirar();
    assert.deepEqual(despues.lote, antes.lote);
    assert.deepEqual(despues.perdidas, antes.perdidas);
    assert.deepEqual(despues.sobrepeso, antes.sobrepeso);
    assert.equal(despues.hoy, 30000, 'el simulador, que calcula hacia adelante, sí usa el precio de hoy');

    // la historia dice qué regía en cada fecha
    const h = await require('../src/tarifas').historiaDeTarifas(pool);
    assert.equal(h.fila('leche_planta', new Date()).valor, 2500);
    assert.equal(h.fila('leche_planta', '2026-11-01T00:00:00Z').valor, 1980);

    // una mozzarella simulada se abre con hora de hace casi un día, antes del precio nuevo: sigue con el de entonces
    const vieja = await require('../src/simular_aguas_arriba').simularLote(pool, { producto: 'Q3' });
    const q3 = (await panelCostos(pool, almacen, co, { lote: vieja.tina })).detalle;
    assert.equal(q3.cuenta.precios.find((x) => x.concepto === 'leche_planta').valor, 1980);
    assert.equal(q3.cuenta.estandar.porque, 'la receta no dice cuántas piezas se esperan');
    assert.equal(q3.cuenta.rechazo.piezas, null);

    // un lote abierto DESPUÉS del precio nuevo sí lo usa
    const produccion = require('../src/produccion');
    const op = await sesion('op'), ca = await sesion('ca');
    const leche = await produccion.recibirLeche(pool, op, { ruta: 'Ruta de prueba', litros: 1000, temperatura_c: 4, acidez_pct: 0.15, densidad: 1.031, grasa_pct: 3.5,
        proteina_pct: 3.2, alcohol: 'ESTABLE', antibioticos: 'NEGATIVO', adulteracion: 'NEGATIVO' });
    const version = (await pool.query(`SELECT max(version) AS v FROM mes.receta WHERE id = 'RM-Q1' AND estado = 'aprobada'`)).rows[0].v;
    const pide = (await pool.query(`SELECT material::text AS m FROM mes.receta_ingrediente WHERE receta = 'RM-Q1' AND version = $1 AND momento = 'INICIO'`, [version])).rows;
    assert.ok(ca && pide.length, 'la receta del campesino quedó aprobada al simular');
    const insumos = [];
    for (const x of pide) insumos.push({ id: (await produccion.registrarInsumo(pool, op, { material: x.m, cantidad: 50, lote_proveedor: 'P-' + x.m, vence: '2027-12-31' })).id, cantidad: 1 });
    const tina = await produccion.abrirLoteTina(pool, jq, { producto: 'Q1', leches: [{ id: leche.id, litros: 900 }], insumos, pasteurizacion_c: 73, pasteurizacion_s: 16 });
    const nueva = (await panelCostos(pool, almacen, co, { lote: tina.id })).detalle;
    assert.equal(nueva.cuenta.lineas[0].valor, 900 * 2500);
    assert.deepEqual(nueva.cuenta.precios.filter((x) => x.concepto === 'leche_planta').map((x) => [x.valor, x.version, x.calidad_dato]), [[2500, 2, 'MEDIDA']]);
    assert.deepEqual([nueva.cuenta.costo, nueva.cuenta.lineas[1].porque], [null, 'falta anotar cuánto queso salió']);
});

test('los precios los registra Costos, con fecha y versión de la base: nadie mete uno con fecha atrasada', { skip: SALTAR }, async () => {
    const { registrarPrecio, panelCostos } = require('../src/costos');
    const co = await sesion('co'), jq = await sesion('jq'), op = await sesion('op');
    const bien = { concepto: 'precio_Q2', valor: 23000, calidad_dato: 'ESTANDAR', fuente: 'Lista de precios de prueba' };
    await assert.rejects(registrarPrecio(pool, jq, bien), /los registra Costos/i);
    await assert.rejects(panelCostos(pool, almacen, op), /no ve los costos/);
    for (const [mal, texto] of [[{ concepto: 'otro' }, /Escoge qué precio/], [{ valor: 0 }, /debe estar entre/], [{ valor: 'mil' }, /debe estar entre/],
        [{ concepto: 'descuento_otro_canal', valor: 1.5 }, /debe estar entre/], [{ calidad_dato: 'X' }, /medido/], [{ fuente: 'x' }, /de dónde sale/i]]) {
        await assert.rejects(registrarPrecio(pool, co, { ...bien, ...mal }), texto, JSON.stringify(mal));
    }
    await registrarPrecio(pool, co, bien);
    await assert.rejects(registrarPrecio(pool, co, bien), /ya es el precio de hoy/);

    // directo a la base, con el usuario del MES
    const meter = (persona, version = 99, valor = 1) => pool.query(`INSERT INTO mes.tarifa (concepto, version, valor, unidad, calidad_dato, fuente, registrada, persona)
        VALUES ('precio_Q2', $1, $2, 'otra cosa', 'MEDIDA', 'intento directo', '2020-01-01', $3) RETURNING version, unidad, registrada`, [version, valor, persona]);
    await assert.rejects(meter(null), /los registra Costos/i);
    await assert.rejects(meter(jq.persona), /los registra Costos/i);
    await assert.rejects(meter(co.persona, 99, -5), /no es posible/);
    const r = (await meter(co.persona)).rows[0];
    assert.deepEqual([r.version, r.unidad], [3, '$/kg'], 'la versión y la unidad las pone la base');
    assert.ok(Date.now() - r.registrada.getTime() < 60000, 'la fecha atrasada no se acepta: queda la de ahora');
    for (const sql of ['DELETE FROM mes.tarifa', 'UPDATE mes.tarifa SET valor = 1']) await assert.rejects(pool.query(sql), /permiso|permission|historia|no se/i, sql);
});

test('desde la pantalla: la plata solo la ve quien puede, y el precio nuevo sale a nombre de quien entró', { skip: SALTAR }, async () => {
    const { crearPantalla } = require('../src/pantalla');
    const { guardar } = require('../scripts/usuarios');
    const usuarios = path.join(servidor.tmp, 'usuarios-costos.local.json');
    const clave = 'prueba-' + require('crypto').randomBytes(6).toString('hex');
    guardar(['op.prueba', 'jq.prueba', 'co.prueba'], clave, usuarios);
    const pantalla = crearPantalla({ entorno: 'pruebas', config: servidor.config, usuarios });
    const datos = { concepto: 'operario_anual', valor: 37000000, calidad_dato: 'ESTANDAR', fuente: 'Nómina de prueba' };
    try {
        assert.equal((await pantalla.atender('x', { accion: 'costos' })).costos, null, 'sin entrar no se entrega nada');
        await pantalla.atender('o', { accion: 'entrar', usuario: 'op.prueba', clave });
        for (const pedido of [{ accion: 'costos' }, { accion: 'precio_nuevo', datos }, { accion: 'refrescar', vista: 'costos' }]) {
            const r = await pantalla.atender('o', pedido);
            assert.deepEqual([r.costos, r.aviso.texto], [null, 'Tu rol no ve los costos'], pedido.accion);
        }
        await pantalla.atender('j', { accion: 'entrar', usuario: 'jq.prueba', clave });
        const jefe = await pantalla.atender('j', { accion: 'precio_nuevo', datos, vista: 'costos' });
        assert.deepEqual([jefe.aviso.bien, jefe.costos.pone_precios], [false, false]);
        const lista = await pantalla.atender('j', { accion: 'costos' });
        const conDetalle = await pantalla.atender('j', { accion: 'costos', costo_lote: lista.costos.lotes[0].id });
        assert.equal(conDetalle.costos.detalle.id, lista.costos.lotes[0].id);
        await pantalla.atender('c', { accion: 'entrar', usuario: 'co.prueba', clave });
        const costos = await pantalla.atender('c', { accion: 'precio_nuevo', datos, vista: 'costos' });
        assert.equal(costos.aviso.bien, true, costos.aviso.texto);
        const suyo = costos.costos.precios.find((x) => x.concepto === 'operario_anual');
        assert.deepEqual([suyo.valor, suyo.persona, suyo.anteriores], [37000000, 'Costos de prueba', 1]);
    } finally { await pantalla.cerrar(); }
});

test('en el doble crema, la crema que entró a la tina se cuesta con su precio', { skip: SALTAR }, async () => {
    const { simular } = require('../src/servicio_produccion');
    const { panelCostos } = require('../src/costos');
    const co = await sesion('co');
    await simular(pool, almacen, await sesion('jq'), 'pruebas', 'B-Q2-0112');
    const lista = (await panelCostos(pool, almacen, co)).lotes.filter((x) => x.producto === 'Q2');
    assert.ok(lista.length, 'quedó una tina de doble crema');
    const d = (await panelCostos(pool, almacen, co, { lote: lista[0].id })).detalle.cuenta;
    const crema = d.lineas.find((x) => x.concepto === 'Crema');
    assert.ok(crema && crema.cantidad > 0, JSON.stringify(d.lineas));
    assert.equal(crema.valor, crema.cantidad * 9000);
    assert.equal(d.costo, d.lineas.reduce((s, x) => s + x.valor, 0));
});
