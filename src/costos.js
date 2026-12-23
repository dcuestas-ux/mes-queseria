// Cuánto costó y cuánto vale cada lote (F-18, $-01). Es una ESTIMACIÓN de gestión: el costo contable es del ERP.
// Se cuesta el lote de tina, que es donde se sabe cuánta leche entró y cuánto queso salió; al lado, lo que se empacó
// de ese queso. Reglas:
//   · cada precio es el que regía cuando se abrió el lote, con su versión, si es supuesto y de dónde sale;
//   · lo que no se sabe sale como «no disponible» y se dice por qué: nunca cero;
//   · lo que el MES no puede repartir por lote (mano de obra, energía, sobrepeso) no se inventa: se dice que no está.
'use strict';
const { leer, todosLosLotes, ROLES_PESO } = require('./calidad');
const { historiaDeTarifas } = require('./tarifas');
const { enTransaccion, numero, texto, cual, Rechazo, comoRechazo } = require('./comun');

const ROL_PRECIOS = 'CO';
const MAX_LOTES = 40;                       // se muestran los más recientes, y se dice
const NOMBRE_PRECIO = {
    leche_planta: 'Leche en planta', precio_Q1: 'Venta a distribuidor · campesino', precio_Q2: 'Venta a distribuidor · doble crema',
    precio_Q3: 'Venta a distribuidor · mozzarella', insumos_empaque_Q1: 'Insumos y empaque · campesino',
    insumos_empaque_Q2: 'Insumos y empaque · doble crema', insumos_empaque_Q3: 'Insumos y empaque · mozzarella',
    empaque_fraccion_precio: 'Empaque como parte del precio (cálculos de peso)', descuento_otro_canal: 'Descuento al vender por otro canal',
    operario_anual: 'Costo anual de un operario', dias_operacion: 'Días de operación al año', crema_venta: 'Crema al 40 % a granel'
};
// el producto que no se vende a precio pleno
const SIN_PRECIO_PLENO = { DESTRUIDO: 'destruido', OTRO_DESTINO: 'a otro destino', REPROCESO: 'a reproceso' };

const hay = (x) => x !== null && x !== undefined && Number.isFinite(x);

/* La cuenta de un lote (función pura).
   d = { producto, peso_g, litros (null si falta alguno), kg (queso, o null), crema_kg (0 si no entró; null si falta anotar cuánta), reproceso,
         estandar: { litros_por_lote, piezas } (o con nulos),
         empacados: [{ id, buenas, rechazadas (null si no se cuentan), terminado, estado }],
         destinos: [{ valor_recuperado }] }
   precio(concepto) → { valor, version, calidad_dato, fuente } o null */
