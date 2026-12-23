// Los silos de leche y las cámaras de producto terminado: qué hay dentro, a qué temperatura y qué lotes toca una
// temperatura fuera de rango. En el silo la leche queda MEZCLADA: lo que se saca se reparte entre las partidas que
// había, según cuánto quedaba de cada una. Así, rastrear una ruta llega a todos los quesos que pudieron recibirla.
// Una temperatura fuera de rango se anota y RETIENE lo afectado; solo Calidad lo libera.
'use strict';
const {
    exigir, numero, cual, instante, yaPaso, horaDePlanta, coma, origenDe, parametros, retenerSiHaceFalta, enTransaccion, Rechazo
} = require('./comun');

const SILOS = ['SILO-1', 'SILO-2'];
const CAMARAS = ['CAMARA-1', 'CAMARA-2'];
const TEMPERATURA = 'temp_equipo';
const RESTO = 0.001;                                              // litros: menos que esto es el redondeo del reparto

const litrosDe = (lista) => lista.reduce((s, x) => s + x.queda, 0);
const redondo = (n) => Math.round(n * 1000) / 1000;

// La leche que había en un silo a una hora dada: lo que entró después del último lavado y no se ha gastado
async function contenidoSilo(c, silo, hasta) {
    const r = await c.query(`WITH lavado AS (SELECT max(inicio) AS t FROM mes.limpieza WHERE equipo = $1 AND fin IS NOT NULL AND fin <= $2),
            actual AS (SELECT DISTINCT ON (unidad) unidad, equipo, en FROM mes.ubicacion_vigente WHERE en <= $2 ORDER BY unidad, en DESC, num DESC)
        SELECT p.id::text AS id, a.en AS entro, p.creada_en AS recibida, mes.impedimento(p.id) AS impedimento,
               p.cantidad::float8 - coalesce((SELECT sum(g.cantidad)::float8 FROM mes.genealogia_vigente g WHERE g.desde = p.id), 0) AS queda
        FROM actual a JOIN mes.unidad p ON p.id = a.unidad CROSS JOIN lavado
        WHERE a.equipo = $1 AND (lavado.t IS NULL OR a.en > lavado.t) ORDER BY a.en, p.id`, [silo, hasta.toISOString()]);
    return r.rows.filter((x) => x.queda > RESTO);
}

// Dónde está anotada hoy una partida o un lote: { num, equipo, en } o null
async function ubicacionDe(c, unidad) {
    const r = (await c.query('SELECT num, equipo::text AS equipo, en FROM mes.ubicacion_vigente WHERE unidad::text = $1 ORDER BY en DESC, num DESC LIMIT 1',
        [unidad])).rows[0];
    return r && r.equipo ? r : null;
}

const ubicar = (c, unidad, equipo, en, persona, origen) => c.query(
    'INSERT INTO mes.ubicacion (unidad, equipo, en, persona, origen) VALUES ($1, $2, $3, $4, $5)', [unidad, equipo, en.toISOString(), persona, origen]);

// ───────── silos ─────────
// ¿Pueden haber entrado a un silo «litros» a esa hora? Devuelve lo que había
async function puedeEntrar(c, silo, en, litros) {
    // la mezcla se calcula con lo que había: no se puede meter leche «antes» de algo que ya pasó en ese silo
    const antes = (await c.query(`SELECT greatest((SELECT max(en) FROM mes.carga_silo WHERE silo = $1),
        (SELECT max(fin) FROM mes.limpieza WHERE equipo = $1)) AS t`, [silo])).rows[0].t;
    if (antes && en < antes) throw new Rechazo(`En ${silo} ya se sacó leche o se terminó de lavar a las ${horaDePlanta(antes)}: no puede haber entrado antes`);
    const habia = await contenidoSilo(c, silo, en);
    const capacidad = (await c.query('SELECT capacidad::float8 AS n FROM mes.equipo WHERE id = $1', [silo])).rows[0].n;
    if (litrosDe(habia) + litros > capacidad + RESTO) {
        throw new Rechazo(`${silo} es de ${capacidad} L y ya tiene ${Math.round(litrosDe(habia))}: no caben ${Math.round(litros)} L más. Revisa los litros o el silo`);
    }
    return habia;
}

