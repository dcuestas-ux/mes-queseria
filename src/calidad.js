// Calidad de los lotes: qué lotes hay, en qué estado están, qué se sabe de ellos y registrar decisiones.
// Las prohibiciones las hace cumplir la base (db/esquema.sql); aquí se arman los datos y se evita decidir a ciegas.
'use strict';
const { hojaEnCurso } = require('./papel_contexto');
const { historiaDeTarifas } = require('./tarifas');
const { proyectar } = require('./proyeccion');
const { evaluar, lotesEn, productoDe } = require('./reglas');
const peso = require('./peso');

const CANDADO = 'SELECT pg_advisory_xact_lock(7316001)';        // el mismo que usan las reglas de la base
const ESTADOS = ['LIBERADO', 'CONCESION', 'RETENIDO', 'REPROCESO', 'OTRO_DESTINO', 'DESTRUIDO'];

class Rechazo extends Error { }                                  // un «no» que se le puede mostrar a la persona
const limpio = (t, n) => String(t === null || t === undefined ? '' : t).replace(/[\u0000-\u001f]/g, ' ').trim().slice(0, n);

async function transaccion(pool, f) {
    const c = await pool.connect();
    try {
        await c.query('BEGIN');
        // si se está pasando una hoja de papel, se le dice a la base: ella marca lo que se guarde en esta transacción
        const hoja = hojaEnCurso();
        if (hoja) {
            await c.query("SELECT set_config('mes.hoja_papel', $1, true), set_config('mes.persona_papel', $2, true), set_config('mes.accion_papel', $3, true)",
                [String(hoja.id), String(hoja.persona), hoja.accion]);
        }
        const r = await f(c);
        await c.query('COMMIT');
        return r;
    } catch (e) {
        await c.query('ROLLBACK').catch(() => { });
        throw e;
    } finally {
        c.release();
    }
}

const todosLosLotes = (p) => p.ordenes.flatMap((o) => o.lotes.map((l) => ({ ...l, orden: o })));
const terminado = (l) => l.buenas + l.rechazadas > 0 && !!(l.fin || l.orden.final);
// Un lote entra a calidad cuando ya hay queso: terminó, o su orden se cerró y alcanzó a producir.
const lotesTerminados = (p) => todosLosLotes(p).filter(terminado);

// Lo que hace falta para decidir: registros que NO son de ensayo (C-13), y las reglas vigentes de la base
async function leer(pool, almacen) {
    const mensajes = (await almacen.vigentes()).filter((m) => m.registro.datos_de_ensayo !== true);
    const p = await proyectar({ vigentes: async () => mensajes });
    const registros = new Map(mensajes.filter((m) => m.tipo === 'registro_turno').map((m) => [m.id, m.registro]));
    const especificaciones = {}, parametros = {};
    const e = await pool.query(`SELECT DISTINCT ON (producto) producto::text AS producto, version, rechazo_linea_g::float8 AS rechazo_linea_g,
            promedio_lote_min_g::float8 AS promedio_lote_min_g, legal_t1_g::float8 AS legal_t1_g, legal_t1_max_pct::float8 AS legal_t1_max_pct,
            legal_t2_g::float8 AS legal_t2_g FROM mes.especificacion_peso ORDER BY producto, version DESC`);
    for (const f of e.rows) especificaciones[f.producto] = f;
    const q = await pool.query('SELECT DISTINCT ON (nombre) nombre, valor::float8 AS valor FROM mes.parametro ORDER BY nombre, version DESC');
    for (const f of q.rows) parametros[f.nombre] = f.valor;
    const verificaciones = (await pool.query(`SELECT v.num::int AS num, v.equipo, v.resultado, v.hecha_en, v.nota, x.nombre AS persona
            FROM mes.verificacion v JOIN mes.persona x ON x.id = v.persona ORDER BY v.hecha_en, v.num`)).rows;
    return { p, registros, especificaciones, parametros, verificaciones };
}

