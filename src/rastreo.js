// Rastreo hacia atrás y hacia adelante, y el recorrido completo de un lote con sus tiempos (nivel 1: leche → despacho).
'use strict';

const NOMBRE_TIPO = { PARTIDA: 'Partida', LOTE_MATERIAL: 'Lote de tina', LOTE_PRODUCTO: 'Lote empacado', CAJA: 'Caja' };

async function fichas(pool, ids) {
    if (!ids.length) return [];
    const u = await pool.query(`SELECT u.id::text AS id, u.tipo, coalesce(m.nombre, p.nombre, '') AS nombre, u.cantidad::float8 AS cantidad, u.unidad_medida,
            u.origen::text AS origen, u.creada_en, u.vence, e.estado, mes.impedimento(u.id) AS impedimento,
            k.receta::text || ' v' || k.version AS receta,
            CASE WHEN k.unidad IS NULL THEN NULL ELSE (SELECT coalesce(sum(g.cantidad), 0)::float8 FROM mes.genealogia_vigente g
                JOIN mes.unidad p2 ON p2.id = g.desde WHERE g.hacia = u.id AND p2.material = 'LECHE') END AS litros, k.equipo::text AS equipo, o.referencia
        FROM mes.unidad u LEFT JOIN mes.material m ON m.id = u.material LEFT JOIN mes.producto p ON p.id = u.producto
        LEFT JOIN mes.estado_calidad e ON e.unidad = u.id LEFT JOIN mes.receta_control k ON k.unidad = u.id
        LEFT JOIN mes.partida_origen o ON o.unidad = u.id
        WHERE u.id::text = ANY($1) ORDER BY u.tipo, u.id`, [ids]);
    const l = await pool.query(`SELECT l.unidad::text AS unidad, l.variable, l.valor::float8 AS valor, l.unidad_medida, l.en, x.nombre AS persona,
            c.nombre AS condicion, c.tipo AS tipo_condicion
        FROM mes.lectura_vigente l LEFT JOIN mes.persona x ON x.id = l.persona LEFT JOIN mes.receta_control k ON k.unidad = l.unidad
        LEFT JOIN mes.receta_condicion c ON c.receta = k.receta AND c.version = k.version AND c.codigo = l.variable
        WHERE l.unidad::text = ANY($1) ORDER BY l.num`, [ids]);
    const donde = await pool.query(`SELECT DISTINCT ON (x.unidad) x.unidad::text AS unidad, x.equipo::text AS equipo, x.en FROM mes.ubicacion_vigente x
        WHERE x.unidad::text = ANY($1) ORDER BY x.unidad, x.en DESC, x.num DESC`, [ids]);
    const cargas = await pool.query('SELECT unidad::text AS unidad, silo::text AS silo, litros::float8 AS litros, en FROM mes.carga_silo WHERE unidad::text = ANY($1) ORDER BY num', [ids]);
    return u.rows.map((f) => ({ ...f, tipo_nombre: NOMBRE_TIPO[f.tipo], lecturas: l.rows.filter((x) => x.unidad === f.id),
        sitio: donde.rows.find((x) => x.unidad === f.id && x.equipo) || null, cargas: cargas.rows.filter((x) => x.unidad === f.id) }));
}

// Todo de qué salió y todo a dónde fue, con sus despachos
async function rastrear(pool, id) {
    const inicio = Date.now();
    if (!(await pool.query('SELECT 1 FROM mes.unidad WHERE id::text = $1', [id])).rowCount) return null;
    const lista = async (f) => (await pool.query(`SELECT unidad FROM mes.${f}($1)`, [id])).rows.map((r) => r.unidad);
    const atras = await lista('atras'), adelante = await lista('adelante');
    const todos = [id, ...atras, ...adelante];
    const despachos = (await pool.query(`SELECT d.num::int AS num, d.unidad::text AS unidad, d.cliente, d.remision, d.cantidad::float8 AS cantidad, d.en, x.nombre AS persona,
        (SELECT coalesce(sum(r.piezas), 0)::int FROM mes.devolucion r WHERE r.despacho = d.num) AS devueltas,
        (SELECT jsonb_agg(jsonb_build_object('piezas', r.piezas, 'causa', r.causa, 'motivo', r.motivo, 'en', r.en, 'persona', p.nombre) ORDER BY r.num)
           FROM mes.devolucion r JOIN mes.persona p ON p.id = r.persona WHERE r.despacho = d.num) AS devoluciones
        FROM mes.despacho_vigente d JOIN mes.persona x ON x.id = d.persona WHERE d.unidad::text = ANY($1) ORDER BY d.en`, [todos])).rows;
    const enlaces = (await pool.query(`SELECT desde::text AS desde, hacia::text AS hacia, cantidad::float8 AS cantidad, unidad_medida
        FROM mes.genealogia_vigente WHERE desde::text = ANY($1) AND hacia::text = ANY($1)`, [todos])).rows;
    const f = new Map((await fichas(pool, todos)).map((x) => [x.id, x]));
    return {
        unidad: f.get(id), atras: atras.map((x) => f.get(x)).sort(orden), adelante: adelante.map((x) => f.get(x)).sort(orden),
        enlaces, despachos, tardo_ms: Date.now() - inicio
    };
}
const orden = (a, b) => a.creada_en - b.creada_en || a.id.localeCompare(b.id);

const LECHE_RECIBIDA = 'la leche recibida', LECHE_FUERA = 'la salida del silo';