// Mete una partida de leche en un silo. Devuelve { avisos }
async function entrarASilo(c, { partida, silo, en, persona, origen }) {
    const u = (await c.query(`SELECT u.cantidad::float8 - coalesce((SELECT sum(g.cantidad)::float8 FROM mes.genealogia_vigente g WHERE g.desde = u.id), 0) AS queda,
            u.material::text AS material, u.creada_en, mes.impedimento(u.id) AS impedimento
        FROM mes.unidad u WHERE u.id::text = $1 AND u.tipo = 'PARTIDA'`, [partida])).rows[0];
    if (!u || u.material !== 'LECHE') throw new Rechazo('Escoge una partida de leche');
    if (en < u.creada_en) throw new Rechazo(`${partida} se recibió después de esa hora`);
    if (u.queda <= RESTO) throw new Rechazo(`De ${partida} ya no queda leche`);
    const ya = await ubicacionDe(c, partida);
    if (ya) throw new Rechazo(`${partida} ya está anotada en ${ya.equipo}: si quedó mal, corrígelo en «Rastreo y despacho»`);
    const habia = await puedeEntrar(c, silo, en, u.queda);
    const avisos = [];
    if (!habia.length) {
        const uso = (await c.query(`SELECT greatest((SELECT max(en) FROM mes.carga_silo WHERE silo = $1 AND en <= $2),
                (SELECT max(en) FROM mes.ubicacion_vigente WHERE equipo = $1 AND en <= $2)) AS uso,
            (SELECT max(inicio) FROM mes.limpieza WHERE equipo = $1 AND fin <= $2) AS lavado`, [silo, en.toISOString()])).rows[0];
        if (uso.uso && !(uso.lavado && uso.lavado >= uso.uso)) avisos.push(`${silo} no tiene lavado anotado desde la última vez que se usó`);
    }
    await ubicar(c, partida, silo, en, persona, origen);
    if (u.impedimento) avisos.push(`${partida} ${u.impedimento}: toda la leche de ${silo} queda sin poderse usar`);
    return { avisos };
}

async function pasarASilo(pool, sesion, d, opciones) {
    exigir(sesion, 'recibir');
    const silo = cual(d.silo, SILOS, 'Escoge el silo');
    const en = yaPaso(instante(d.hora)), origen = origenDe(opciones);
    return enTransaccion(pool, (c) => entrarASilo(c, { partida: String(d.partida), silo, en, persona: sesion.persona, origen }));
}

// Las temperaturas fuera de rango que le tocaron a la leche que se saca de un silo a una hora
async function calorEnSilo(c, silo, desde, hasta, maximo) {
    return (await c.query(`SELECT l.valor::float8 AS valor, l.en FROM mes.lectura l
        WHERE l.equipo = $1 AND l.variable = $2 AND l.unidad IS NULL AND l.valor > $3 AND l.en >= $4 AND l.en <= $5
          AND NOT EXISTS (SELECT 1 FROM mes.limpieza x WHERE x.equipo = l.equipo AND x.inicio > l.en AND x.inicio <= $5)
        ORDER BY l.en`, [silo, TEMPERATURA, maximo, desde.toISOString(), hasta.toISOString()])).rows;
}

const motivoSilo = (silo, r, maximo) => `Leche de ${silo} a ${coma(r.valor)} °C el ${horaDePlanta(r.en)} (máximo ${coma(maximo)} °C)`;

/* Lo que se saca de los silos para un lote de tina. pedidos: [{ silo, litros }]. No guarda nada: devuelve
   { partes: [{ id, litros }], cargas: [{ silo, litros }], fallas: [motivos para retener el lote] } */