const claveMotivo = (m) => [m.unidad, m.regla, m.turno, m.evidencia].join('|');

// El vencimiento sale del día en que empezó a empacarse más la vida útil de su queso. Sin ese día queda sin fecha,
// y la base no deja despachar un lote sin fecha. Se completa una sola vez.
async function ponerVencimientos(pool, p) {
    const pendientes = (await pool.query(`SELECT u.id::text AS id, q.valor::float8 AS dias,
            (SELECT v.inicio FROM mes.fase_vigente v WHERE v.unidad = u.id AND v.fase = 'Empaque (E17)') AS e17
        FROM mes.unidad u JOIN LATERAL (SELECT valor FROM mes.parametro WHERE nombre = 'vida_util_' || u.producto::text || '_dias' ORDER BY version DESC LIMIT 1) q ON true
        WHERE u.tipo = 'LOTE_PRODUCTO' AND u.vence IS NULL`)).rows;
    if (!pendientes.length) return;
    const delScada = new Map(todosLosLotes(p).map((l) => [l.id, l.inicio]));
    for (const x of pendientes) {
        const empacado = delScada.get(x.id) || x.e17;
        if (!empacado) continue;
        await pool.query(`UPDATE mes.unidad SET vence = ($2::timestamptz AT TIME ZONE 'America/Bogota')::date + $3::int WHERE id = $1 AND vence IS NULL`,
            [x.id, new Date(empacado).toISOString(), x.dias]);
    }
}

// Cuándo empezó cada lote según el SCADA: la base lo necesita para saber qué prueba del detector lo cubre.
// Solo agrega; si llega una hora más temprana que la guardada, también queda y es la que vale.
async function anotarInicios(pool, p) {
    const delScada = todosLosLotes(p).filter((l) => l.inicio).map((l) => ({ id: l.id, inicio: new Date(l.inicio).toISOString() }));
    if (!delScada.length) return;
    await pool.query(`INSERT INTO mes.lote_inicio (unidad, inicio)
        SELECT x.id, x.inicio FROM jsonb_to_recordset($1::jsonb) AS x(id text, inicio timestamptz)
        JOIN mes.unidad u ON u.id::text = x.id AND u.tipo = 'LOTE_PRODUCTO'
        WHERE NOT EXISTS (SELECT 1 FROM mes.lote_inicio i WHERE i.unidad = u.id AND i.inicio <= x.inicio)
        ON CONFLICT DO NOTHING`, [JSON.stringify(delScada)]);
}

