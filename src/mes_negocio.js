// El informe del mes: lo que pasó en la planta TRADUCIDO a lo que necesita el negocio. No es el informe del SCADA
// repetido: junta los turnos en días y los días en el mes, cuenta las decisiones que se tomaron con esos datos, estima
// lo que se perdió en plata y dice qué tendría que hacer el ERP (el MES no lo hace).
// Reglas: nunca se promedian porcentajes (se suman piezas y tiempos); lo que no se sabe sale como «sin dato», no como
// cero; toda cifra en plata es una estimación de gestión, y dice si sus precios son supuestos: el costo contable es del ERP.
'use strict';
const { leer, pesoPorTurno } = require('./calidad');
const { historiaDeTarifas, comoSonLosPrecios } = require('./tarifas');
const { indicadoresDe, causasDe, union } = require('./hoy');
const { causasAnotadas } = require('./informes');
const { listaAvisos } = require('./avisos');
const { productoDe, NOMBRE_REGLA, causaAlProducir } = require('./reglas');
const { suero } = require('./rendimiento');
const { diaDePlanta, parametros: leerParametros } = require('./comun');

const NOMBRE_ESTADO = { LIBERADO: 'liberado', CONCESION: 'liberado', RETENIDO: 'retenido', PENDIENTE: 'pendiente', REPROCESO: 'reproceso', OTRO_DESTINO: 'otro destino', DESTRUIDO: 'destruido' };
// lo retenido por el MES al producir, almacenar o corregir, agrupado por causa (las reglas del SCADA van aparte)
async function otrasCausas(pool, desde, hasta) {
    const lista = await filas(pool, `SELECT unidad::text AS unidad, motivo FROM mes.decision_calidad
        WHERE automatica AND estado = 'RETENIDO' AND motivo NOT LIKE 'Retención automática (%' AND en >= $1 AND en < $2 ORDER BY num`, [desde, hasta]);
    const grupos = new Map();
    for (const x of lista) {
        const nombre = causaAlProducir(x.motivo);
        const g = grupos.get(nombre) || { veces: 0, unidades: new Set() };
        g.veces++;
        g.unidades.add(x.unidad);
        grupos.set(nombre, g);
    }
    return [...grupos].sort((a, b) => a[0].localeCompare(b[0], 'es')).map(([nombre, g]) => ({ regla: null, nombre, veces: g.veces, lotes: g.unidades.size }));
}

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const suma = (lista, f = (x) => x) => lista.reduce((s, x) => s + (f(x) || 0), 0);
const sumaONada = (lista, f) => { const v = lista.map(f).filter((x) => x !== null && x !== undefined); return v.length ? suma(v) : null; };
const mediana = (lista) => {
    if (!lista.length) return null;
    const o = [...lista].sort((a, b) => a - b), m = Math.floor(o.length / 2);
    return o.length % 2 ? o[m] : (o[m - 1] + o[m]) / 2;
};
const horasEntre = (a, b) => Math.max(0, (new Date(b) - new Date(a)) / 3600000);
const filas = async (pool, sql, args = []) => (await pool.query(sql, args)).rows;

// ───────── el calendario, en hora de planta ─────────
const mesValido = (x) => typeof x === 'string' && /^20\d\d-(0[1-9]|1[0-2])$/.test(x);
function limites(mes) {
    const [a, m] = mes.split('-').map(Number);
    const siguiente = m === 12 ? `${a + 1}-01` : `${a}-${String(m + 1).padStart(2, '0')}`;
    return { desde: new Date(`${mes}-01T00:00:00-05:00`), hasta: new Date(`${siguiente}-01T00:00:00-05:00`) };
}
const diasDelMes = (mes) => { const [a, m] = mes.split('-').map(Number); return new Date(Date.UTC(a, m, 0)).getUTCDate(); };
const esDomingo = (dia) => new Date(dia + 'T12:00:00Z').getUTCDay() === 0;
// los días de lunes a sábado del mes, hasta hoy si el mes está en curso
function diasHabiles(mes, hoy) {
    const r = [];
    for (let d = 1; d <= diasDelMes(mes); d++) {
        const dia = `${mes}-${String(d).padStart(2, '0')}`;
        if (dia <= hoy && !esDomingo(dia)) r.push(dia);
    }
    return r;
}

// ───────── la producción: de turnos a días y de días a mes ─────────
const segundosParado = (paros) => union(paros.map((p) => [Date.parse(p.desde), Date.parse(p.desde) + p.duracion_s * 1000]).filter(([a, b]) => Number.isFinite(a) && b > a));

function produccionDe(turnos, paros) {
    const dias = [...new Set(turnos.map((t) => t.dia))].sort().map((dia) => {
        const del = turnos.filter((t) => t.dia === dia);
        const ids = new Set(del.map((t) => t.r.id));
        return { dia, ...indicadoresDe(del.map((t) => t.r)), paro_s: segundosParado(paros.filter((p) => ids.has(p.turno))) };
    });
    const conOee = dias.filter((d) => d.oee !== null);
    const porOee = [...conOee].sort((a, b) => b.oee - a.oee);
    const tipico = (f) => { const v = dias.map(f).filter((x) => x !== null); return v.length ? suma(v) / v.length : null; };
    return {
        mes: { ...indicadoresDe(turnos.map((t) => t.r)), paro_s: suma(dias, (d) => d.paro_s) },
        dias,
        // «un día típico»: el promedio por día de lo que se cuenta. El OEE típico NO se promedia: es el del mes
        dia_tipico: dias.length ? { dias: dias.length, buenas: tipico((d) => d.buenas), rechazadas: tipico((d) => d.rechazadas), paro_s: tipico((d) => d.paro_s) } : null,
        mejor: porOee.length > 1 ? { dia: porOee[0].dia, oee: porOee[0].oee } : null,
        peor: porOee.length > 1 ? { dia: porOee[porOee.length - 1].dia, oee: porOee[porOee.length - 1].oee } : null
    };
}