async function repartir(c, pedidos, en, p) {
    const partes = [], cargas = [], fallas = [];
    for (const x of pedidos) {
        const habia = await contenidoSilo(c, x.silo, en), total = litrosDe(habia);
        if (!habia.length) throw new Rechazo(`A esa hora no hay leche anotada en ${x.silo}`);
        if (x.litros > total + RESTO) throw new Rechazo(`En ${x.silo} solo hay ${Math.round(total)} L`);
        const mala = habia.find((y) => y.impedimento);
        if (mala) throw new Rechazo(`No se puede sacar leche de ${x.silo}: está mezclada con ${mala.id}, que ${mala.impedimento}`);
        let falta = x.litros;
        habia.forEach((y, i) => {
            const parte = redondo(Math.min(y.queda, i === habia.length - 1 ? falta : x.litros * y.queda / total));
            falta = redondo(falta - parte);
            if (parte > 0) partes.push({ id: y.id, litros: parte, silo: x.silo });
        });
        cargas.push({ silo: x.silo, litros: x.litros });
        const calor = await calorEnSilo(c, x.silo, habia[0].entro, en, p.silo_temp_max_c);
        if (calor.length) fallas.push(motivoSilo(x.silo, calor.reduce((a, b) => (b.valor > a.valor ? b : a)), p.silo_temp_max_c));
    }
    return { partes, cargas, fallas };
}

// ───────── cámaras ─────────
// Los lotes que estaban en una cámara a una hora dada (sin los que ya se habían despachado completos)
async function lotesEnCamara(c, camara, hasta) {
    return (await c.query(`SELECT a.unidad::text AS id, a.en AS entro,
            u.cantidad::float8 - coalesce((SELECT sum(d.cantidad)::float8 FROM mes.despacho_vigente d WHERE d.unidad = u.id AND d.en <= $2), 0) AS quedan
        FROM (SELECT DISTINCT ON (unidad) unidad, equipo, en FROM mes.ubicacion_vigente WHERE en <= $2 ORDER BY unidad, en DESC, num DESC) a
        JOIN mes.unidad u ON u.id = a.unidad
        WHERE a.equipo = $1 ORDER BY a.en, a.unidad`, [camara, hasta.toISOString()])).rows.filter((x) => x.quedan === null || x.quedan > 0);
}

const motivoCamara = (camara, r, p) => `${camara} a ${coma(r.valor)} °C el ${horaDePlanta(r.en)} (de ${coma(p.camara_temp_min_c)} a ${coma(p.camara_temp_max_c)} °C)`;

// Al guardar un lote en una cámara con una hora pasada, le tocan las temperaturas ya anotadas desde entonces
async function revisarCamara(c, lote, camara, desde, p) {
    const malas = (await c.query(`SELECT l.valor::float8 AS valor, l.en FROM mes.lectura l
        WHERE l.equipo = $1 AND l.variable = $2 AND l.unidad IS NULL AND (l.valor < $3 OR l.valor > $4) AND l.en >= $5 ORDER BY l.en`,
    [camara, TEMPERATURA, p.camara_temp_min_c, p.camara_temp_max_c, desde.toISOString()])).rows;
    for (const r of malas) {
        if ((await lotesEnCamara(c, camara, r.en)).some((x) => x.id === lote)) {
            return (await retenerSiHaceFalta(c, lote, motivoCamara(camara, r, p), new Date())) ? [motivoCamara(camara, r, p)] : [];
        }
    }
    return [];
}