// Pone la base al día con lo que llegó del SCADA: crea los lotes que falten, deja pendientes los terminados y RETIENE
// por las reglas. Repetirlo no cambia nada. Un motivo ya anotado no vuelve a retener lo que Calidad liberó.
async function sincronizarLotes(pool, almacen) {
    const { p, registros, especificaciones, parametros, verificaciones } = await leer(pool, almacen);
    const anotados = new Set((await pool.query('SELECT unidad::text AS unidad, regla, turno::text AS turno, evidencia FROM mes.retencion_motivo')).rows.map(claveMotivo));
    const porLote = new Map();
    for (const m of evaluar(p, registros, especificaciones, parametros, verificaciones)) {
        if (!anotados.has(claveMotivo(m))) porLote.set(m.unidad, [...(porLote.get(m.unidad) || []), m]);
    }
    const conDecision = new Set((await pool.query('SELECT unidad::text AS u FROM mes.estado_calidad')).rows.map((r) => r.u));
    const revisar = todosLosLotes(p).filter((l) => porLote.has(l.id) || (terminado(l) && !conDecision.has(l.id)));
    const resumen = { nuevos: 0, retenidos: 0 };
    // los que entraron sin terminar: al terminar se completan sus piezas
    const sinContar = new Set((await pool.query(`SELECT id::text AS u FROM mes.unidad WHERE tipo = 'LOTE_PRODUCTO' AND cantidad IS NULL`)).rows.map((r) => r.u));
    for (const l of todosLosLotes(p).filter((x) => sinContar.has(x.id) && terminado(x))) {
        await pool.query('UPDATE mes.unidad SET cantidad = $2 WHERE id = $1 AND cantidad IS NULL', [l.id, l.buenas]);
    }
    for (const l of revisar) {
        await transaccion(pool, async (c) => {
            await c.query(CANDADO);
            await c.query(`INSERT INTO mes.unidad (id, tipo, producto, cantidad, unidad_medida, origen)
                           VALUES ($1, 'LOTE_PRODUCTO', (SELECT id FROM mes.producto WHERE id = $2), $3, 'piezas', $4)
                           ON CONFLICT (id) DO NOTHING`,
            [l.id, productoDe(l.orden), terminado(l) ? l.buenas : null, l.orden.simulado ? 'SIMULADO' : 'SCADA']);
            const nuevos = [];
            for (const m of porLote.get(l.id) || []) {
                const r = await c.query(`INSERT INTO mes.retencion_motivo (unidad, regla, turno, evidencia, texto) VALUES ($1, $2, $3, $4, $5)
                                         ON CONFLICT (unidad, regla, turno, evidencia) DO NOTHING`, [m.unidad, m.regla, m.turno, m.evidencia, m.texto]);
                if (r.rowCount) nuevos.push(m);
            }
            const ultima = (await c.query('SELECT estado FROM mes.decision_calidad WHERE unidad = $1 ORDER BY num DESC LIMIT 1', [l.id])).rows[0];
            if (!ultima) resumen.nuevos++;
            if (nuevos.length && (!ultima || ultima.estado !== 'DESTRUIDO')) {
                // una decisión NUEVA aunque ya estuviera retenido: así quien lo estaba mirando se entera de que cambió
                const reglas = [...new Set(nuevos.map((m) => m.regla))].join(', ');
                await c.query(`INSERT INTO mes.decision_calidad (unidad, estado, motivo, automatica) VALUES ($1, 'RETENIDO', $2, true)`,
                    [l.id, `Retención automática (${reglas}): ver «Por qué retuvo el MES»`]);
                resumen.retenidos++;
            } else if (!ultima && terminado(l)) {
                await c.query(`INSERT INTO mes.decision_calidad (unidad, estado, automatica) VALUES ($1, 'PENDIENTE', true)`, [l.id]);
            }
        });
    }
    await ponerVencimientos(pool, p);
    await anotarInicios(pool, p);
    return resumen;
}

const FILA = `SELECT u.id::text AS id, coalesce(p.nombre, 'Producto sin identificar') AS producto, u.origen::text AS origen,
        coalesce(e.estado, 'SIN_DECISION') AS estado,
        (SELECT max(num) FROM mes.decision_calidad d WHERE d.unidad = u.id)::int AS visto,
        mes.impedimento_propio(u.id::text) AS impedimento, u.vence::text AS vence, NOT mes.tiene_tina(u.id::text) AS falta_tina, mes.falta_prueba(u.id::text) AS falta_prueba,
        CASE WHEN u.equipo = 'E17' THEN u.cantidad::int END AS piezas_a_mano, u.creada_en,
        (SELECT v.inicio FROM mes.fase_vigente v WHERE v.unidad = u.id AND v.fase = 'Empaque (E17)' LIMIT 1) AS empaque_e17
    FROM mes.unidad u
    LEFT JOIN mes.producto p ON p.id = u.producto
    LEFT JOIN mes.estado_calidad e ON e.unidad = u.id
    WHERE u.tipo = 'LOTE_PRODUCTO'`;

const despacho = (f) => {
    if (f.estado !== 'LIBERADO' && f.estado !== 'CONCESION') return { puede: false, porque: 'Calidad no lo ha liberado' };
    if (f.falta_tina) return { puede: false, porque: 'no se sabe de qué tina salió' };       // solo pasa con lo liberado antes de la regla
    if (f.falta_prueba) return { puede: false, porque: f.falta_prueba };
    return f.impedimento ? { puede: false, porque: f.impedimento } : { puede: true, porque: '' };
};