function coberturaDe(mes, hoy, todos, p) {
    const validos = todos.filter((t) => t.r.datos_de_ensayo !== true);
    const habiles = diasHabiles(mes, hoy);
    const esperados = p.turnos_por_dia ? habiles.length * p.turnos_por_dia : null;
    const enHabiles = validos.filter((t) => habiles.includes(t.dia));
    const maximo = p.turno_max_h ? p.turno_max_h * 3600 + 60 : null;
    const largos = maximo === null ? [] : validos.filter((t) => (Date.parse(t.r.fin) - Date.parse(t.r.inicio)) / 1000 > maximo);
    const porDia = new Map();
    for (const t of enHabiles) porDia.set(t.dia, (porDia.get(t.dia) || 0) + 1);
    return {
        turnos: validos.length, ensayo: todos.length - validos.length,
        esperados, turnos_por_dia: p.turnos_por_dia || null, dias_habiles: habiles.length, turno_max_h: p.turno_max_h || null,
        // por día hábil no se cuentan más turnos que los esperados: un día con turnos cortos de más no tapa otro vacío
        cubiertos: p.turnos_por_dia ? suma([...porDia.values()], (n) => Math.min(n, p.turnos_por_dia)) : null,
        dias_sin_informe: habiles.filter((d) => !validos.some((t) => t.dia === d)).length,
        provisionales: validos.filter((t) => t.r.datos_turno_completos === false).length,
        sin_aprobar: validos.filter((t) => !t.aprobado_en).length,
        largos: largos.map((t) => ({ id: t.r.id, horas: (Date.parse(t.r.fin) - Date.parse(t.r.inicio)) / 3600000 })),
        en_curso: habiles.length > 0 && hoy.startsWith(mes)
    };
}

// ───────── órdenes ─────────
function ordenesDe(proyeccion, idsDelMes, desde, hasta) {
    const turnos = proyeccion.turnos.filter((t) => idsDelMes.has(t.id));
    const enElMes = new Set(turnos.flatMap((t) => t.participacion.map((x) => x.orden)));
    for (const o of proyeccion.ordenes) {
        const c = o.cierre ? Date.parse(o.cierre) : NaN;
        if (c >= desde.getTime() && c < hasta.getTime()) enElMes.add(o.id);
    }
    return proyeccion.ordenes.filter((o) => enElMes.has(o.id)).map((o) => {
        // al negocio le sirven las piezas buenas. Desde el 28-nov el SCADA completa con buenas; antes, al PROCESAR la meta
        const faltan = num(o.meta_piezas) !== null && num(o.buenas) !== null ? Math.max(0, o.meta_piezas - o.buenas) : null;
        // una orden reemplazada o retirada se cambió por otra o se quitó: no se cuenta como incumplida
        const anulada = o.estado === 'REEMPLAZADA' || o.estado === 'RETIRADA';
        return {
            id: o.id, producto: o.producto, estado: o.estado, cerrada: o.final, anulada, a_tiempo: o.a_tiempo,
            meta: num(o.meta_piezas), buenas: num(o.buenas), rechazadas: num(o.rechazadas), faltan: anulada ? null : faltan,
            cumplida: o.final && !anulada && faltan !== null ? faltan === 0 : null
        };
    });
}

// ───────── lo que se puede vender ─────────
const SQL_LOTES = `SELECT u.id::text AS id, u.producto::text AS producto, coalesce(q.nombre, 'Producto sin identificar') AS nombre,
        q.peso_declarado_g::float8 AS peso_g, u.cantidad::float8 AS piezas, u.vence::text AS vence, e.estado, mes.impedimento_propio(u.id::text) AS impedimento, u.origen::text AS origen,
        coalesce(u.vence < (now() AT TIME ZONE 'America/Bogota')::date, false) AS vencido, u.creada_en,
        (SELECT coalesce(sum(d.cantidad), 0)::float8 FROM mes.despacho_vigente d WHERE d.unidad = u.id) AS despachadas,
        (SELECT x.equipo::text FROM mes.ubicacion_vigente x WHERE x.unidad = u.id ORDER BY x.en DESC, x.num DESC LIMIT 1) AS camara,
        (SELECT v.inicio FROM mes.fase_vigente v WHERE v.unidad = u.id AND v.fase = 'Empaque (E17)' LIMIT 1) AS empaque_e17
    FROM mes.unidad u LEFT JOIN mes.producto q ON q.id = u.producto LEFT JOIN mes.estado_calidad e ON e.unidad = u.id
    WHERE u.tipo = 'LOTE_PRODUCTO' ORDER BY u.id`;