function cuentaDeLote(d, precio) {
    const usados = new Map();
    const p = (concepto) => {
        const f = precio(concepto);
        if (f) usados.set(concepto, { concepto, nombre: NOMBRE_PRECIO[concepto] || concepto, valor: f.valor, unidad: f.unidad, version: f.version, calidad_dato: f.calidad_dato, fuente: f.fuente });
        return f ? f.valor : null;
    };
    const linea = (concepto, cantidad, unidad, tarifa, de, porque) => {
        const unitario = cantidad === null ? null : p(tarifa);
        const valor = cantidad === null || unitario === null ? null : cantidad * unitario;
        return { concepto, cantidad, unidad, de, precio: unitario === null ? null : tarifa, valor, porque: valor === null ? porque || 'no hay precio para esto' : null };
    };

    // ── lo que costó ──
    const lineas = [
        linea('Leche', d.litros, 'L', 'leche_planta', 'litros anotados al abrir el lote', 'falta anotar cuántos litros de alguna leche'),
        linea('Insumos y empaque', d.kg, 'kg de queso', 'insumos_empaque_' + d.producto, 'el modelo financiero los da por kilo de queso', 'falta anotar cuánto queso salió')
    ];
    // la crema solo entra a algunas tinas; el modelo la cuenta aparte, a lo que se dejaría de vender
    const conCrema = d.crema_kg === null || d.crema_kg > 0;
    if (conCrema) lineas.push(linea('Crema', d.crema_kg, 'kg', 'crema_venta', 'crema anotada en la tina, a lo que se dejaría de vender', d.crema_kg === null ? 'falta anotar cuánta crema entró' : null));
    const completa = lineas.every((x) => x.valor !== null);
    const costo = completa ? lineas.reduce((s, x) => s + x.valor, 0) : null;

    // ── lo que no está en la cuenta: se dice, no se pone en cero ──
    const falta = [];
    if (d.reproceso) falta.push('Lo que entró como reproceso: no tiene precio');
    falta.push('Mano de obra y energía: el MES no sabe cuántas personas ni cuánta energía fueron de cada lote');
    falta.push('Queso regalado por sobrepeso: el peso llega por turno, no por lote (está en «Peso y plata» y en el informe del mes)');

    // ── frente al estándar de la receta ──
    const e = d.estandar || {};
    const kgStd = hay(d.litros) && e.litros_por_lote > 0 && e.piezas > 0 && d.peso_g > 0 ? d.litros * (e.piezas * d.peso_g / 1000) / e.litros_por_lote : null;
    const precioKg = p('precio_' + d.producto);
    const leche = p('leche_planta'), insumos = p('insumos_empaque_' + d.producto);
    // el estándar cambia solo el queso que sale: la crema es la misma que de verdad entró
    const crema = !conCrema ? 0 : d.crema_kg === null || p('crema_venta') === null ? null : d.crema_kg * p('crema_venta');
    const estandar = {
        kg: kgStd,
        diferencia_kg: kgStd !== null && hay(d.kg) ? d.kg - kgStd : null,
        diferencia_valor: kgStd !== null && hay(d.kg) && precioKg !== null ? (d.kg - kgStd) * precioKg : null,
        costo_por_kg: kgStd !== null && leche !== null && insumos !== null && crema !== null ? (d.litros * leche + crema) / kgStd + insumos : null,
        porque: kgStd !== null ? (hay(d.kg) ? null : 'falta anotar cuánto queso salió') : !(e.piezas > 0) ? 'la receta no dice cuántas piezas se esperan' : 'faltan los litros de la leche'
    };

    // ── lo que vale lo empacado ──
    const piezaVale = precioKg !== null && d.peso_g > 0 ? precioKg * d.peso_g / 1000 : null;
    const empacado = d.empacados.length ? {
        lotes: d.empacados.length,
        terminado: d.empacados.every((x) => x.terminado),
        buenas: d.empacados.some((x) => !hay(x.buenas)) ? null : d.empacados.reduce((s, x) => s + x.buenas, 0),
        rechazadas: d.empacados.some((x) => !hay(x.rechazadas)) ? null : d.empacados.reduce((s, x) => s + x.rechazadas, 0)
    } : null;
    const grupos = { vendible: [], esperando: [], perdido: [] };
    for (const x of d.empacados) {
        const grupo = SIN_PRECIO_PLENO[x.estado] ? 'perdido' : x.estado === 'LIBERADO' || x.estado === 'CONCESION' ? 'vendible' : 'esperando';
        grupos[grupo].push(x);
    }
    const valorDe = (lista) => {
        if (!lista.length) return { lotes: 0, piezas: 0, valor: 0 };
        const sabidas = lista.every((x) => hay(x.buenas));
        const piezas = sabidas ? lista.reduce((s, x) => s + x.buenas, 0) : null;
        return { lotes: lista.length, piezas, valor: piezas === null || piezaVale === null ? null : piezas * piezaVale };
    };
    const vale = empacado ? Object.fromEntries(Object.entries(grupos).map(([k, v]) => [k, valorDe(v)])) : null;
    if (vale) vale.perdido.porque = grupos.perdido.map((x) => `${x.id} ${SIN_PRECIO_PLENO[x.estado]}`);
    // con una concesión el precio puede ser otro y el MES no lo sabe
    const concesion = d.empacados.some((x) => x.estado === 'CONCESION');

    // ── lo que se perdió por rechazos ──
    const sinRecuperado = d.destinos.filter((x) => !hay(x.valor_recuperado)).length;
    const recuperado = d.destinos.reduce((s, x) => s + (hay(x.valor_recuperado) ? x.valor_recuperado : 0), 0);
    const rechazo = empacado ? {
        piezas: empacado.rechazadas,
        valor: empacado.rechazadas === null || piezaVale === null ? null : empacado.rechazadas * piezaVale,
        recuperado, destinos: d.destinos.length, sin_dato: sinRecuperado,
        porque: empacado.rechazadas === null ? 'de lo empacado en E17 no se cuentan las rechazadas' : null
    } : null;

    // el queso de la tina frente a lo que se contó empacado, por peso declarado. No se puede separar en sus causas
    let sinContar = null, noCuadra = false;
    if (empacado && empacado.terminado && hay(d.kg) && empacado.buenas !== null && d.peso_g > 0) {
        const contado = (empacado.buenas + (empacado.rechazadas || 0)) * d.peso_g / 1000;
        sinContar = d.kg - contado;
        noCuadra = contado > d.kg * 1.02;      // no se pueden empacar más kilos de los que salieron (2 % de margen de pesaje)
    }

    return {
        lineas, costo, costo_por_kg: costo !== null && d.kg > 0 ? costo / d.kg : null, falta,
        estandar, empacado, vale, rechazo, concesion, queso_sin_contar_kg: sinContar, no_cuadra: noCuadra,
        precios: [...usados.values()]
    };
}