async function listarLotes(pool, almacen) {
    const { p, registros } = await leer(pool, almacen);
    const datos = new Map(todosLosLotes(p).map((l) => [l.id, l]));
    const conMetal = new Set();
    for (const t of p.turnos) {
        const r = registros.get(t.id);
        const metal = r && r.produccion && r.produccion.rechazos_por_causa && r.produccion.rechazos_por_causa['Metal detectado'];
        if (metal > 0) for (const { lote } of lotesEn(t, p, Date.parse(t.inicio), Date.parse(t.fin))) conMetal.add(lote.id);
    }
    const r = await pool.query(FILA + ' ORDER BY u.id');
    // los más recientes primero: con muchos lotes, lo que espera decisión no puede quedar enterrado al final
    return r.rows.map(({ creada_en, empaque_e17, ...f }) => {
        const l = datos.get(f.id);
        // cuándo se empacó: lo que contó el SCADA, o E17; si no se sabe, cuándo lo anotó el MES
        const cuando = new Date((l && (l.fin || l.inicio)) || empaque_e17 || creada_en).toISOString();
        return { ...f, cuando, buenas: l ? l.buenas : f.piezas_a_mano, rechazadas: l ? l.rechazadas : null, fin: l ? l.fin : null,
            en_proceso: l ? !terminado(l) : false, alerta_metal: conMetal.has(f.id), despacho: despacho(f) };
    }).sort((a, b) => b.cuando.localeCompare(a.cuando) || a.id.localeCompare(b.id));
}

// Lo que dicen los registros de los turnos en que se produjo la orden. Es del TURNO, no solo de este lote.
function avisosDe(orden, p, mensajes) {
    const avisos = [];
    for (const t of p.turnos.filter((x) => x.participacion.some((y) => y.orden === orden))) {
        const r = mensajes.get(t.id) || {};
        const causas = (r.produccion && r.produccion.rechazos_por_causa) || {};
        const peso = r.peso_inspeccion || {};
        const de = (texto, grave) => avisos.push({ turno: t.id, texto, grave });
        if (causas['Metal detectado'] > 0) de(`${causas['Metal detectado']} detección(es) de metal en el turno`, true);
        if (peso.aceptadas_bajo_limite_orden > 0) de(`${peso.aceptadas_bajo_limite_orden} piezas aceptadas por la línea pesan menos que lo pedido en la orden`, true);
        else if (peso.especificaciones_sincronizadas === false) de('La línea no aplicó el mismo peso mínimo que pedía la orden', true);
        if (causas['Bajo peso'] > 0) de(`${causas['Bajo peso']} rechazos por bajo peso en el turno`, false);
        if (typeof peso.cpk_inferior === 'number') de(`Peso del turno: promedio ${peso.medio_g} g, variación ${peso.desviacion_g} g, capacidad (Cpk) ${peso.cpk_inferior}`, peso.cpk_inferior < 1);
        if (t.provisional) de('Turno provisional: faltan datos por completar', false);
        if (t.cuadre === false) de('Los totales del turno no cuadran', true);
    }
    return avisos;
}