// El código del producto de cada orden. Las del MES lo tienen guardado; el SCADA solo devuelve el texto del producto,
// que puede empezar por el código («Q1 campesino 500 g») o ser el nombre («Queso campesino 500 g»)
async function conCodigo(pool, ordenes) {
    const productos = await filas(pool, 'SELECT id::text AS id, nombre FROM mes.producto');
    const delMes = new Map((await filas(pool, 'SELECT id::text AS id, producto::text AS producto FROM mes.orden WHERE id::text = ANY($1)', [ordenes.map((o) => String(o.id))]))
        .map((x) => [x.id, x.producto]));
    return ordenes.map((o) => {
        const porTexto = productos.find((p) => p.nombre === o.producto) || productos.find((p) => new RegExp(`^${p.id}\\b`).test(String(o.producto || '')));
        return { ...o, codigo: delMes.get(String(o.id)) || (porTexto ? porTexto.id : null) };
    });
}

function clasificarLote(l) {
    const quedan = l.piezas === null ? null : Math.max(0, l.piezas - l.despachadas);
    const estado = l.estado || 'PENDIENTE';
    let grupo = 'pendiente';
    if (estado === 'RETENIDO') grupo = 'retenido';
    else if (['DESTRUIDO', 'OTRO_DESTINO', 'REPROCESO'].includes(estado)) grupo = 'desviado';
    else if (estado === 'LIBERADO' || estado === 'CONCESION') grupo = l.impedimento || l.vencido ? 'retenido' : quedan === 0 ? 'despachado' : 'disponible';
    return { ...l, estado, grupo, quedan };
}
const kgDe = (piezas, pesoG) => (piezas === null || !pesoG ? null : piezas * pesoG / 1000);
function sumarLotes(lotes, f = (l) => l.quedan) {
    const conDato = lotes.filter((l) => f(l) !== null);
    return { lotes: lotes.length, piezas: suma(conDato, f), kg: suma(conDato, (l) => kgDe(f(l), l.peso_g)), sin_piezas: lotes.length - conDato.length };
}

async function productoDelMes(pool, proyeccion, desde, hasta, venceProntoDias) {
    const delScada = new Map(proyeccion.lotes.map((l) => [l.id, l]));
    const todos = (await filas(pool, SQL_LOTES)).map((l) => {
        const s = delScada.get(l.id);
        const en = (s && s.inicio) || l.empaque_e17 || l.creada_en;
        return clasificarLote({ ...l, piezas: l.piezas === null && s ? s.buenas : l.piezas, empacado_en: new Date(en) });
    });
    const delMes = todos.filter((l) => l.empacado_en >= desde && l.empacado_en < hasta);
    const despachos = await filas(pool, `SELECT d.unidad::text AS lote, d.cliente, d.remision, d.cantidad::float8 AS piezas, d.en, u.producto::text AS producto
        FROM mes.despacho_vigente d JOIN mes.unidad u ON u.id = d.unidad WHERE d.en >= $1 AND d.en < $2 ORDER BY d.en, d.num`, [desde, hasta]);
    const devoluciones = (await filas(pool, 'SELECT count(*)::int AS n FROM mes.devolucion WHERE en >= $1 AND en < $2', [desde, hasta]))[0].n;
    const limite = diaDePlanta(new Date(Date.now() + venceProntoDias * 86400000));
    const disponibles = todos.filter((l) => l.grupo === 'disponible');
    return {
        // lo empacado en el mes, según cómo está HOY
        del_mes: {
            total: sumarLotes(delMes, (l) => l.piezas),
            ...Object.fromEntries(['disponible', 'despachado', 'pendiente', 'retenido', 'desviado'].map((g) => [g, sumarLotes(delMes.filter((l) => l.grupo === g), (l) => (g === 'despachado' ? l.piezas : l.quedan))]))
        },
        // las existencias de hoy, de cualquier mes
        hoy: { disponible: sumarLotes(disponibles), bloqueado: sumarLotes(todos.filter((l) => l.grupo === 'retenido' || l.grupo === 'pendiente')) },
        vence_pronto: disponibles.filter((l) => l.vence && l.vence <= limite).sort((a, b) => a.vence.localeCompare(b.vence))
            .map((l) => ({ id: l.id, producto: l.nombre, vence: l.vence, quedan: l.quedan, camara: l.camara })),
        vence_pronto_dias: venceProntoDias,
        despachos: { n: despachos.length, piezas: suma(despachos, (d) => d.piezas), clientes: new Set(despachos.map((d) => d.cliente)).size, lista: despachos },
        devoluciones,
        lotes: delMes
    };
}

// ───────── materia prima ─────────
const lecheDelMes = (pool, desde, hasta) => filas(pool, `SELECT u.creada_en, u.cantidad::float8 AS litros,
            coalesce(e.estado IN ('RETENIDO', 'DESTRUIDO', 'OTRO_DESTINO') AND EXISTS (
                SELECT 1 FROM mes.decision_calidad d WHERE d.unidad = u.id AND d.automatica AND d.motivo LIKE 'Recepción:%'), false) AS rechazada
        FROM mes.unidad u LEFT JOIN mes.estado_calidad e ON e.unidad = u.id
        WHERE u.tipo = 'PARTIDA' AND u.material = 'LECHE' AND u.creada_en >= $1 AND u.creada_en < $2`, [desde, hasta]);