// Cuándo se empacó un lote: lo dice el SCADA (E16) o lo anotado a mano (E17, mozzarella)
async function empaqueDe(pool, id, delScada) {
    const s = delScada.get(id);
    if (s) return { inicio: s.inicio, fin: s.fin, nombre: 'Empaque (E16)' };
    const f = (await pool.query(`SELECT inicio, fin FROM mes.fase_vigente WHERE unidad::text = $1 AND fase = 'Empaque (E17)'`, [id])).rows[0];
    return f ? { inicio: f.inicio && f.inicio.toISOString(), fin: f.fin && f.fin.toISOString(), nombre: 'Empaque (E17)' } : null;
}

/* Recorrido de un lote empacado. `empaque` = { inicio, fin, nombre } del lote.
   Es una línea de tiempo sin huecos: lo que no es un paso anotado es una espera, y se dice entre qué y qué.
   Por construcción, los tramos suman el total. */
function lineaDeTiempo({ recepcion, salidaSilo, pasos, empaque, despacho }) {
    const hitos = [];
    for (const p of pasos) hitos.push({ nombre: p.fase, clase: 'paso', desde: p.inicio, hasta: p.fin, estandar_min: p.estandar_min });
    if (empaque && empaque.inicio && empaque.fin) hitos.push({ nombre: empaque.nombre || 'Empaque (E16)', clase: 'empaque', desde: new Date(empaque.inicio), hasta: new Date(empaque.fin) });
    const completos = hitos.filter((h) => h.desde && h.hasta).sort((a, b) => a.desde - b.desde);
    if (!recepcion || !completos.length) return null;
    const tramos = [], avisos = [];
    let cursor = new Date(recepcion), anterior = LECHE_RECIBIDA;
    const agregar = (t) => { if (t.s > 0) tramos.push(t); };
    // si se anotó cuándo salió la leche del silo, esa espera se separa de lo que sigue
    const silo = salidaSilo && new Date(salidaSilo) > cursor && new Date(salidaSilo) <= completos[0].desde ? new Date(salidaSilo) : null;
    if (silo) {
        agregar({ nombre: 'Leche en silo', clase: 'espera', s: (silo - cursor) / 1000 });
        cursor = silo;
        anterior = LECHE_FUERA;
    }
    for (const h of completos) {
        if (h.desde < cursor) avisos.push(`«${h.nombre}» aparece antes de que termine ${anterior}: revisar las horas anotadas.`);
        // antes del primer paso están el silo y la pasteurización, de los que no se anotan horas
        const nombre = anterior === LECHE_RECIBIDA ? `Silo y pasteurización (sin horas anotadas): de la leche recibida a «${h.nombre}»`
            : anterior === LECHE_FUERA ? `Pasteurización y alistamiento: de la salida del silo a «${h.nombre}»` : `Espera entre ${anterior} y «${h.nombre}»`;
        agregar({ nombre, clase: 'espera', s: (h.desde - cursor) / 1000 });
        const desde = h.desde > cursor ? h.desde : cursor;
        agregar({ nombre: h.nombre, clase: h.clase, s: (h.hasta - desde) / 1000, estandar_min: h.estandar_min || null });
        if (h.hasta > cursor) cursor = h.hasta;
        anterior = `«${h.nombre}»`;
    }
    if (despacho) {
        const d = new Date(despacho);
        agregar({ nombre: `Espera entre ${anterior} y el despacho (cámara)`, clase: 'espera', s: (d - cursor) / 1000 });
        if (d > cursor) cursor = d;
    }
    for (const p of pasos.filter((x) => x.inicio && !x.fin)) avisos.push(`«${p.fase}» sigue en curso: no entra en la cuenta.`);
    return { desde: new Date(recepcion), hasta: cursor, total_s: (cursor - new Date(recepcion)) / 1000, tramos, avisos, completo: !!despacho };
}

// empaques: Map id de lote empacado → { inicio, fin } de lo que contó el SCADA
async function recorrido(pool, empacado, empaques) {
    const tina = (await pool.query(`SELECT k.unidad::text AS id FROM mes.genealogia_vigente g JOIN mes.receta_control k ON k.unidad = g.desde WHERE g.hacia::text = $1 LIMIT 1`,
        [empacado])).rows[0];
    if (!tina) return null;
    const recepcion = (await pool.query(`SELECT min(u.creada_en) AS en FROM mes.genealogia_vigente g JOIN mes.unidad u ON u.id = g.desde
        WHERE g.hacia::text = $1 AND u.material = 'LECHE'`, [tina.id])).rows[0].en;
    const pasos = (await pool.query(`SELECT v.fase, v.inicio, v.fin, f.estandar_min::float8 AS estandar_min
        FROM mes.fase_vigente v JOIN mes.receta_control k ON k.unidad = v.unidad
        JOIN mes.receta_fase f ON f.receta = k.receta AND f.version = k.version AND f.nombre = v.fase
        WHERE v.unidad::text = $1 ORDER BY f.orden`, [tina.id])).rows;
    const primero = (await pool.query('SELECT min(en) AS en FROM mes.despacho_vigente WHERE unidad::text = $1', [empacado])).rows[0].en;
    if (!recepcion) return null;
    const salida = (await pool.query(`SELECT en FROM mes.lectura_vigente WHERE unidad::text = $1 AND variable = 'salida_silo' ORDER BY num DESC LIMIT 1`, [tina.id])).rows[0];
    const linea = lineaDeTiempo({ recepcion, salidaSilo: salida && salida.en, pasos, empaque: await empaqueDe(pool, empacado, empaques), despacho: primero });
    return linea ? { tina: tina.id, ...linea } : null;
}

module.exports = { rastrear, recorrido, lineaDeTiempo, empaqueDe };