// vePlata: cuánto se recuperó en pesos solo va a los cargos que ven la plata. Sin decirlo, no va
async function detalle(pool, almacen, id, { vePlata = false } = {}) {
    const f = (await pool.query(FILA + ' AND u.id::text = $1', [id])).rows[0];
    if (!f) return null;
    const { p, registros: mensajes } = await leer(pool, almacen);
    const lote = todosLosLotes(p).find((l) => l.id === id);
    // la mozzarella no pasa por el SCADA: sus horas son las anotadas en E17
    const aMano = lote ? null : (await pool.query(`SELECT v.inicio, v.fin,
            (SELECT k.receta::text FROM mes.genealogia_vigente g JOIN mes.receta_control k ON k.unidad = g.desde WHERE g.hacia = v.unidad LIMIT 1) AS receta
        FROM mes.fase_vigente v WHERE v.unidad::text = $1 AND v.fase = 'Empaque (E17)'`, [id])).rows[0];
    const motivos = await pool.query('SELECT regla, turno::text AS turno, texto, en FROM mes.retencion_motivo WHERE unidad = $1 ORDER BY num', [id]);
    const historia = await pool.query(
        `SELECT d.estado, d.motivo, d.automatica, d.en, x.nombre AS persona
         FROM mes.decision_calidad d LEFT JOIN mes.persona x ON x.id = d.persona WHERE d.unidad = $1 ORDER BY d.num DESC`, [id]);
    const disposiciones = await pool.query(
        `SELECT d.causa, d.destino, d.piezas, d.kg::float8 AS kg, ${vePlata ? 'd.valor_recuperado::float8 AS valor_recuperado, ' : ''}d.motivo, d.en, x.nombre AS persona
         FROM mes.disposicion d JOIN mes.persona x ON x.id = d.persona WHERE d.unidad = $1 ORDER BY d.num DESC`, [id]);
    // ¿algo de este lote puede volver a ser alimento? La base lo hace cumplir; aquí es para no ofrecer lo que va a rechazar
    const devuelto = (await pool.query(
        `SELECT 1 FROM mes.devolucion WHERE unidad = $1 UNION ALL SELECT 1 FROM mes.disposicion WHERE unidad = $1 AND causa IN ('DEVUELTO', 'VENCIDO')
         UNION ALL SELECT 1 FROM mes.unidad WHERE id = $1 AND vence < (now() AT TIME ZONE 'America/Bogota')::date LIMIT 1`, [id])).rowCount > 0;
    const soloDescarte = f.estado === 'RETENIDO' || f.estado === 'DESTRUIDO' || devuelto;
    return {
        ...f, despacho: despacho(f), solo_descarte: soloDescarte,
        buenas: lote ? lote.buenas : f.piezas_a_mano, rechazadas: lote ? lote.rechazadas : null,
        inicio: lote ? lote.inicio : (aMano ? aMano.inicio : null), fin: lote ? lote.fin : (aMano ? aMano.fin : null),
        orden: lote ? lote.orden.id : null, estado_orden: lote ? lote.orden.estado : null, receta: lote ? lote.orden.receta : (aMano ? aMano.receta : null),
        en_proceso: lote ? !terminado(lote) : false,
        motivos: motivos.rows,
        avisos: lote ? avisosDe(lote.orden.id, p, mensajes) : [],
        historia: historia.rows, disposiciones: disposiciones.rows
    };
}

// Qué decisiones puede intentar esta persona sobre un lote en ese estado (la base vuelve a comprobarlo)
function accionesPara(sesion, estado) {
    if (!sesion || estado === 'DESTRUIDO') return [];
    if (!sesion.roles.includes('CA')) return estado === 'RETENIDO' ? [] : ['RETENIDO'];
    return ESTADOS.filter((e) => e !== estado);
}

const A_ALIMENTO = ['REPROCESO', 'OTRO_CANAL', 'CONCESION', 'LIBERACION'];
async function metalSaleSeparado(pool) {
    const r = await pool.query(`SELECT valor::float8 AS v FROM mes.parametro WHERE nombre = 'metal_sale_separado' ORDER BY version DESC LIMIT 1`);
    return !!r.rows[0] && r.rows[0].v === 1;
}

async function destinosPermitidos(pool, soloDescarte = false, separado = false) {
    const r = await pool.query('SELECT causa, destino FROM mes.destino_permitido ORDER BY causa, destino');
    const por = {};
    for (const x of r.rows) {
        // con un solo actuador, lo rechazado por bajo peso va revuelto con lo que tuvo metal
        const bloqueado = A_ALIMENTO.includes(x.destino) && (soloDescarte || (x.causa === 'BAJO_PESO' && !separado));
        if (!bloqueado) (por[x.causa] = por[x.causa] || []).push(x.destino);
    }
    return por;
}