async function materialesDelMes(pool, desde, hasta) {
    const partidas = await lecheDelMes(pool, desde, hasta);
    const leche = { partidas: partidas.length, litros: sumaONada(partidas, (x) => x.litros), litros_rechazados: suma(partidas.filter((x) => x.rechazada), (x) => x.litros) };
    const tinas = await filas(pool, `SELECT u.id::text AS id, u.producto::text AS producto, q.nombre,
            (SELECT sum(g.cantidad)::float8 FROM mes.genealogia_vigente g JOIN mes.unidad x ON x.id = g.desde WHERE g.hacia = u.id AND x.material = 'LECHE') AS litros,
            (SELECT jsonb_object_agg(l.variable, l.valor) FROM mes.lectura_vigente l WHERE l.unidad = u.id
                AND l.variable IN ('queso_obtenido', 'suero_kg', 'suero_grasa', 'suero_proteina', 'grasa_tina', 'proteina_tina')) AS d
        FROM mes.receta_control k JOIN mes.unidad u ON u.id = k.unidad JOIN mes.producto q ON q.id = u.producto
        WHERE u.creada_en >= $1 AND u.creada_en < $2 ORDER BY u.creada_en`, [desde, hasta]);
    const v = (t, k) => (t.d && t.d[k] !== undefined ? Number(t.d[k]) : null);
    const rendimiento = [...new Set(tinas.map((t) => t.producto))].sort().map((producto) => {
        const del = tinas.filter((t) => t.producto === producto);
        // solo las tinas que tienen los dos datos: si no, el rendimiento saldría mal sin avisar
        const completas = del.filter((t) => v(t, 'queso_obtenido') !== null && t.litros > 0);
        const litros = suma(completas, (t) => t.litros), kg = suma(completas, (t) => v(t, 'queso_obtenido'));
        return { producto, nombre: del[0].nombre, tinas: del.length, sin_dato: del.length - completas.length, litros, kg: completas.length ? kg : null, por_100_l: litros > 0 ? kg / litros * 100 : null };
    });
    const sueros = tinas.map((t) => suero({ litros: t.litros, grasa_tina: v(t, 'grasa_tina'), proteina_tina: v(t, 'proteina_tina'), kg: v(t, 'suero_kg'), grasa: v(t, 'suero_grasa'), proteina: v(t, 'suero_proteina') })).filter(Boolean);

    const consumidos = await filas(pool, `SELECT m.id::text AS material, m.nombre, m.unidad_medida AS medida, sum(g.cantidad)::float8 AS cantidad,
            count(*) FILTER (WHERE g.cantidad IS NULL)::int AS sin_cantidad, count(DISTINCT (t.creada_en AT TIME ZONE 'America/Bogota')::date)::int AS dias
        FROM mes.genealogia_vigente g JOIN mes.unidad x ON x.id = g.desde JOIN mes.material m ON m.id = x.material JOIN mes.unidad t ON t.id = g.hacia
        WHERE x.tipo = 'PARTIDA' AND x.material <> 'LECHE' AND t.creada_en >= $1 AND t.creada_en < $2 GROUP BY m.id, m.nombre, m.unidad_medida ORDER BY m.nombre`, [desde, hasta]);
    const existencias = await filas(pool, `SELECT x.material::text AS material, sum(greatest(0, x.cantidad - coalesce(
                (SELECT sum(g.cantidad) FROM mes.genealogia_vigente g WHERE g.desde = x.id), 0)))::float8 AS queda
        FROM mes.unidad x WHERE x.tipo = 'PARTIDA' AND x.material <> 'LECHE' AND mes.impedimento(x.id) IS NULL
            AND (x.vence IS NULL OR x.vence >= (now() AT TIME ZONE 'America/Bogota')::date) GROUP BY x.material`);
    const diasConTina = new Set((await filas(pool, `SELECT (u.creada_en AT TIME ZONE 'America/Bogota')::date::text AS d FROM mes.receta_control k JOIN mes.unidad u ON u.id = k.unidad
        WHERE u.creada_en >= $1 AND u.creada_en < $2`, [desde, hasta])).map((f) => f.d)).size;
    const insumos = consumidos.map((c) => {
        const queda = (existencias.find((e) => e.material === c.material) || { queda: 0 }).queda;
        // al ritmo de los días en que se hizo queso este mes; sin consumo completo no se calcula
        const porDia = diasConTina && c.cantidad > 0 && !c.sin_cantidad ? c.cantidad / diasConTina : null;
        return { material: c.material, nombre: c.nombre, medida: c.medida, consumido: c.sin_cantidad ? null : c.cantidad, queda, alcanza_dias: porDia ? queda / porDia : null };
    });
    return {
        leche: { ...leche, dias_con_tina: diasConTina, usados_en_tina: sumaONada(tinas, (t) => t.litros) },
        rendimiento,
        suero: { tinas_con_suero: sueros.length, grasa_kg: sumaONada(sueros, (s) => s.grasa.kg), proteina_kg: sumaONada(sueros, (s) => s.proteina.kg), sin_analisis: sueros.filter((s) => s.grasa.kg === null && s.proteina.kg === null).length },
        insumos
    };
}