const filas = async (pool, sql, args = []) => (await pool.query(sql, args)).rows;

// Los datos de los lotes de tina más recientes, listos para la cuenta
async function datosDeTinas(pool, almacen, limite = MAX_LOTES) {
    const tinas = await filas(pool, `SELECT u.id::text AS id, u.producto::text AS producto, q.nombre, q.peso_declarado_g::float8 AS peso_g, u.creada_en,
            u.origen::text AS origen, k.receta::text AS receta, k.version, r.litros_por_lote::float8 AS litros_por_lote, r.piezas_esperadas,
            (SELECT l.valor::float8 FROM mes.lectura_vigente l WHERE l.unidad = u.id AND l.variable = 'queso_obtenido' LIMIT 1) AS kg
        FROM mes.receta_control k JOIN mes.unidad u ON u.id = k.unidad JOIN mes.producto q ON q.id = u.producto
        JOIN mes.receta r ON r.id = k.receta AND r.version = k.version
        ORDER BY u.creada_en DESC, u.id DESC LIMIT $1`, [limite]);
    const ids = tinas.map((t) => t.id);
    const entradas = await filas(pool, `SELECT g.hacia::text AS tina, x.tipo, x.material::text AS material, g.cantidad::float8 AS cantidad
        FROM mes.genealogia_vigente g JOIN mes.unidad x ON x.id = g.desde WHERE g.hacia::text = ANY($1)`, [ids]);
    const salidas = await filas(pool, `SELECT g.desde::text AS tina, u.id::text AS id, u.cantidad::float8 AS cantidad, e.estado
        FROM mes.genealogia_vigente g JOIN mes.unidad u ON u.id = g.hacia LEFT JOIN mes.estado_calidad e ON e.unidad = u.id
        WHERE g.desde::text = ANY($1) AND u.tipo = 'LOTE_PRODUCTO' ORDER BY u.id`, [ids]);
    const destinos = await filas(pool, `SELECT unidad::text AS unidad, valor_recuperado::float8 AS valor_recuperado FROM mes.disposicion
        WHERE unidad::text = ANY($1)`, [[...ids, ...salidas.map((s) => s.id)]]);
    const { p } = await leer(pool, almacen);
    const delScada = new Map(todosLosLotes(p).map((l) => [l.id, l]));
    return tinas.map((t) => {
        const entro = entradas.filter((x) => x.tina === t.id);
        const lecheEntro = entro.filter((x) => x.material === 'LECHE');
        const empacados = salidas.filter((s) => s.tina === t.id).map((s) => {
            const l = delScada.get(s.id);
            // lo que contó el SCADA; la mozzarella no pasa por él: sus piezas buenas son las anotadas en E17
            return l ? { id: s.id, buenas: l.buenas, rechazadas: l.rechazadas, terminado: l.buenas + l.rechazadas > 0 && !!(l.fin || l.orden.final), estado: s.estado }
                : { id: s.id, buenas: s.cantidad, rechazadas: null, terminado: s.cantidad !== null, estado: s.estado };
        });
        const mios = new Set([t.id, ...empacados.map((x) => x.id)]);
        return {
            id: t.id, producto: t.producto, nombre: t.nombre, peso_g: t.peso_g, abierta: t.creada_en, origen: t.origen, receta: `${t.receta} v${t.version}`,
            litros: lecheEntro.length && lecheEntro.every((x) => hay(x.cantidad)) ? lecheEntro.reduce((s, x) => s + x.cantidad, 0) : null,
            kg: t.kg, crema_kg: entro.filter((x) => x.material === 'CREMA').every((x) => hay(x.cantidad)) ? entro.filter((x) => x.material === 'CREMA').reduce((s, x) => s + x.cantidad, 0) : null,
            reproceso: entro.some((x) => x.tipo !== 'PARTIDA'),
            estandar: { litros_por_lote: t.litros_por_lote, piezas: t.piezas_esperadas },
            empacados, destinos: destinos.filter((x) => mios.has(x.unidad))
        };
    });
}