// Errores de la base que son un «no» entendible. Los demás no se muestran tal cual.
function comoRechazo(e) {
    if (e.code === 'P0001') return new Rechazo(e.message);                       // un RAISE de las reglas
    if (e.code === '23503') return new Rechazo('Ese destino no está permitido para esa causa');
    if (e.code === '23514') return new Rechazo('Falta un dato o hay un valor que no se admite');
    return e;
}

// `visto` es la última decisión que la persona tenía en pantalla: si cambió mientras tanto, no se guarda.
async function decidir(pool, sesion, pedido) {
    const estado = String(pedido.estado);
    if (!ESTADOS.includes(estado)) throw new Rechazo('Esa decisión no existe');
    const motivo = limpio(pedido.motivo, 300);
    if (motivo.length < 5) throw new Rechazo('Escribe el motivo (al menos 5 letras)');
    try {
        await transaccion(pool, async (c) => {
            await c.query(CANDADO);
            // una partida de leche aceptada todavía no tiene ninguna decisión: también se puede retener
            const u = (await c.query(`SELECT (SELECT max(num)::int FROM mes.decision_calidad d WHERE d.unidad = x.id) AS n
                                      FROM mes.unidad x WHERE x.id::text = $1`, [String(pedido.unidad)])).rows[0];
            if (!u) throw new Rechazo('Ese lote no existe');
            if (u.n !== (pedido.visto === undefined ? null : pedido.visto)) throw new Rechazo('El lote cambió mientras lo veías. Revisa lo que pasó y decide de nuevo.');
            await c.query('INSERT INTO mes.decision_calidad (unidad, estado, motivo, persona) VALUES ($1, $2, $3, $4)',
                [String(pedido.unidad), estado, motivo, sesion.persona]);
        });
    } catch (e) { throw comoRechazo(e); }
}

const numero = (x, nombre, entero) => {
    if (x === '' || x === null || x === undefined) return null;
    const n = Number(x);
    if (!Number.isFinite(n) || n < 0 || n > 1e9 || (entero && !Number.isInteger(n))) throw new Rechazo(`«${nombre}» no es un número válido`);
    return n;
};

async function disponer(pool, sesion, pedido) {
    const motivo = limpio(pedido.motivo, 300);
    if (motivo.length < 5) throw new Rechazo('Escribe el motivo (al menos 5 letras)');
    const piezas = numero(pedido.piezas, 'piezas', true), kg = numero(pedido.kg, 'kg'), valor = numero(pedido.valor_recuperado, 'valor recuperado');
    if (piezas === null && kg === null) throw new Rechazo('Indica cuántas piezas o cuántos kilos');
    try {
        const r = await pool.query(
            `INSERT INTO mes.disposicion (unidad, causa, destino, piezas, kg, valor_recuperado, motivo, persona, origen)
             SELECT u.id, $2, $3, $4, $5, $6, $7, $8, CASE WHEN u.origen = 'SIMULADO' THEN 'SIMULADO' ELSE 'PERSONA' END
             FROM mes.unidad u WHERE u.id::text = $1`,
            [String(pedido.unidad), String(pedido.causa), String(pedido.destino), piezas, kg, valor, motivo, sesion.persona]);
        if (!r.rowCount) throw new Rechazo('Ese lote no existe');
    } catch (e) { throw comoRechazo(e); }
}

// ───────────── Peso y plata ─────────────
const ROLES_PESO = ['CA', 'CO', 'JQ', 'GE'];

async function tarifas(pool) {
    const r = await pool.query('SELECT DISTINCT ON (concepto) concepto::text AS c, valor::float8 AS v, calidad_dato FROM mes.tarifa ORDER BY concepto, version DESC');
    return Object.fromEntries(r.rows.map((x) => [x.c, x.v]));
}