// ───────── plata ─────────
// los precios que se muestran: los que de verdad rigieron en el mes (si cambió alguno, salen los dos)
const PRECIOS_DEL_INFORME = ['precio_Q1', 'precio_Q2', 'precio_Q3', 'leche_planta', 'empaque_fraccion_precio'];
function preciosUsados(historia, fechas) {
    return PRECIOS_DEL_INFORME.flatMap((c) => [...new Set(fechas.map((f) => historia.fila(c, f)).filter(Boolean))]
        .sort((a, b) => a.version - b.version)
        .map((f) => ({ concepto: f.concepto, version: f.version, valor: f.valor, unidad: f.unidad, calidad_dato: f.calidad_dato, fuente: f.fuente })));
}

const conSusPrecios = (tarifas) => ({ tarifas, como_precios: comoSonLosPrecios(tarifas) });

async function perdidasDelMes(pool, datos, turnos, materiales, lotes, desde, hasta) {
    // cada cosa se valora con el precio que regía cuando pasó: un precio nuevo no cambia los meses de antes
    const historia = await historiaDeTarifas(pool);
    const pesos = Object.fromEntries((await filas(pool, 'SELECT id::text AS id, peso_declarado_g::float8 AS g FROM mes.producto')).map((x) => [x.id, x.g]));
    const precioPieza = (producto, fecha) => {
        const f = historia.fila('precio_' + producto, fecha);
        return f && pesos[producto] ? f.valor * pesos[producto] / 1000 : null;
    };
    const partidas = await lecheDelMes(pool, desde, hasta);
    const valorLeche = (lista) => suma(lista, (x) => { const f = historia.fila('leche_planta', x.creada_en); return f ? x.litros * f.valor : 0; });
    const ordenes = new Map(datos.p.ordenes.map((o) => [o.id, o]));
    const ids = new Set(turnos.map((t) => t.r.id));

    // piezas rechazadas, con el precio del producto de la orden de cada turno
    let rechazadasValor = 0, rechazadas = 0, sinPrecio = 0;
    for (const t of datos.p.turnos.filter((x) => ids.has(x.id))) {
        for (const x of t.participacion) {
            const producto = productoDeOrden(ordenes.get(x.orden));
            if (!(x.rechazadas > 0)) continue;
            rechazadas += x.rechazadas;
            const precio = precioPieza(producto, t.inicio);
            if (precio === null) sinPrecio += x.rechazadas; else rechazadasValor += x.rechazadas * precio;
        }
        const so = t.sin_orden && num(t.sin_orden.rechazadas);
        if (so > 0) { rechazadas += so; sinPrecio += so; }
    }
    const causas = {};
    for (const t of turnos) {
        for (const [causa, n] of Object.entries((t.r.produccion && t.r.produccion.rechazos_por_causa) || {})) {
            if (num(n) !== null) causas[String(causa).slice(0, 60)] = (causas[String(causa).slice(0, 60)] || 0) + n;
        }
    }
    const peso = pesoPorTurno(datos, historia.en).filter((x) => ids.has(x.turno));
    const conPeso = peso.filter((x) => x.sobrepeso);
    const sobrepeso = conPeso.length ? { minimo: suma(conPeso, (x) => x.sobrepeso.valor_min), maximo: suma(conPeso, (x) => x.sobrepeso.valor_max), turnos: conPeso.length, sin_dato: peso.length - conPeso.length } : null;

    const destinos = await filas(pool, 'SELECT valor_recuperado::float8 AS v FROM mes.disposicion WHERE en >= $1 AND en < $2', [desde, hasta]);
    const recuperado = { valor: suma(destinos, (d) => d.v), sin_dato: destinos.filter((d) => d.v === null).length, destinos: destinos.length };
    const desviados = lotes.filter((l) => l.estado === 'DESTRUIDO' || l.estado === 'OTRO_DESTINO');
    const desviado = { lotes: desviados.length, piezas: suma(desviados, (l) => l.piezas), valor: suma(desviados, (l) => (precioPieza(l.producto, l.empacado_en) || 0) * (l.piezas || 0)) };
    const leche = valorLeche(partidas.filter((x) => x.rechazada));
    const fechas = [...turnos.map((t) => t.r.inicio), ...partidas.map((x) => x.creada_en)];
    const base = rechazadasValor + desviado.valor + leche - recuperado.valor;
    return {
        total: { minimo: Math.max(0, base + (sobrepeso ? sobrepeso.minimo : 0)), maximo: Math.max(0, base + (sobrepeso ? sobrepeso.maximo : 0)), sin_sobrepeso: !sobrepeso },
        rechazos: { piezas: rechazadas, valor: rechazadasValor, piezas_sin_precio: sinPrecio, causas: Object.entries(causas).map(([causa, piezas]) => ({ causa, piezas })).sort((a, b) => b.piezas - a.piezas) },
        sobrepeso, desviado, leche_rechazada: leche, recuperado,
        leche_recibida_valor: materiales.leche.litros !== null && historia.fila('leche_planta') ? valorLeche(partidas) : null,
        ...conSusPrecios(preciosUsados(historia, fechas.length ? fechas : [new Date(Math.min(hasta.getTime() - 1, Date.now()))]))
    };
}
const productoDeOrden = (o) => (o ? productoDe(o) : null);