async function guardarEnCamara(pool, sesion, d, opciones) {
    exigir(sesion, 'ubicar');
    const camara = cual(d.camara, CAMARAS, 'Escoge la cámara');
    const en = yaPaso(instante(d.hora)), origen = origenDe(opciones);
    return enTransaccion(pool, async (c) => {
        const lote = String(d.lote);
        const u = (await c.query(`SELECT u.cantidad::float8 AS cantidad, coalesce((SELECT sum(x.cantidad)::float8 FROM mes.despacho_vigente x WHERE x.unidad = u.id), 0) AS ido
            FROM mes.unidad u WHERE u.id::text = $1 AND u.tipo = 'LOTE_PRODUCTO'`, [lote])).rows[0];
        if (!u) throw new Rechazo('Escoge un lote empacado');
        if (u.cantidad !== null && u.ido >= u.cantidad) throw new Rechazo('Ese lote ya se despachó completo');
        const ya = await ubicacionDe(c, lote);
        if (ya && ya.equipo === camara) throw new Rechazo(`${lote} ya está anotado en ${camara}`);
        if (ya && en < ya.en) throw new Rechazo(`Ese lote entró a ${ya.equipo} a las ${horaDePlanta(ya.en)}: la hora no puede ser anterior`);
        await ubicar(c, lote, camara, en, sesion.persona, origen);
        return { retenido: await revisarCamara(c, lote, camara, en, await parametros(c)) };
    });
}

// ───────── temperatura de un silo o de una cámara ─────────
// Devuelve { fuera, retenidos: [lotes que quedaron retenidos ahora] }
async function anotarTemperatura(pool, sesion, d, opciones) {
    exigir(sesion, 'medir');
    const equipo = cual(d.equipo, [...SILOS, ...CAMARAS], 'Escoge el silo o la cámara');
    const valor = numero(d.temperatura_c, -30, 45, 'temperatura');
    const en = yaPaso(instante(d.hora)), origen = origenDe(opciones);
    return enTransaccion(pool, async (c) => {
        const p = await parametros(c);
        await c.query(`INSERT INTO mes.lectura (variable, valor, unidad_medida, equipo, persona, origen, en) VALUES ($1, $2, '°C', $3, $4, $5, $6)`,
            [TEMPERATURA, valor, equipo, sesion.persona, origen, en.toISOString()]);
        const retenidos = [];
        if (SILOS.includes(equipo)) {
            if (valor <= p.silo_temp_max_c) return { fuera: false, retenidos };
            // lo que ya se sacó después de esa hora llevaba leche que estaba ahí en ese momento y no se había lavado el silo
            const tinas = (await c.query(`SELECT DISTINCT k.unidad::text AS id FROM mes.carga_silo k
                WHERE k.silo = $1 AND k.en >= $2
                  AND EXISTS (SELECT 1 FROM mes.genealogia_vigente g JOIN mes.ubicacion_vigente u ON u.unidad = g.desde AND u.equipo = k.silo AND u.en <= $2
                              WHERE g.hacia = k.unidad)
                  AND NOT EXISTS (SELECT 1 FROM mes.limpieza x WHERE x.equipo = k.silo AND x.inicio > $2 AND x.inicio <= k.en)
                ORDER BY 1`, [equipo, en.toISOString()])).rows.map((x) => x.id);
            for (const t of tinas) if (await retenerSiHaceFalta(c, t, motivoSilo(equipo, { valor, en }, p.silo_temp_max_c), new Date())) retenidos.push(t);
            return { fuera: true, retenidos };
        }
        if (valor >= p.camara_temp_min_c && valor <= p.camara_temp_max_c) return { fuera: false, retenidos };
        for (const x of await lotesEnCamara(c, equipo, en)) {
            if (await retenerSiHaceFalta(c, x.id, motivoCamara(equipo, { valor, en }, p), new Date())) retenidos.push(x.id);
        }
        return { fuera: true, retenidos };
    });
}