// Lo que se puede decir del peso de cada turno y cuánto queso se regaló (como intervalo: no hay peso pieza por pieza)
// preciosEn(fecha): cada turno se valora con el precio que regía ese día
function pesoPorTurno({ p, registros, especificaciones }, preciosEn) {
    const ordenes = new Map(p.ordenes.map((o) => [o.id, o]));
    return p.turnos.filter((t) => !t.ensayo).map((t) => {
        const partes = t.participacion.map((x) => ({ producto: productoDe(ordenes.get(x.orden) || {}), buenas: x.buenas || 0 }))
            .filter((x) => x.producto && especificaciones[x.producto] && x.buenas > 0);
        const productos = [...new Set(partes.map((x) => x.producto))];
        const e = especificaciones[productos[0]];
        const a = e ? peso.analizarTurno((registros.get(t.id) || {}).peso_inspeccion, e) : null;
        let sobrepeso = null;
        if (a) {
            const precios = preciosEn(t.inicio);
            const valor = (media) => partes.reduce((s, x) => s + Math.max(0, media - 500) * x.buenas
                * (precios['precio_' + x.producto] / 1000) * (1 - precios.empaque_fraccion_precio), 0);
            sobrepeso = { valor_min: valor(a.aceptadas.media_min), valor_max: valor(a.aceptadas.media_max) };
        }
        return { turno: t.id, inicio: t.inicio, productos, simulado: t.simulado, provisional: t.provisional, analisis: a, sobrepeso };
    });
}

const entre = (x, min, max, nombre) => {
    const n = Number(x);
    if (x === '' || x === null || !Number.isFinite(n) || n < min || n > max) throw new Rechazo(`«${nombre}» debe estar entre ${min} y ${max}`);
    return n;
};

// `entrada` viene de la pantalla; lo que falte se toma de la base. El simulador solo calcula: no cambia ninguna regla.
async function panelPeso(pool, almacen, entrada = {}) {
    const datos = await leer(pool, almacen);
    const precios = await tarifas(pool);
    const producto = entrada.producto === 'Q2' ? 'Q2' : 'Q1';
    const e = datos.especificaciones[producto];
    const receta = (await pool.query('SELECT piezas_esperadas FROM mes.receta WHERE producto = $1 ORDER BY version DESC LIMIT 1', [producto])).rows[0];
    const separado = await metalSaleSeparado(pool);
    const por = {
        producto,
        masa_kg: receta.piezas_esperadas * 0.5, precio_kg: precios['precio_' + producto], empaque_pct: precios.empaque_fraccion_precio * 100,
        media_g: 505, desviacion_g: 7, limite_g: e.rechazo_linea_g, recupera_pct: separado ? 70 : 0, otra_media_g: 505, otra_desviacion_g: 5, otra_limite_g: e.rechazo_linea_g
    };
    const rangos = { masa_kg: [1, 20000], precio_kg: [1000, 200000], empaque_pct: [0, 50], media_g: [450, 600], desviacion_g: [0.5, 40],
        limite_g: [400, 560], recupera_pct: [0, 100], otra_media_g: [450, 600], otra_desviacion_g: [0.5, 40], otra_limite_g: [400, 560] };
    const nombres = { masa_kg: 'queso del lote (kg)', precio_kg: 'precio por kilo', empaque_pct: 'empaque (%)', media_g: 'promedio (g)',
        desviacion_g: 'variación (g)', limite_g: 'rechazo bajo (g)', recupera_pct: 'recuperación (%)', otra_media_g: 'promedio de tu opción',
        otra_desviacion_g: 'variación de tu opción', otra_limite_g: 'rechazo de tu opción' };
    for (const [k, [min, max]] of Object.entries(rangos)) {
        if (entrada[k] !== undefined && entrada[k] !== null) por[k] = entre(entrada[k], min, max, nombres[k]);
    }
    const base = { masa_g: por.masa_kg * 1000, precio_pieza: por.precio_kg * 0.5, empaque_fraccion: por.empaque_pct / 100,
        media_g: por.media_g, desviacion_g: por.desviacion_g, limite_g: por.limite_g };
    const otra = { media_g: por.otra_media_g, desviacion_g: por.otra_desviacion_g, limite_g: por.otra_limite_g };
    const r = por.recupera_pct / 100;
    const partida = peso.simular({ ...base, recupera: r });
    const tuya = peso.simular({ ...base, ...otra, recupera: r });
    return {
        entrada: por, especificacion: e, metal_sale_separado: separado,
        partida: { ...partida, legal: peso.legalEsperado(base, e, partida.piezas) },
        tu_opcion: { ...tuya, frente_a_partida: tuya.valor - partida.valor, equilibrio: peso.puntoDeEquilibrio(base, otra),
            gana_sin_recuperar: peso.simular({ ...base, ...otra, recupera: 0 }).valor > peso.simular({ ...base, recupera: 0 }).valor,
            legal: peso.legalEsperado({ ...base, ...otra }, e, tuya.piezas) },
        opciones: peso.tablaOpciones(base, e), recuperaciones: peso.RECUPERACIONES,
        turnos: pesoPorTurno(datos, (await historiaDeTarifas(pool)).en)
    };
}