// ───────── las decisiones ─────────
const CALIDAD = (alias) => `EXISTS (SELECT 1 FROM mes.persona_rol q WHERE q.persona = ${alias}.persona AND q.rol = 'CA')`;

async function decisionesDelMes(pool, turnos, paros, parametros, desde, hasta, hoy) {
    const automaticas = await filas(pool, `SELECT count(*)::int AS n, count(DISTINCT unidad)::int AS unidades FROM mes.decision_calidad WHERE automatica AND estado = 'RETENIDO' AND en >= $1 AND en < $2`, [desde, hasta]);
    const reglas = await filas(pool, `SELECT regla, count(*)::int AS veces, count(DISTINCT unidad)::int AS lotes FROM mes.retencion_motivo WHERE en >= $1 AND en < $2 GROUP BY regla ORDER BY regla`, [desde, hasta]);
    const deCalidad = await filas(pool, `SELECT d.estado, count(*)::int AS n FROM mes.decision_calidad d WHERE NOT d.automatica AND ${CALIDAD('d')} AND d.en >= $1 AND d.en < $2 GROUP BY d.estado ORDER BY d.estado`, [desde, hasta]);
    // cuánto estuvo bloqueado cada retenido del mes hasta que Calidad decidió (aunque decidiera después)
    const espera = await filas(pool, `WITH r AS (SELECT DISTINCT ON (d.unidad) d.unidad, d.num, d.en FROM mes.decision_calidad d
            WHERE d.estado = 'RETENIDO' AND (d.automatica OR NOT ${CALIDAD('d')}) AND d.en >= $1 AND d.en < $2 ORDER BY d.unidad, d.num)
        SELECT r.en AS retenido, (SELECT min(y.en) FROM mes.decision_calidad y WHERE y.unidad = r.unidad AND y.num > r.num AND NOT y.automatica AND ${CALIDAD('y')}) AS decidido FROM r`, [desde, hasta]);
    const decididos = espera.filter((x) => x.decidido).map((x) => horasEntre(x.retenido, x.decidido));
    const validos = turnos.filter((t) => t.r.datos_de_ensayo !== true);
    const firmados = validos.filter((t) => t.aprobado_en);
    const minimo = parametros.paro_exige_causa_min;
    const largos = minimo === undefined ? [] : paros.filter((x) => x.duracion_s > minimo * 60);
    const acciones = (await filas(pool, `SELECT count(*)::int AS creadas, count(*) FILTER (WHERE z.resultado = 'HECHA')::int AS hechas,
            count(*) FILTER (WHERE z.resultado = 'DESCARTADA')::int AS descartadas, count(*) FILTER (WHERE z.accion IS NULL AND a.para < $3::date)::int AS vencidas,
            count(*) FILTER (WHERE z.accion IS NULL)::int AS abiertas
        FROM mes.accion a LEFT JOIN mes.accion_cierre z ON z.accion = a.num WHERE a.en >= $1 AND a.en < $2`, [desde, hasta, hoy]))[0];
    const avisos = (await listaAvisos(pool, 2000)).filter((a) => new Date(a.en) >= desde && new Date(a.en) < hasta);
    const atendidos = avisos.filter((a) => a.atendido);
    const correcciones = (await filas(pool, 'SELECT count(*)::int AS n FROM mes.historial_correcciones WHERE en >= $1 AND en < $2', [desde, hasta]))[0].n;
    const explicaciones = (await filas(pool, 'SELECT count(*)::int AS n FROM mes.explicacion_lote WHERE en >= $1 AND en < $2', [desde, hasta]))[0].n;
    return {
        retenciones_automaticas: { decisiones: automaticas[0].n, unidades: automaticas[0].unidades, reglas: [...reglas.map((r) => ({ ...r, nombre: NOMBRE_REGLA[r.regla] || r.regla })), ...await otrasCausas(pool, desde, hasta)] },
        calidad: deCalidad.map((d) => ({ estado: d.estado, nombre: NOMBRE_ESTADO[d.estado] || d.estado, n: d.n })),
        espera: { retenidos: espera.length, decididos: decididos.length, sin_decidir: espera.length - decididos.length, horas_mediana: mediana(decididos), horas_maxima: decididos.length ? Math.max(...decididos) : null },
        turnos: { total: validos.length, aprobados: firmados.length, horas_mediana: mediana(firmados.map((t) => horasEntre(t.r.fin, t.aprobado_en))) },
        paros: { largos: largos.length, con_causa: largos.filter((x) => x.causa).length, minimo_min: minimo === undefined ? null : minimo },
        acciones, explicaciones,
        avisos: { enviados: avisos.length, atendidos: atendidos.length, horas_mediana: mediana(atendidos.map((a) => horasEntre(a.en, a.atendido))) },
        correcciones
    };
}

// ───────── lo que el ERP tendría que hacer: reglas fijas sobre las cifras del mes. El MES no ejecuta ninguna ─────────
const miles = (x) => Math.round(x).toLocaleString('es-CO');
const enMiles = (x) => Math.round(x / 1000) * 1000;
const uno = (x) => (Math.round(x * 10) / 10).toLocaleString('es-CO');
const plural = (n, una, varias) => `${miles(n)} ${n === 1 ? una : varias}`;