const veCostos = (sesion) => sesion.roles.some((r) => ROLES_PESO.includes(r));
const ponePrecios = (sesion) => sesion.roles.includes(ROL_PRECIOS);

async function panelCostos(pool, almacen, sesion, { lote = null } = {}) {
    if (!veCostos(sesion)) throw new Rechazo('Tu rol no ve los costos');
    const historia = await historiaDeTarifas(pool);
    const tinas = await datosDeTinas(pool, almacen);
    const lotes = tinas.map((d) => {
        const c = cuentaDeLote(d, (concepto) => historia.fila(concepto, d.abierta));
        return { id: d.id, producto: d.producto, nombre: d.nombre, abierta: d.abierta, origen: d.origen, receta: d.receta, litros: d.litros, kg: d.kg, cuenta: c };
    });
    // lo que el SCADA contó y no está unido a ningún lote de tina: de eso no se puede saber el costo
    const sinTina = (await filas(pool, `SELECT count(*)::int AS n FROM mes.unidad u WHERE u.tipo = 'LOTE_PRODUCTO'
        AND NOT EXISTS (SELECT 1 FROM mes.genealogia_vigente g JOIN mes.receta_control k ON k.unidad = g.desde WHERE g.hacia = u.id)`))[0].n;
    const actuales = historia.conceptos.map((c) => ({ ...historia.fila(c), nombre: NOMBRE_PRECIO[c] || c, anteriores: historia.filas.filter((f) => f.concepto === c).length - 1 }))
        .sort((a, b) => a.nombre.localeCompare(b.nombre, 'es'));
    return {
        lotes: lotes.map(({ cuenta, ...x }) => ({ ...x, costo: cuenta.costo, costo_por_kg: cuenta.costo_por_kg, estandar_por_kg: cuenta.estandar.costo_por_kg,
            empacado: cuenta.empacado, no_cuadra: cuenta.no_cuadra })),
        detalle: lote ? lotes.find((x) => x.id === lote) || null : null,
        sin_tina: sinTina, solo_recientes: tinas.length === MAX_LOTES ? MAX_LOTES : null, precios: actuales, pone_precios: ponePrecios(sesion)
    };
}

// Un precio nuevo: se agrega, no reemplaza. La fecha y la versión las pone la base
async function registrarPrecio(pool, sesion, d) {
    if (!ponePrecios(sesion)) throw new Rechazo('Los precios los registra Costos');
    const historia = await historiaDeTarifas(pool);
    const concepto = cual(d.concepto, historia.conceptos, 'Escoge qué precio cambió');
    const antes = historia.fila(concepto);
    const fraccion = antes.unidad.startsWith('fracción');
    const valor = numero(d.valor, 0.0001, fraccion ? 0.9999 : 1e12, NOMBRE_PRECIO[concepto] || concepto);
    const calidad = cual(d.calidad_dato, ['MEDIDA', 'ESTANDAR', 'SUPUESTA'], 'Escoge si es un dato medido, estándar o supuesto');
    const fuente = texto(d.fuente, 'de dónde sale', 200);
    if (fuente.length < 5) throw new Rechazo('Di de dónde sale ese precio (al menos 5 letras)');
    if (valor === antes.valor && calidad === antes.calidad_dato && fuente === antes.fuente) throw new Rechazo('Ese ya es el precio de hoy');
    try {
        await enTransaccion(pool, (c) => c.query(`INSERT INTO mes.tarifa (concepto, version, valor, unidad, calidad_dato, fuente, persona)
            VALUES ($1, $2, $3, $4, $5, $6, $7)`, [concepto, antes.version + 1, valor, antes.unidad, calidad, fuente, sesion.persona]));
    } catch (e) { throw comoRechazo(e); }
    return { nombre: NOMBRE_PRECIO[concepto] || concepto };
}

module.exports = { cuentaDeLote, datosDeTinas, panelCostos, registrarPrecio, veCostos, NOMBRE_PRECIO };