// Lo que muestra la pestaña «Silos y cámaras»
async function panelDepositos(pool) {
    const ahora = new Date();
    const equipos = (await pool.query('SELECT id::text AS id, nombre, clase, capacidad::float8 AS capacidad FROM mes.equipo WHERE clase IS NOT NULL ORDER BY id')).rows;
    const temps = (await pool.query(`SELECT * FROM (SELECT l.equipo::text AS equipo, l.valor::float8 AS valor, l.en, l.origen::text AS origen, x.nombre AS persona,
            row_number() OVER (PARTITION BY l.equipo ORDER BY l.en DESC, l.num DESC) AS n
        FROM mes.lectura l LEFT JOIN mes.persona x ON x.id = l.persona WHERE l.variable = $1 AND l.unidad IS NULL) t WHERE n <= 5 ORDER BY equipo, n`,
    [TEMPERATURA])).rows;
    const silos = [], camaras = [];
    for (const e of equipos) {
        const base = { id: e.id, nombre: e.nombre, temperaturas: temps.filter((x) => x.equipo === e.id) };
        if (e.clase === 'SILO') {
            const partidas = await contenidoSilo(pool, e.id, ahora);
            const bloqueo = partidas.find((x) => x.impedimento);
            silos.push({ ...base, capacidad: e.capacidad, litros: litrosDe(partidas), partidas, bloqueo: bloqueo ? `${bloqueo.id} ${bloqueo.impedimento}` : null });
        } else {
            const dentro = await lotesEnCamara(pool, e.id, ahora);
            const datos = (await pool.query(`SELECT u.id::text AS id, coalesce(p.nombre, 'Producto sin identificar') AS producto, u.vence::text AS vence, c.estado,
                    coalesce(u.vence < (now() AT TIME ZONE 'America/Bogota')::date, false) AS vencido
                FROM mes.unidad u LEFT JOIN mes.producto p ON p.id = u.producto LEFT JOIN mes.estado_calidad c ON c.unidad = u.id
                WHERE u.id::text = ANY($1)`, [dentro.map((x) => x.id)])).rows;
            // sale primero lo que vence primero
            const lotes = dentro.map((x) => ({ ...x, ...datos.find((y) => y.id === x.id) }))
                .sort((a, b) => String(a.vence || '9999').localeCompare(String(b.vence || '9999')) || a.id.localeCompare(b.id));
            camaras.push({ ...base, lotes });
        }
    }
    // leche aceptada que todavía no está en ningún silo ni se ha usado
    const sueltas = (await pool.query(`SELECT u.id::text AS id, o.referencia, mes.impedimento(u.id) AS impedimento,
            u.cantidad::float8 - coalesce((SELECT sum(g.cantidad)::float8 FROM mes.genealogia_vigente g WHERE g.desde = u.id), 0) AS queda
        FROM mes.unidad u LEFT JOIN mes.partida_origen o ON o.unidad = u.id
        WHERE u.tipo = 'PARTIDA' AND u.material = 'LECHE'
          AND NOT EXISTS (SELECT 1 FROM mes.ubicacion_vigente x WHERE x.unidad = u.id AND x.equipo IS NOT NULL)
        ORDER BY u.creada_en DESC, u.id DESC LIMIT 40`)).rows.filter((x) => x.queda > RESTO);
    // lotes empacados con piezas por despachar que no están anotados en ninguna cámara
    const sinCamara = (await pool.query(`SELECT u.id::text AS id, coalesce(p.nombre, 'Producto sin identificar') AS producto
        FROM mes.unidad u LEFT JOIN mes.producto p ON p.id = u.producto
        WHERE u.tipo = 'LOTE_PRODUCTO'
          AND NOT EXISTS (SELECT 1 FROM mes.ubicacion_vigente x WHERE x.unidad = u.id AND x.equipo IS NOT NULL)
          AND (u.cantidad IS NULL OR u.cantidad > coalesce((SELECT sum(d.cantidad) FROM mes.despacho_vigente d WHERE d.unidad = u.id), 0))
        ORDER BY u.vence NULLS LAST, u.id LIMIT 60`)).rows;
    return { silos, camaras, leche_sin_silo: sueltas, sin_camara: sinCamara };
}

module.exports = { SILOS, CAMARAS, TEMPERATURA, contenidoSilo, ubicacionDe, puedeEntrar, entrarASilo, pasarASilo, repartir, lotesEnCamara, revisarCamara, guardarEnCamara,
    anotarTemperatura, panelDepositos };