function tareasErp(r, coberturaMinima) {
    const t = [];
    const agregar = (area, tarea, datos, prioridad = 'media') => t.push({ area, tarea, datos, prioridad });
    const v = r.producto;
    if (v.hoy.disponible.piezas > 0) agregar('Inventario', 'Tener como inventario disponible lo que Calidad liberó', `${plural(v.hoy.disponible.piezas, 'pieza', 'piezas')} (${uno(v.hoy.disponible.kg)} kg) en ${plural(v.hoy.disponible.lotes, 'lote', 'lotes')}`);
    if (v.hoy.bloqueado.piezas > 0 || v.hoy.bloqueado.lotes > 0) agregar('Inventario', 'Mantener bloqueado lo que no tiene visto bueno de Calidad', `${plural(v.hoy.bloqueado.lotes, 'lote', 'lotes')}, ${plural(v.hoy.bloqueado.piezas, 'pieza', 'piezas')}`, 'alta');
    if (v.del_mes.desviado.lotes > 0) agregar('Inventario', 'Dar de baja o mover lo destruido, reprocesado o enviado a otro destino', plural(v.del_mes.desviado.lotes, 'lote del mes', 'lotes del mes'));
    if (v.vence_pronto.length) agregar('Ventas', `Despachar primero lo que vence en ${v.vence_pronto_dias} días o menos`, v.vence_pronto.slice(0, 6).map((l) => `${l.id} (vence ${l.vence})`).join(', ') + (v.vence_pronto.length > 6 ? ` y ${v.vence_pronto.length - 6} más` : ''), 'alta');
    const cortas = r.ordenes.filter((o) => o.cerrada && !o.anulada && o.faltan > 0);
    if (cortas.length) agregar('Ventas', 'Avisar al cliente o reprogramar lo que no se completó en piezas buenas', cortas.slice(0, 6).map((o) => `${o.id}: faltaron ${miles(o.faltan)}`).join(', ') + (cortas.length > 6 ? ` y ${cortas.length - 6} más` : ''), 'alta');
    if (v.devoluciones > 0) agregar('Ventas', 'Cerrar las devoluciones con el cliente', plural(v.devoluciones, 'devolución en el mes', 'devoluciones en el mes'), 'alta');
    for (const i of r.materiales.insumos.filter((x) => x.alcanza_dias !== null && x.alcanza_dias < coberturaMinima)) {
        const datos = i.queda > 0 ? `quedan ${uno(i.queda)} ${i.medida}: alcanza para unos ${uno(i.alcanza_dias)} días de producción al ritmo del mes`
            : `no queda nada anotado en existencias; en el mes se consumieron ${uno(i.consumido)} ${i.medida}`;
        agregar('Compras', `Reponer: ${i.nombre}`, datos, i.alcanza_dias < coberturaMinima / 2 ? 'alta' : 'media');
    }
    if (r.materiales.leche.litros > 0) agregar('Compras', 'Registrar la leche recibida y conciliarla con el pago a las rutas', `${miles(r.materiales.leche.litros)} L en ${plural(r.materiales.leche.partidas, 'partida', 'partidas')}${r.materiales.leche.litros_rechazados > 0 ? `, de ellos ${miles(r.materiales.leche.litros_rechazados)} L rechazados al recibirlos` : ''}`);
    if (r.materiales.insumos.length || r.materiales.leche.usados_en_tina > 0) agregar('Costos', 'Cargar a los lotes lo que de verdad se consumió, no la receta', `leche y ${plural(r.materiales.insumos.length, 'insumo', 'insumos')} con su partida (archivo «materiales»)`);
    if (r.perdidas && r.perdidas.total.maximo > 0) agregar('Costos', 'Registrar la pérdida del mes como variación y valorarla con el costo contable', `estimado entre $${miles(enMiles(r.perdidas.total.minimo))} y $${miles(enMiles(r.perdidas.total.maximo))} ${r.perdidas.como_precios}`);
    if (r.perdidas && r.perdidas.recuperado.sin_dato > 0) agregar('Costos', 'Anotar cuánto se recuperó en los destinos que no lo dicen', plural(r.perdidas.recuperado.sin_dato, 'destino sin valor', 'destinos sin valor'));
    const falla = r.equipos[0];
    if (falla) agregar('Mantenimiento', `Programar la revisión de ${falla.equipo}`, `${plural(falla.paros, 'paro por falla', 'paros por falla')} en el mes, ${uno(falla.segundos / 60)} min`);
    if (r.cobertura.largos.length) agregar('Talento humano', `Revisar los turnos de más de ${r.cobertura.turno_max_h} h (horas extra y descanso)`, plural(r.cobertura.largos.length, 'turno', 'turnos'), 'alta');
    if (r.decisiones.espera.sin_decidir > 0) agregar('Calidad', 'Decidir sobre lo retenido: mientras no se decida es inventario detenido', plural(r.decisiones.espera.sin_decidir, 'retenido del mes sin decisión', 'retenidos del mes sin decisión'), 'alta');
    if (r.cobertura.esperados !== null && r.cobertura.cubiertos < r.cobertura.esperados) agregar('Datos', 'No cerrar el mes con estas cifras: faltan informes de turno', `llegaron ${miles(r.cobertura.cubiertos)} de ${miles(r.cobertura.esperados)} esperados`, 'alta');
    const orden = { alta: 0, media: 1 };
    return t.sort((a, b) => orden[a.prioridad] - orden[b.prioridad]);
}