// ───────────── Pruebas del detector y del expulsor ─────────────
async function listarVerificaciones(pool) {
    return (await pool.query(`SELECT v.equipo, v.resultado, v.hecha_en, v.nota, x.nombre AS persona,
            (SELECT h.numero FROM mes.dato_en_papel d JOIN mes.hoja_papel h ON h.id = d.hoja WHERE d.tabla = 'verificacion' AND d.registro = v.num::text) AS hoja
        FROM mes.verificacion v JOIN mes.persona x ON x.id = v.persona ORDER BY v.hecha_en DESC, v.num DESC LIMIT 50`)).rows;
}

// `hecha_en` llega de la pantalla como fecha y hora de la planta (sin zona) o vacío (= ahora)
async function registrarVerificacion(pool, sesion, pedido) {
    const equipo = String(pedido.equipo), resultado = String(pedido.resultado);
    if (!['DETECTOR', 'EXPULSOR'].includes(equipo)) throw new Rechazo('Escoge qué se probó');
    if (!['CONFORME', 'NO_CONFORME'].includes(resultado)) throw new Rechazo('Escoge el resultado de la prueba');
    const nota = limpio(pedido.nota, 300);
    if (resultado === 'NO_CONFORME' && nota.length < 5) throw new Rechazo('Cuenta qué falló (al menos 5 letras)');
    // sin hora no se anota: de ella depende qué lotes cubre y cuáles retiene si falla otra prueba
    if (!pedido.hecha_en) throw new Rechazo(hojaEnCurso() ? 'Escribe la hora que dice la hoja' : 'Escribe cuándo se hizo la prueba: la hora real, no la de ahora');
    const t = String(pedido.hecha_en);
    if (!/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(t)) throw new Rechazo('La fecha y hora de la prueba no son válidas');
    const cuando = new Date(t + ':00-05:00');                     // hora de Colombia
    if (Number.isNaN(cuando.getTime())) throw new Rechazo('La fecha y hora de la prueba no son válidas');
    if (cuando.getTime() > Date.now() + 5 * 60000) throw new Rechazo('Esa hora todavía no ha llegado');
    try {
        await transaccion(pool, (c) => c.query(`INSERT INTO mes.verificacion (equipo, resultado, hecha_en, persona, nota, origen) VALUES ($1, $2, $3, $4, $5, 'PERSONA')`,
            [equipo, resultado, cuando.toISOString(), sesion.persona, nota || null]));
    } catch (e) { throw comoRechazo(e); }
}

module.exports = { tarifas, pesoPorTurno, CANDADO, transaccion, comoRechazo, limpio, leer, todosLosLotes, listarVerificaciones, registrarVerificacion, metalSaleSeparado, panelPeso, ROLES_PESO, sincronizarLotes, listarLotes, detalle, accionesPara, destinosPermitidos, decidir, disponer, Rechazo, ESTADOS };