// paros por falla de cada equipo, de más a menos tiempo
function equiposConFallas(paros) {
    const por = new Map();
    for (const p of paros.filter((x) => x.estado === 'FALLA' && x.duracion_s > 0)) {
        const e = por.get(p.equipo) || { equipo: String(p.equipo).slice(0, 40), paros: 0, segundos: 0 };
        e.paros++; e.segundos += p.duracion_s;
        por.set(p.equipo, e);
    }
    return [...por.values()].sort((a, b) => b.segundos - a.segundos);
}

// ───────── el informe ─────────
async function mesesConDatos(pool, hoy) {
    const f = await filas(pool, `SELECT DISTINCT contenido ->> 'inicio' AS inicio FROM mes.mensaje_vigente WHERE tipo = 'registro_turno'`);
    const meses = new Set([hoy.slice(0, 7)]);
    for (const x of f) if (!Number.isNaN(Date.parse(x.inicio))) meses.add(diaDePlanta(new Date(x.inicio)).slice(0, 7));
    return [...meses].sort().reverse();
}

// los turnos de un mes y sus paros con la causa que alguien anotó: de aquí salen el informe y los archivos de los tableros
async function turnosYParos(pool, almacen, mes) {
    const registros = await filas(pool, `SELECT m.contenido, m.simulado, (SELECT a.en FROM mes.aprobacion_turno a WHERE a.turno = m.id AND a.huella = m.huella) AS aprobado_en
        FROM mes.mensaje_vigente m WHERE m.tipo = 'registro_turno'`);
    const todos = registros.filter((f) => !Number.isNaN(Date.parse(f.contenido.inicio)))
        .map((f) => ({ r: f.contenido, simulado: f.simulado, aprobado_en: f.aprobado_en, dia: diaDePlanta(new Date(f.contenido.inicio)) }))
        .filter((t) => t.dia.startsWith(mes)).sort((a, b) => Date.parse(a.r.inicio) - Date.parse(b.r.inicio));
    const validos = todos.filter((t) => t.r.datos_de_ensayo !== true);
    const ids = new Set(validos.map((t) => t.r.id));

    const datos = await leer(pool, almacen);
    const parametros = await leerParametros(pool);
    const anotadas = await causasAnotadas(pool, [...ids]);
    const clave = (turno, equipo, d) => [turno, equipo, new Date(d).getTime()].join('|');
    const causaDe = new Map(anotadas.map((c) => [clave(c.turno, c.equipo, c.desde), c.causa]));
    const paros = datos.p.paros.filter((x) => ids.has(x.turno)).map((x) => ({ ...x, causa: causaDe.get(clave(x.turno, x.equipo, x.desde)) || null }));
    return { todos, validos, ids, datos, parametros, paros };
}

async function resumenMes(pool, almacen, { mes, vePlata = false, ahora = new Date() } = {}) {
    const hoy = diaDePlanta(ahora);
    const meses = await mesesConDatos(pool, hoy);
    const elegido = mesValido(mes) ? mes : (meses.find((m) => m !== hoy.slice(0, 7)) || meses[0]);
    const { desde, hasta } = limites(elegido);

    const { todos, validos, ids, datos, parametros, paros } = await turnosYParos(pool, almacen, elegido);

    const produccion = produccionDe(validos, paros);
    const cobertura = coberturaDe(elegido, hoy, todos, parametros);
    const ordenes = await conCodigo(pool, ordenesDe(datos.p, ids, desde, hasta));
    const producto = await productoDelMes(pool, datos.p, desde, hasta, parametros.vence_pronto_dias || 7);
    const materiales = await materialesDelMes(pool, desde, hasta);
    const decisiones = await decisionesDelMes(pool, todos, paros, parametros, desde, hasta, hoy);
    const perdidas = await perdidasDelMes(pool, datos, validos, materiales, producto.lotes, desde, hasta);
    const equipos = equiposConFallas(paros);

    const r = {
        mes: elegido, meses, hoy, generado: ahora, en_curso: elegido === hoy.slice(0, 7),
        simulado: todos.some((t) => t.simulado) || producto.lotes.some((l) => l.origen === 'SIMULADO'),
        produccion, cobertura, ordenes, producto, materiales, decisiones, equipos,
        causas: causasDe(paros),
        perdidas: vePlata ? perdidas : null, ve_plata: vePlata
    };
    r.tareas = tareasErp(r, parametros.insumo_cobertura_min_dias || 15);
    r.resumen = {
        disponible: producto.hoy.disponible, bloqueado: producto.hoy.bloqueado,
        ordenes_cerradas: ordenes.filter((o) => o.cerrada && !o.anulada).length, ordenes_cumplidas: ordenes.filter((o) => o.cumplida).length,
        perdida: r.perdidas ? r.perdidas.total : null,
        cobertura_pct: cobertura.esperados ? 100 * cobertura.cubiertos / cobertura.esperados : null
    };
    return r;
}

module.exports = { resumenMes, conCodigo, turnosYParos, mesValido, limites, diasHabiles, produccionDe, coberturaDe, ordenesDe, clasificarLote, tareasErp, equiposConFallas, mesesConDatos };
