// De la leche al queso empacado: recibir, abrir el lote de tina con su receta, seguir sus pasos, enlazarlo con el
// lote empacado y despachar. Campesino (Q1), doble crema (Q2) y mozzarella (Q3): lo que cambia entre ellos está en la base.
// Todo lo anotado queda en la historia; quién lo hizo sale de la sesión, nunca de lo que mande el navegador.
'use strict';
const {
    ROLES, exigir, numero, texto, escoger, cual, vacio, instante, yaPaso, diaDePlanta, origenDe, parametros, lectura, retener,
    enTransaccion, Rechazo, comoRechazo
} = require('./comun');
const depositos = require('./depositos');

// Qué controles de la leche no se cumplen (función pura)
function evaluarLeche(x, p) {
    const fallas = [];
    const g = (n) => String(n).replace('.', ',');
    if (x.temperatura_c > p.leche_temperatura_max_c) fallas.push(`llegó a ${g(x.temperatura_c)} °C (máximo ${g(p.leche_temperatura_max_c)})`);
    if (x.acidez_pct < p.leche_acidez_min_pct || x.acidez_pct > p.leche_acidez_max_pct) {
        fallas.push(`acidez ${g(x.acidez_pct)} % (de ${g(p.leche_acidez_min_pct)} a ${g(p.leche_acidez_max_pct)})`);
    }
    if (x.densidad < p.leche_densidad_min || x.densidad > p.leche_densidad_max) {
        fallas.push(`densidad ${g(x.densidad)} (de ${g(p.leche_densidad_min)} a ${g(p.leche_densidad_max)})`);
    }
    if (x.alcohol !== 'ESTABLE') fallas.push('no pasó la prueba de alcohol');
    if (x.antibioticos !== 'NEGATIVO') fallas.push('antibióticos POSITIVO');
    if (x.adulteracion !== 'NEGATIVO') fallas.push('prueba de adulteración positiva');
    return fallas;
}

const PREFIJO = { CULTIVO_MESOFILO: 'CULTIVO', CULTIVO_TERMOFILO: 'TERMOFILO', CACL2: 'CACL2', CUAJO: 'CUAJO', CREMA: 'CREMA', SAL: 'SAL' };
const INSUMOS = Object.keys(PREFIJO);
const NOMBRE_INSUMO = { CULTIVO_MESOFILO: 'cultivo mesófilo', CULTIVO_TERMOFILO: 'cultivo termófilo', CACL2: 'cloruro de calcio', CUAJO: 'cuajo', CREMA: 'crema', SAL: 'sal' };
const QUESOS = { Q1: 'campesino', Q2: 'doble crema', Q3: 'mozzarella' };
const MAX_TINA = 5000;
const EMPAQUE_E17 = 'Empaque (E17)';
const PASO_VERIFICAR = 'Verificar la tina';
const TINAS = ['TQ-301', 'TQ-302', 'TQ-303'];
// los equipos de la quesería con lavado en el sitio (circuitos A y B del desglose del proceso)
const EQUIPOS_CIP = [...depositos.SILOS, 'HX-104', ...TINAS, 'AC-311', 'AC-312', 'HI-306'];
const DESTINOS_SUERO = ['PORCICULTORES', 'ENFRIADO', 'OTRO'];

async function nuevoId(c, prefijo, cuando) {
    const dia = diaDePlanta(cuando).replace(/-/g, '').slice(2);
    const base = `${prefijo}-${dia}-`;
    const n = (await c.query('SELECT count(*)::int AS n FROM mes.unidad WHERE id::text LIKE $1', [base + '%'])).rows[0].n;
    return base + String(n + 1).padStart(2, '0');
}

// ───────── leche e insumos ─────────
async function recibirLeche(pool, sesion, d, opciones) {
    exigir(sesion, 'recibir');
    const x = {
        ruta: texto(d.ruta, 'ruta o productor'), litros: numero(d.litros, 1, 40000, 'litros'),
        temperatura_c: numero(d.temperatura_c, -2, 40, 'temperatura'), acidez_pct: numero(d.acidez_pct, 0.01, 1, 'acidez'),
        densidad: numero(d.densidad, 0.9, 1.2, 'densidad'), grasa_pct: numero(d.grasa_pct, 0.1, 12, 'grasa'),
        proteina_pct: numero(d.proteina_pct, 0.1, 10, 'proteína'), alcohol: escoger(d.alcohol, ['ESTABLE', 'INESTABLE'], 'alcohol'),
        antibioticos: escoger(d.antibioticos, ['NEGATIVO', 'POSITIVO'], 'antibióticos'),
        adulteracion: escoger(d.adulteracion, ['NEGATIVO', 'POSITIVO'], 'adulteración')
    };
    const en = instante(d.hora), origen = origenDe(opciones);
    const silo = vacio(d.silo) ? null : cual(d.silo, depositos.SILOS, 'Escoge a qué silo entró la leche');
    return enTransaccion(pool, async (c) => {
        const fallas = evaluarLeche(x, await parametros(c));
        const id = await nuevoId(c, 'LECHE', en);
        await c.query(`INSERT INTO mes.unidad (id, tipo, material, cantidad, unidad_medida, origen, creada_en)
                       VALUES ($1, 'PARTIDA', 'LECHE', $2, 'L', $3, $4)`, [id, x.litros, origen, en.toISOString()]);
        const controles = [['temperatura_llegada', x.temperatura_c, '°C'], ['acidez', x.acidez_pct, '% ác. láctico'], ['densidad', x.densidad, 'g/mL'],
            ['grasa', x.grasa_pct, '%'], ['proteina', x.proteina_pct, '%'], ['alcohol_estable', x.alcohol === 'ESTABLE' ? 1 : 0, 'sí=1'],
            ['antibioticos_positivo', x.antibioticos === 'POSITIVO' ? 1 : 0, 'sí=1'], ['adulteracion_positiva', x.adulteracion === 'POSITIVO' ? 1 : 0, 'sí=1']];
        for (const [variable, valor, medida] of controles) await lectura(c, id, variable, valor, medida, en, sesion.persona, origen);
        await c.query('INSERT INTO mes.partida_origen (unidad, referencia) VALUES ($1, $2)', [id, x.ruta]);
        if (fallas.length) await retener(c, id, 'Recepción: ' + fallas.join('; '), en);
        // la leche que no pasa los controles no se manda al silo: si de todos modos entró, se anota aparte y bloquea el silo
        if (!silo || fallas.length) return { id, aceptada: !fallas.length, fallas, silo: null, avisos: [] };
        const r = await depositos.entrarASilo(c, { partida: id, silo, en, persona: sesion.persona, origen });
        return { id, aceptada: true, fallas, silo, avisos: r.avisos };
    });
}

async function registrarInsumo(pool, sesion, d, opciones) {
    exigir(sesion, 'recibir');
    const material = escoger(d.material, INSUMOS, 'insumo');
    const cantidad = numero(d.cantidad, 0.001, 1000000, 'cantidad');
    const loteProveedor = texto(d.lote_proveedor, 'lote del proveedor', 40);
    const vence = /^\d{4}-\d{2}-\d{2}$/.test(String(d.vence)) ? String(d.vence) : null;
    if (!vence) throw new Rechazo('Falta la fecha de vencimiento');
    const en = instante(d.hora), origen = origenDe(opciones);
    return enTransaccion(pool, async (c) => {
        const id = await nuevoId(c, PREFIJO[material], en);
        await c.query(`INSERT INTO mes.unidad (id, tipo, material, cantidad, unidad_medida, vence, origen, creada_en)
                       SELECT $1, 'PARTIDA', id, $2, unidad_medida, $3, $4, $5 FROM mes.material WHERE id = $6`,
        [id, cantidad, vence, origen, en.toISOString(), material]);
        await c.query('INSERT INTO mes.partida_origen (unidad, referencia) VALUES ($1, $2)', [id, loteProveedor]);
        return { id };
    });
}

// ───────── receta ─────────
async function aprobarReceta(pool, sesion, d) {
    exigir(sesion, 'aprobar');
    try {
        const r = await pool.query(`UPDATE mes.receta SET estado = 'aprobada', aprobada_por = $1, aprobada_en = now()
                                    WHERE id = $2 AND version = $3 AND estado = 'borrador'`, [sesion.persona, String(d.receta), Number(d.version) || 0]);
        if (!r.rowCount) throw new Rechazo('Esa receta no está en borrador');
    } catch (e) { throw comoRechazo(e); }
}

// ───────── lote de tina ─────────
const disponible = async (c, id) => (await c.query(
    `SELECT u.cantidad::float8 - coalesce((SELECT sum(g.cantidad)::float8 FROM mes.genealogia_vigente g WHERE g.desde = u.id), 0) AS queda,
            u.material::text AS material, u.unidad_medida, u.vence::text AS vence, mes.impedimento(u.id) AS impedimento, u.creada_en
     FROM mes.unidad u WHERE u.id::text = $1 AND u.tipo = 'PARTIDA'`, [id])).rows[0];

// Grasa y proteína de la leche ya ajustada, en la tina: las dos o ninguna. Sirven para el rendimiento teórico.
function analisisDe(d) {
    const vacio = (x) => x === undefined || x === null || x === '';
    if (vacio(d.grasa_tina) && vacio(d.proteina_tina)) return null;
    return { grasa: numero(d.grasa_tina, 0.1, 12, 'grasa de la leche en la tina'), proteina: numero(d.proteina_tina, 0.1, 10, 'proteína de la leche en la tina') };
}
async function anotarAnalisis(c, lote, a, en, persona, origen) {
    if (!a) return;
    await lectura(c, lote, 'grasa_tina', a.grasa, '%', en, persona, origen);
    await lectura(c, lote, 'proteina_tina', a.proteina, '%', en, persona, origen);
}

// d.producto: Q1, Q2 o Q3 · d.silos: [{ silo, litros }] y/o d.leches: [{ id, litros }] · d.insumos: [id] · pasteurización: temperatura mínima y segundos
async function abrirLoteTina(pool, sesion, d, opciones) {
    exigir(sesion, 'producir');
    const producto = d.producto === undefined ? 'Q1' : escoger(d.producto, Object.keys(QUESOS), 'queso');
    const directas = (Array.isArray(d.leches) ? d.leches : []).filter((x) => x && x.id)
        .map((x) => ({ id: String(x.id), litros: numero(x.litros, 1, 5000, 'litros de cada leche') }));
    const deSilos = (Array.isArray(d.silos) ? d.silos : []).filter((x) => x && x.silo)
        .map((x) => ({ silo: cual(x.silo, depositos.SILOS, 'Escoge de qué silo sale la leche'), litros: numero(x.litros, 1, 5000, 'litros de cada silo') }));
    if (!directas.length && !deSilos.length) throw new Rechazo('Escoge de qué leche sale el lote');
    if (new Set(directas.map((x) => x.id)).size !== directas.length) throw new Rechazo('La misma leche está dos veces');
    if (new Set(deSilos.map((x) => x.silo)).size !== deSilos.length) throw new Rechazo('El mismo silo está dos veces');
    // d.insumos: [{ id, cantidad }] — lo que de verdad se usó de cada partida
    const insumos = (Array.isArray(d.insumos) ? d.insumos : []).filter(Boolean)
        .map((x) => (typeof x === 'object' ? { id: String(x.id), cantidad: x.cantidad } : { id: String(x) }));
    if (new Set(insumos.map((x) => x.id)).size !== insumos.length) throw new Rechazo('La misma partida de insumo está dos veces');
    const temp = numero(d.pasteurizacion_c, 0, 120, 'temperatura de pasteurización');
    const seg = numero(d.pasteurizacion_s, 0, 3600, 'segundos de retención');
    const litros = [...directas, ...deSilos].reduce((s, x) => s + x.litros, 0);
    if (litros > MAX_TINA) throw new Rechazo('La tina es de 5.000 L');
    const en = instante(d.hora), origen = origenDe(opciones);
    const salida = d.salida_silo ? instante(d.salida_silo) : null;
    if (salida && salida > en) throw new Rechazo('La leche no puede salir del silo después de abrir el lote');
    const finPasteurizacion = d.pasteurizacion_fin ? yaPaso(instante(d.pasteurizacion_fin)) : null;
    if (finPasteurizacion && salida && finPasteurizacion < salida) throw new Rechazo('La pasteurización no puede terminar antes de que la leche salga del silo');
    const analisis = analisisDe(d);
    return enTransaccion(pool, async (c) => {
        const p = await parametros(c);
        const receta = (await c.query(`SELECT r.id::text AS id, r.version, p.tina::text AS tina FROM mes.receta r JOIN mes.producto p ON p.id = r.producto
            WHERE r.producto = $1 AND r.estado = 'aprobada' ORDER BY r.version DESC LIMIT 1`, [producto])).rows[0];
        if (!receta) throw new Rechazo(`La receta de ${QUESOS[producto]} no está aprobada: Calidad debe aprobarla primero`);
        const alAbrir = (await c.query(`SELECT material::text AS material FROM mes.receta_ingrediente WHERE receta = $1 AND version = $2 AND momento = 'INICIO'`,
            [receta.id, receta.version])).rows.map((x) => x.material);
        // de cada silo se saca la mezcla que había: se reparte entre sus partidas
        const mezcla = await depositos.repartir(c, deSilos, salida || en, p);
        for (const x of mezcla.partes) {
            if (directas.some((y) => y.id === x.id)) throw new Rechazo(`${x.id} está en ${x.silo}: no la escojas también por fuera`);
        }
        for (const l of directas) {
            const donde = await depositos.ubicacionDe(c, l.id);
            if (donde) throw new Rechazo(`${l.id} entró a ${donde.equipo}: saca la leche del silo (si el silo ya se lavó, esa leche ya no está en él)`);
        }
        const leches = [...mezcla.partes, ...directas];
        for (const l of leches) {
            const u = await disponible(c, l.id);
            if (!u || u.material !== 'LECHE') throw new Rechazo(`${l.id} no es una partida de leche`);
            if (u.impedimento) throw new Rechazo(`No se puede cargar ${l.id}: ${u.impedimento}`);
            if (l.litros > u.queda + 1e-6) throw new Rechazo(`De ${l.id} solo quedan ${Math.round(u.queda)} L`);
            if (en < u.creada_en) throw new Rechazo(`${l.id} se recibió después de la hora del lote`);
            if (salida && salida < u.creada_en) throw new Rechazo(`${l.id} no había llegado a la hora en que dices que salió del silo`);
        }
        const vistos = new Set();
        for (const x of insumos) {
            const i = x.id, u = await disponible(c, i);
            if (!u || u.material === 'LECHE') throw new Rechazo(`${i} no es una partida de insumo`);
            if (u.impedimento) throw new Rechazo(`No se puede usar ${i}: ${u.impedimento}`);
            if (u.vence && u.vence < diaDePlanta(en)) throw new Rechazo(`${i} está vencido`);
            if (!alAbrir.includes(u.material)) throw new Rechazo(`${i} no entra al abrir un lote de ${QUESOS[producto]}`);
            if (x.cantidad === undefined || x.cantidad === null || x.cantidad === '') throw new Rechazo(`Escribe cuánto usaste de ${i}`);
            x.cantidad = numero(x.cantidad, 0.001, 100000, 'cantidad de ' + NOMBRE_INSUMO[u.material]);
            if (x.cantidad > u.queda + 1e-6) throw new Rechazo(`De ${i} solo quedan ${String(u.queda).replace('.', ',')} ${u.unidad_medida}`);
            x.medida = u.unidad_medida;
            vistos.add(u.material);
        }
        const faltan = alAbrir.filter((m) => !vistos.has(m));
        if (faltan.length) throw new Rechazo('Falta escoger la partida de: ' + faltan.map((m) => NOMBRE_INSUMO[m]).sort().join(', '));
        const id = await nuevoId(c, 'TINA-' + producto, en);
        await c.query(`INSERT INTO mes.unidad (id, tipo, producto, equipo, origen, creada_en) VALUES ($1, 'LOTE_MATERIAL', $2, $3, $4, $5)`,
            [id, producto, receta.tina, origen, en.toISOString()]);
        await c.query(`INSERT INTO mes.receta_control (unidad, receta, version, equipo, litros, persona, en) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
            [id, receta.id, receta.version, receta.tina, litros, sesion.persona, en.toISOString()]);
        for (const l of [...leches.map((x) => ({ id: x.id, cantidad: x.litros, medida: 'L' })), ...insumos]) {
            await c.query(`INSERT INTO mes.genealogia (desde, hacia, cantidad, unidad_medida, registrado_por, origen, en) VALUES ($1, $2, $3, $4, $5, $6, $7)`,
                [l.id, id, l.cantidad, l.medida, sesion.persona, origen, en.toISOString()]);
        }
        for (const x of mezcla.cargas) {
            await c.query('INSERT INTO mes.carga_silo (unidad, silo, litros, persona, origen, en) VALUES ($1, $2, $3, $4, $5, $6)',
                [id, x.silo, x.litros, sesion.persona, origen, (salida || en).toISOString()]);
        }
        await lectura(c, id, 'pasteurizacion_temperatura', temp, '°C', en, sesion.persona, origen);
        await lectura(c, id, 'pasteurizacion_retencion', seg, 's', en, sesion.persona, origen);
        const fallas = [];
        if (temp < p.pasteurizacion_min_c) fallas.push(`pasteurizó a ${temp} °C (mínimo ${p.pasteurizacion_min_c})`);
        if (seg < p.pasteurizacion_min_s) fallas.push(`retención de ${seg} s (mínimo ${p.pasteurizacion_min_s})`);
        // C-08: pasteurización bajo el límite → retener
        if (fallas.length) await retener(c, id, 'Pasteurización: ' + fallas.join('; '), en);
        if (salida) await lectura(c, id, 'salida_silo', 0, 'hora', salida, sesion.persona, origen);
        if (finPasteurizacion) await lectura(c, id, 'pasteurizacion_fin', 0, 'hora', finPasteurizacion, sesion.persona, origen);
        // el silo estuvo caliente mientras guardaba esta leche: el lote se hace, pero queda retenido
        if (mezcla.fallas.length) await retener(c, id, mezcla.fallas.join('; '), en);
        await anotarAnalisis(c, id, analisis, en, sesion.persona, origen);
        // leche pasada de su tiempo en silo: se anota y se retiene el lote. Cuenta hasta que salió del silo si se anotó
        const viejas = (await c.query(`SELECT id::text AS id FROM mes.unidad WHERE id::text = ANY($1) AND $2::timestamptz - creada_en > make_interval(hours => $3)`,
            [leches.map((l) => l.id), (salida || en).toISOString(), p.silo_max_h])).rows;
        if (viejas.length) await retener(c, id, `Leche con más de ${p.silo_max_h} h en silo: ${viejas.map((x) => x.id).join(', ')}`, en);
        return {
            id, equipo: receta.tina, retenido: fallas.length > 0 || viejas.length > 0 || mezcla.fallas.length > 0,
            ocupada_por: await lotePorTina(c, receta.tina, en, id)
        };
    });
}

// Lo que falla en la última muestra de acidificación (función pura). Sin muestra también es una falla.
function evaluarAcidez(muestra, p) {
    if (!muestra || muestra.ph === undefined || muestra.ph === null) return ['no hay muestra de pH ni prueba de elasticidad'];
    const g = (n) => String(n).replace('.', ',');
    const fallas = [];
    if (muestra.ph < p.ph_hilado_min || muestra.ph > p.ph_hilado_max) fallas.push(`pH ${g(muestra.ph)} (para hilar va de ${g(p.ph_hilado_min)} a ${g(p.ph_hilado_max)})`);
    if (muestra.elasticidad !== 1) fallas.push('la prueba de elasticidad no fue satisfactoria');
    return fallas;
}

// La última muestra de un lote tomada hasta una hora dada
async function ultimaMuestra(c, lote, desde, hasta) {
    const r = await c.query(`SELECT DISTINCT ON (variable) variable, valor::float8 AS valor, en FROM mes.lectura_vigente
        WHERE unidad::text = $1 AND variable IN ('ph', 'elasticidad') AND en >= $2 AND en <= $3 ORDER BY variable, en DESC, num DESC`,
    [lote, desde.toISOString(), hasta.toISOString()]);
    if (!r.rows.length) return null;
    return Object.fromEntries(r.rows.map((x) => [x.variable, x.valor]));
}

const cremaDe = async (c, lote) => (await c.query(`SELECT g.desde::text AS id, g.cantidad::float8 AS kg FROM mes.genealogia_vigente g
    JOIN mes.unidad u ON u.id = g.desde WHERE g.hacia::text = $1 AND u.material = 'CREMA' ORDER BY g.num`, [lote])).rows;

// Lo que la receta de ese lote pide para terminar un paso
const condicionesDe = async (c, lote, paso) => (await c.query(`SELECT x.codigo, x.paso, x.nombre, x.tipo, x.minimo::float8 AS minimo, x.maximo::float8 AS maximo,
        x.medida, x.material::text AS material
    FROM mes.receta_control k JOIN mes.receta_condicion x ON x.receta = k.receta AND x.version = k.version
    WHERE k.unidad::text = $1 AND ($2::text IS NULL OR x.paso = $2) ORDER BY x.paso, x.orden`, [lote, paso || null])).rows;

const hayDe = async (c, lote, material) => (await c.query(`SELECT 1 FROM mes.genealogia_vigente g JOIN mes.unidad u ON u.id = g.desde
    WHERE g.hacia::text = $1 AND u.material = $2 LIMIT 1`, [lote, material])).rowCount > 0;

// entre qué valores puede caer algo bien escrito, según la medida
const POSIBLE = { '°C': [-5, 120], cm: [0.1, 20], '%': [0, 100] };

// Qué medidas de un paso quedan fuera de la receta (función pura). medidas: [{ nombre, tipo, minimo, maximo, medida, valor }]
function evaluarCondiciones(medidas) {
    const g = (n) => String(n).replace('.', ',');
    const fallas = [];
    for (const m of medidas) {
        if (m.valor === undefined || m.valor === null) continue;
        if (m.tipo === 'RANGO' && (m.valor < m.minimo || m.valor > m.maximo)) {
            fallas.push(`${m.nombre.toLowerCase()} ${g(m.valor)} ${m.medida} (de ${g(m.minimo)} a ${g(m.maximo)})`);
        }
        if (m.tipo === 'MAXIMO' && m.valor >= m.maximo) fallas.push(`${m.nombre.toLowerCase()} ${g(m.valor)} ${m.medida} (debe ser menor de ${g(m.maximo)})`);
    }
    return fallas;
}

// Revisa lo que llega para terminar un paso; sin lo que la receta pide, no se termina
async function medidasDelPaso(c, lote, paso, valores) {
    const medidas = [];
    for (const k of await condicionesDe(c, lote, paso)) {
        if (k.tipo === 'INGREDIENTE') {
            if (!(await hayDe(c, lote, k.material))) throw new Rechazo(`Antes de terminar «${paso}» anota la partida de ${NOMBRE_INSUMO[k.material]} que se usó`);
            continue;
        }
        const v = valores[k.codigo];
        if (k.tipo === 'CONFIRMACION') {
            if (v !== 'SI') throw new Rechazo(`No se termina «${paso}» sin esto: ${k.nombre.toLowerCase()}. Si todavía no, espera y vuelve a revisar`);
            medidas.push({ ...k, valor: 1 });
            continue;
        }
        if (v === undefined || v === null || v === '') throw new Rechazo(`Para terminar «${paso}» falta anotar: ${k.nombre.toLowerCase()}`);
        const [min, max] = POSIBLE[k.medida] || [0, 100000];
        medidas.push({ ...k, valor: numero(v, min, max, k.nombre) });
    }
    return medidas;
}

const pasoEnCurso = async (c, lote) => (await c.query(`SELECT v.fase, v.inicio, f.exige FROM mes.fase_vigente v
    JOIN mes.receta_control k ON k.unidad = v.unidad JOIN mes.receta_fase f ON f.receta = k.receta AND f.version = k.version AND f.nombre = v.fase
    WHERE v.unidad::text = $1 AND v.fin IS NULL`, [lote])).rows[0];

// Cuándo se usó un equipo por última vez antes de una hora, y para qué lote (sin contar el lote «lote»)
function consultaDeUso(equipo) {
    const paso = (filtro) => `SELECT v.fin AS t, v.unidad::text AS lote FROM mes.receta_control k JOIN mes.fase_vigente v ON v.unidad = k.unidad
        JOIN mes.unidad u ON u.id = k.unidad WHERE $1::text IS NOT NULL AND ${filtro} AND v.unidad::text <> $3 AND v.fin <= $2`;
    // tina: cuando se abrió, cuando se verificó para el lote (una limpieza no sirve para dos) y al terminar de cortar
    if (TINAS.includes(equipo)) {
        return `SELECT u.creada_en AS t, u.id::text AS lote FROM mes.receta_control k JOIN mes.unidad u ON u.id = k.unidad
                 WHERE k.equipo = $1 AND u.id::text <> $3 AND u.creada_en <= $2
            UNION ALL SELECT v.fin, v.unidad::text FROM mes.receta_control k JOIN mes.fase_vigente v ON v.unidad = k.unidad
                 WHERE k.equipo = $1 AND v.unidad::text <> $3 AND (v.fase = '${PASO_VERIFICAR}' OR v.fase LIKE 'Coagular%') AND v.fin <= $2`;
    }
    if (depositos.SILOS.includes(equipo)) {
        return `SELECT x.en AS t, x.unidad::text AS lote FROM mes.ubicacion_vigente x WHERE x.equipo = $1 AND x.unidad::text <> $3 AND x.en <= $2
            UNION ALL SELECT k.en, k.unidad::text FROM mes.carga_silo k WHERE k.silo = $1 AND k.unidad::text <> $3 AND k.en <= $2`;
    }
    // por el pasteurizador pasa la leche de todos los lotes
    if (equipo === 'HX-104') {
        return `SELECT u.creada_en AS t, u.id::text AS lote FROM mes.receta_control k JOIN mes.unidad u ON u.id = k.unidad
                 WHERE $1::text IS NOT NULL AND u.id::text <> $3 AND u.creada_en <= $2`;
    }
    if (equipo === 'AC-311') return paso(`v.fase = 'Acidificar' AND u.producto = 'Q2'`);
    if (equipo === 'AC-312') return paso(`v.fase = 'Acidificar' AND u.producto = 'Q3'`);
    return paso(`v.fase LIKE 'Hilar%'`);
}

/* ¿Está limpio un equipo a una hora dada? Vale la última limpieza terminada: conforme y empezada después del último uso.
   Solo las tinas impiden avanzar («Verificar la tina»). En los demás equipos se muestra, porque los documentos no
   dicen cada cuánto hay que lavarlos. */
async function estadoLimpieza(c, equipo, hasta, lote = '') {
    const l = (await c.query(`SELECT inicio, fin, resultado FROM mes.limpieza WHERE equipo = $1 AND fin IS NOT NULL AND fin <= $2 ORDER BY fin DESC, num DESC LIMIT 1`,
        [equipo, hasta.toISOString()])).rows[0] || null;
    const uso = (await c.query(`SELECT x.t, x.lote FROM (${consultaDeUso(equipo)}) x ORDER BY x.t DESC LIMIT 1`, [equipo, hasta.toISOString(), lote])).rows[0] || null;
    const porque = !l ? `no hay ninguna limpieza (CIP) anotada de ${equipo}`
        : l.resultado !== 'CONFORME' ? `la última limpieza de ${equipo} no fue conforme`
            : uso && l.inicio < uso.t ? `${equipo} se usó con ${uso.lote} después de su última limpieza` : null;
    return { lista: !porque, porque, ultima: l, ultimo_uso: uso };
}

/* Qué lote tiene una tina a una hora dada. La toma el lote que termina «Verificar la tina» y la suelta al anotar el corte
   (el paso «Coagular…»), o si Calidad lo destruye. Abrir un lote no la toma: abrirlo es anotar un hecho, también desde el
   papel. ISA-88.01 (4.2.5) parte de que una unidad no trabaja dos lotes a la vez. Que la tina quede libre justo al corte
   es una suposición del MES, la misma de la limpieza: falta que la planta la confirme. */
async function lotePorTina(c, tina, hasta, lote = '') {
    const r = await c.query(`SELECT u.id::text AS lote FROM mes.receta_control k JOIN mes.unidad u ON u.id = k.unidad
        JOIN mes.fase_vigente a ON a.unidad = k.unidad AND a.fase = '${PASO_VERIFICAR}' AND a.fin <= $2
        WHERE k.equipo = $1 AND u.id::text <> $3
          AND NOT EXISTS (SELECT 1 FROM mes.fase_vigente x WHERE x.unidad = k.unidad AND x.fase LIKE 'Coagular%' AND x.fin <= $2)
          AND NOT EXISTS (SELECT 1 FROM mes.estado_calidad e WHERE e.unidad = u.id AND e.estado = 'DESTRUIDO')
        ORDER BY a.fin LIMIT 1`, [tina, hasta.toISOString(), lote]);
    return r.rows[0] ? r.rows[0].lote : null;
}

async function anotarLimpieza(pool, sesion, d, opciones) {
    exigir(sesion, 'limpiar');
    const equipo = cual(d.equipo, EQUIPOS_CIP, 'Escoge qué equipo se lavó');
    const resultado = escoger(d.resultado, ['CONFORME', 'NO_CONFORME'], 'resultado de la limpieza');
    if (!d.inicio || !d.fin) throw new Rechazo('Escribe cuándo empezó y cuándo terminó la limpieza');
    const inicio = instante(d.inicio), fin = yaPaso(instante(d.fin)), origen = origenDe(opciones);
    if (fin <= inicio) throw new Rechazo('La limpieza tiene que terminar después de empezar');
    return enTransaccion(pool, async (c) => {
        // lavar un silo lo vacía en las cuentas: si según lo anotado quedaba leche, se dice
        const sobraba = depositos.SILOS.includes(equipo)
            ? (await depositos.contenidoSilo(c, equipo, inicio)).reduce((s, x) => s + x.queda, 0) : 0;
        await c.query('INSERT INTO mes.limpieza (equipo, inicio, fin, resultado, persona, origen) VALUES ($1, $2, $3, $4, $5, $6)',
            [equipo, inicio.toISOString(), fin.toISOString(), resultado, sesion.persona, origen]);
        return { equipo, sobraba };
    });
}

// Iniciar o terminar un paso de la receta. Cada paso lo confirma una persona (el corte incluido).
// Devuelve { retenido: [motivos] } si al terminarlo el lote quedó retenido.
async function anotarPaso(pool, sesion, d, opciones) {
    exigir(sesion, 'producir');
    const accion = escoger(d.accion, ['iniciar', 'terminar'], 'paso');
    const en = instante(d.hora), origen = origenDe(opciones);
    return enTransaccion(pool, async (c) => {
        const paso = (await c.query(`SELECT f.orden, f.nombre, f.exige FROM mes.receta_control k JOIN mes.receta_fase f ON f.receta = k.receta AND f.version = k.version
                                     WHERE k.unidad::text = $1 AND f.nombre = $2`, [String(d.lote), String(d.paso)])).rows[0];
        if (!paso) throw new Rechazo('Ese paso no es de la receta de ese lote');
        const hechos = (await c.query('SELECT num, fase, inicio, fin FROM mes.fase_vigente WHERE unidad::text = $1', [String(d.lote)])).rows;
        const este = hechos.find((x) => x.fase === paso.nombre);
        const abierto = hechos.find((x) => !x.fin);
        const abierta = (await c.query('SELECT creada_en FROM mes.unidad WHERE id::text = $1', [String(d.lote)])).rows[0].creada_en;
        const ultimo = Math.max(abierta.getTime(), ...hechos.map((x) => (x.fin || x.inicio).getTime()));
        if (en.getTime() < ultimo) throw new Rechazo('La hora es anterior a lo último anotado en este lote');
        if (accion === 'iniciar') {
            if (este) throw new Rechazo('Ese paso ya se anotó');
            if (abierto) throw new Rechazo(`Primero termina «${abierto.fase}»`);
            const siguiente = (await c.query(`SELECT f.nombre FROM mes.receta_control k JOIN mes.receta_fase f ON f.receta = k.receta AND f.version = k.version
                WHERE k.unidad::text = $1 AND NOT EXISTS (SELECT 1 FROM mes.fase_vigente v WHERE v.unidad = k.unidad AND v.fase = f.nombre)
                ORDER BY f.orden LIMIT 1`, [String(d.lote)])).rows[0];
            if (siguiente.nombre !== paso.nombre) throw new Rechazo(`El paso que sigue es «${siguiente.nombre}»`);
            await c.query('INSERT INTO mes.lote_fase (unidad, fase, inicio, persona, origen) VALUES ($1, $2, $3, $4, $5)',
                [String(d.lote), paso.nombre, en.toISOString(), sesion.persona, origen]);
            return { retenido: [] };
        }
        if (!este || este.fin) throw new Rechazo('Ese paso no está en curso');
        // «unidad disponible, limpia y sin limpieza en curso»: sin eso no se avanza (README 6.5)
        if (paso.nombre === PASO_VERIFICAR) {
            const k = (await c.query('SELECT equipo::text AS equipo FROM mes.receta_control WHERE unidad::text = $1', [String(d.lote)])).rows[0];
            const otro = await lotePorTina(c, k.equipo, en, String(d.lote));
            if (otro) throw new Rechazo(`No se puede terminar «${paso.nombre}»: ${k.equipo} todavía tiene el lote ${otro}. Queda libre cuando se anota el corte de ese lote`);
            const l = await estadoLimpieza(c, k.equipo, en, String(d.lote));
            if (!l.lista) throw new Rechazo(`No se puede terminar «${paso.nombre}»: ${l.porque}`);
        }
        let fallas = [];
        if (paso.exige === 'PH_ELASTICIDAD') {
            const muestra = await ultimaMuestra(c, String(d.lote), este.inicio, en);
            if (!muestra) throw new Rechazo(`Antes de terminar «${paso.nombre}» anota el pH y la prueba de elasticidad`);
            fallas = evaluarAcidez(muestra, await parametros(c));
        }
        if (paso.exige === 'CREMA' && !(await cremaDe(c, String(d.lote))).length) {
            throw new Rechazo(`Antes de terminar «${paso.nombre}» anota la crema que se agregó`);
        }
        const medidas = await medidasDelPaso(c, String(d.lote), paso.nombre, d.valores && typeof d.valores === 'object' ? d.valores : {});
        for (const m of medidas) await lectura(c, String(d.lote), m.codigo, m.valor, m.medida || 'sí=1', en, sesion.persona, origen);
        fallas.push(...evaluarCondiciones(medidas));
        await c.query(`INSERT INTO mes.lote_fase (unidad, fase, inicio, fin, persona, origen, corrige, motivo_correccion)
                       VALUES ($1, $2, $3, $4, $5, $6, $7, 'fin del paso')`,
        [String(d.lote), paso.nombre, este.inicio.toISOString(), en.toISOString(), sesion.persona, origen, este.num]);
        // se anota lo que pasó, y si la condición no se cumplió el lote queda retenido para que Calidad decida
        if (fallas.length) {
            const estado = (await c.query('SELECT estado FROM mes.estado_calidad WHERE unidad::text = $1', [String(d.lote)])).rows[0];
            if (!(estado && ['RETENIDO', 'DESTRUIDO'].includes(estado.estado))) await retener(c, String(d.lote), `${paso.nombre}: ${fallas.join('; ')}`, en);
        }
        return { retenido: fallas };
    });
}

// pH y elasticidad mientras se acidifica: se pueden tomar varias muestras; al terminar manda la última
async function anotarMuestra(pool, sesion, d, opciones) {
    exigir(sesion, 'producir');
    const ph = numero(d.ph, 3, 8, 'pH');
    const elasticidad = escoger(d.elasticidad, ['SATISFACTORIA', 'NO_SATISFACTORIA'], 'elasticidad') === 'SATISFACTORIA' ? 1 : 0;
    const en = instante(d.hora), origen = origenDe(opciones);
    return enTransaccion(pool, async (c) => {
        const paso = await pasoEnCurso(c, String(d.lote));
        if (!paso || paso.exige !== 'PH_ELASTICIDAD') throw new Rechazo('Las muestras se anotan mientras el lote se está acidificando');
        if (en < paso.inicio) throw new Rechazo('Esa hora es anterior al inicio de la acidificación');
        const previa = (await c.query(`SELECT max(en) AS en FROM mes.lectura WHERE unidad::text = $1 AND variable = 'ph'`, [String(d.lote)])).rows[0].en;
        if (previa && en <= previa) throw new Rechazo('Ya hay una muestra a esa hora o después: si quedó mal escrita, corrígela');
        await lectura(c, String(d.lote), 'ph', ph, 'pH', en, sesion.persona, origen);
        await lectura(c, String(d.lote), 'elasticidad', elasticidad, 'sí=1', en, sesion.persona, origen);
    });
}

// Un ingrediente que entra después de abrir la tina: la crema en el hilado y la sal en el salado
async function agregarIngrediente(pool, sesion, d, opciones) {
    exigir(sesion, 'producir');
    const cantidad = numero(d.cantidad, 0.001, 1000, 'kilos');
    const en = instante(d.hora), origen = origenDe(opciones);
    return enTransaccion(pool, async (c) => {
        const lote = String(d.lote);
        const u = await disponible(c, String(d.partida));
        if (!u || !['CREMA', 'SAL'].includes(u.material)) throw new Rechazo('Escoge una partida de crema o de sal');
        const paso = await pasoEnCurso(c, lote);
        const permitidos = !paso ? [] : [...(paso.exige === 'CREMA' ? ['CREMA'] : []),
            ...(await condicionesDe(c, lote, paso.fase)).filter((x) => x.tipo === 'INGREDIENTE').map((x) => x.material)];
        if (!permitidos.includes(u.material)) {
            throw new Rechazo(u.material === 'CREMA' ? 'La crema se anota mientras el lote se está hilando' : 'La sal se anota mientras el lote está en su paso de salado');
        }
        if (en < paso.inicio) throw new Rechazo('Esa hora es anterior al inicio del paso');
        if (u.impedimento) throw new Rechazo(`No se puede usar ${d.partida}: ${u.impedimento}`);
        if (u.vence && u.vence < diaDePlanta(en)) throw new Rechazo(`${d.partida} está vencida`);
        if (en < u.creada_en) throw new Rechazo(`${d.partida} se recibió después de esa hora`);
        if (cantidad > u.queda + 1e-6) throw new Rechazo(`De ${d.partida} solo quedan ${String(u.queda).replace('.', ',')} ${u.unidad_medida}`);
        if ((await c.query('SELECT 1 FROM mes.genealogia_vigente WHERE desde::text = $1 AND hacia::text = $2', [String(d.partida), lote])).rowCount) {
            throw new Rechazo('Esa partida ya está anotada en este lote');
        }
        await c.query('INSERT INTO mes.genealogia (desde, hacia, cantidad, unidad_medida, registrado_por, origen, en) VALUES ($1, $2, $3, $4, $5, $6, $7)',
            [String(d.partida), lote, cantidad, u.unidad_medida, sesion.persona, origen, en.toISOString()]);
        return { material: u.material };
    });
}

// La mozzarella no pasa por la termoformadora que cuenta el SCADA: su empaque se anota aquí y crea el lote empacado
async function empacarE17(pool, sesion, d, opciones) {
    exigir(sesion, 'producir');
    const piezas = numero(d.piezas, 1, 5000, 'piezas');
    if (!Number.isInteger(piezas)) throw new Rechazo('Las piezas se cuentan enteras');
    if (!d.inicio || !d.fin) throw new Rechazo('Escribe cuándo empezó y cuándo terminó el empaque');
    const inicio = instante(d.inicio), fin = yaPaso(instante(d.fin)), origen = origenDe(opciones);
    if (fin <= inicio) throw new Rechazo('El empaque tiene que terminar después de empezar');
    return enTransaccion(pool, async (c) => {
        const tina = String(d.lote);
        const k = (await c.query(`SELECT k.receta::text AS receta, k.version, u.producto::text AS producto FROM mes.receta_control k
                                  JOIN mes.unidad u ON u.id = k.unidad WHERE k.unidad::text = $1`, [tina])).rows[0];
        if (!k || k.producto !== 'Q3') throw new Rechazo('En E17 solo se empaca la mozzarella');
        const faltan = (await c.query(`SELECT f.nombre FROM mes.receta_fase f WHERE f.receta = $1 AND f.version = $2
            AND NOT EXISTS (SELECT 1 FROM mes.fase_vigente v WHERE v.unidad::text = $3 AND v.fase = f.nombre AND v.fin IS NOT NULL) ORDER BY f.orden`,
        [k.receta, k.version, tina])).rows;
        if (faltan.length) throw new Rechazo(`Falta terminar «${faltan[0].nombre}»`);
        const ultimo = (await c.query('SELECT max(fin) AS fin FROM mes.fase_vigente WHERE unidad::text = $1', [tina])).rows[0].fin;
        if (inicio < ultimo) throw new Rechazo('El empaque no puede empezar antes de que termine el último paso');
        if ((await c.query(`SELECT 1 FROM mes.genealogia_vigente g JOIN mes.unidad u ON u.id = g.hacia WHERE g.desde::text = $1 AND u.tipo = 'LOTE_PRODUCTO'`, [tina])).rowCount) {
            throw new Rechazo('Ese lote de tina ya está empacado: si quedó mal, corrígelo');
        }
        const id = await nuevoId(c, 'M-Q3', fin);
        const vida = (await parametros(c)).vida_util_Q3_dias;
        await c.query(`INSERT INTO mes.unidad (id, tipo, producto, cantidad, unidad_medida, equipo, origen, creada_en, vence)
                       VALUES ($1, 'LOTE_PRODUCTO', 'Q3', $2, 'piezas', 'E17', $3, $4, ($5::timestamptz AT TIME ZONE 'America/Bogota')::date + $6::int)`,
        [id, piezas, origen, fin.toISOString(), inicio.toISOString(), vida]);
        await c.query('INSERT INTO mes.genealogia (desde, hacia, registrado_por, origen, en) VALUES ($1, $2, $3, $4, $5)',
            [tina, id, sesion.persona, origen, inicio.toISOString()]);
        await c.query(`INSERT INTO mes.lote_fase (unidad, fase, inicio, fin, equipo, persona, origen) VALUES ($1, $2, $3, $4, 'E17', $5, $6)`,
            [id, EMPAQUE_E17, inicio.toISOString(), fin.toISOString(), sesion.persona, origen]);
        await c.query(`INSERT INTO mes.decision_calidad (unidad, estado, automatica) VALUES ($1, 'PENDIENTE', true)`, [id]);
        return { id };
    });
}

async function anotarQueso(pool, sesion, d, opciones) {
    exigir(sesion, 'producir');
    const kg = numero(d.kg, 1, 2000, 'kilos de queso'), humedad = numero(d.humedad_pct, 20, 80, 'humedad del queso');
    const en = instante(d.hora), origen = origenDe(opciones), analisis = analisisDe(d);
    return enTransaccion(pool, async (c) => {
        if (!(await c.query('SELECT 1 FROM mes.receta_control WHERE unidad::text = $1', [String(d.lote)])).rowCount) throw new Rechazo('Ese lote de tina no existe');
        if (analisis && (await c.query(`SELECT 1 FROM mes.lectura_vigente WHERE unidad::text = $1 AND variable = 'grasa_tina'`, [String(d.lote)])).rowCount) {
            throw new Rechazo('La grasa y la proteína de la tina ya están anotadas: si quedaron mal, corrígelas');
        }
        await anotarAnalisis(c, String(d.lote), analisis, en, sesion.persona, origen);
        if ((await c.query(`SELECT 1 FROM mes.lectura_vigente WHERE unidad::text = $1 AND variable = 'queso_obtenido'`, [String(d.lote)])).rowCount) {
            throw new Rechazo('Los kilos de este lote ya están anotados');
        }
        await lectura(c, String(d.lote), 'queso_obtenido', kg, 'kg', en, sesion.persona, origen);
        await lectura(c, String(d.lote), 'humedad_queso', humedad, '%', en, sesion.persona, origen);
    });
}

// El suero que salió del lote: cuánto, a dónde fue y su análisis. El análisis puede llegar después, y se agrega una
// sola vez. El suero nunca va al drenaje
async function anotarSuero(pool, sesion, d, opciones) {
    exigir(sesion, 'producir');
    if (vacio(d.grasa_pct) !== vacio(d.proteina_pct)) throw new Rechazo('Del análisis del suero anota la grasa y la proteína, o ninguna');
    const analisis = vacio(d.grasa_pct) ? null
        : { grasa: numero(d.grasa_pct, 0, 12, 'grasa del suero'), proteina: numero(d.proteina_pct, 0, 10, 'proteína del suero') };
    const en = instante(d.hora), origen = origenDe(opciones);
    return enTransaccion(pool, async (c) => {
        const lote = String(d.lote);
        const k = (await c.query('SELECT litros::float8 AS litros FROM mes.receta_control WHERE unidad::text = $1', [lote])).rows[0];
        if (!k) throw new Rechazo('Ese lote de tina no existe');
        const corte = (await c.query(`SELECT fin FROM mes.fase_vigente WHERE unidad::text = $1 AND fase LIKE 'Coagular%' AND fin IS NOT NULL`, [lote])).rows[0];
        if (!corte) throw new Rechazo('El suero se anota después de cortar la cuajada');
        if (en < corte.fin) throw new Rechazo('Esa hora es anterior al corte de la cuajada');
        const ya = new Set((await c.query(`SELECT variable FROM mes.lectura_vigente WHERE unidad::text = $1 AND variable IN ('suero_kg', 'suero_grasa')`, [lote]))
            .rows.map((x) => x.variable));
        if (ya.has('suero_kg')) {
            if (!analisis || ya.has('suero_grasa')) throw new Rechazo('El suero de este lote ya está anotado: si quedó mal, corrígelo');
        } else {
            const kg = numero(d.kg, 1, 20000, 'kilos de suero');
            if (kg > k.litros * 1.2) throw new Rechazo(`Con ${Math.round(k.litros)} L de leche no pueden salir ${kg} kg de suero: revisa el dato`);
            const destino = DESTINOS_SUERO.indexOf(cual(d.destino, DESTINOS_SUERO, 'Escoge a dónde fue el suero')) + 1;
            await lectura(c, lote, 'suero_kg', kg, 'kg', en, sesion.persona, origen);
            await lectura(c, lote, 'suero_destino', destino, 'destino', en, sesion.persona, origen);
        }
        if (analisis) {
            await lectura(c, lote, 'suero_grasa', analisis.grasa, '%', en, sesion.persona, origen);
            await lectura(c, lote, 'suero_proteina', analisis.proteina, '%', en, sesion.persona, origen);
        }
    });
}

// El queso de una tina pasa a un lote empacado del mismo queso (el que contó el SCADA)
async function enlazarEmpaque(pool, sesion, d, opciones) {
    exigir(sesion, 'producir');
    const origen = origenDe(opciones), en = instante(d.hora);
    return enTransaccion(pool, async (c) => {
        const tina = (await c.query(`SELECT u.producto::text AS producto FROM mes.receta_control k JOIN mes.unidad u ON u.id = k.unidad WHERE k.unidad::text = $1`,
            [String(d.lote)])).rows[0];
        const pack = (await c.query(`SELECT producto::text AS producto FROM mes.unidad WHERE id::text = $1 AND tipo = 'LOTE_PRODUCTO'`, [String(d.empacado)])).rows[0];
        if (!tina || !pack || pack.producto !== tina.producto) throw new Rechazo('Escoge un lote de tina y un lote empacado del mismo queso');
        const ya = (await c.query(`SELECT g.desde::text AS t FROM mes.genealogia_vigente g JOIN mes.receta_control k ON k.unidad = g.desde WHERE g.hacia::text = $1`,
            [String(d.empacado)])).rows[0];
        if (ya) throw new Rechazo(`Ese lote empacado ya viene de ${ya.t}`);
        await c.query('INSERT INTO mes.genealogia (desde, hacia, registrado_por, origen, en) VALUES ($1, $2, $3, $4, $5)',
            [String(d.lote), String(d.empacado), sesion.persona, origen, en.toISOString()]);
    });
}

async function despachar(pool, sesion, d, opciones) {
    exigir(sesion, 'despachar');
    const cliente = texto(d.cliente, 'cliente'), remision = texto(d.remision, 'remisión', 40);
    const piezas = numero(d.piezas, 1, 100000, 'piezas');
    if (!Number.isInteger(piezas)) throw new Rechazo('Las piezas se cuentan enteras');
    const en = instante(d.hora), origen = origenDe(opciones);
    return enTransaccion(pool, async (c) => {
        const u = (await c.query(`SELECT cantidad::float8 AS cantidad, coalesce((SELECT sum(cantidad)::float8 FROM mes.despacho_vigente x WHERE x.unidad = u.id), 0) AS ido
                                  FROM mes.unidad u WHERE id::text = $1`, [String(d.lote)])).rows[0];
        if (!u) throw new Rechazo('Ese lote no existe');
        if (u.cantidad === null) throw new Rechazo('Ese lote todavía no tiene sus piezas contadas: no ha terminado de empacarse');
        if (piezas > u.cantidad - u.ido) throw new Rechazo(`De ese lote quedan ${u.cantidad - u.ido} piezas por despachar`);
        // si está retenido, sin liberar, vencido o viene de algo retenido, lo rechaza la base
        await c.query('INSERT INTO mes.despacho (unidad, cliente, remision, cantidad, persona, origen, en) VALUES ($1, $2, $3, $4, $5, $6, $7)',
            [String(d.lote), cliente, remision, piezas, sesion.persona, origen, en.toISOString()]);
    });
}

// Lo que un cliente devolvió de un despacho. La base comprueba el resto, retiene lo que del lote siga en la planta y no
// deja que lo devuelto vuelva a la venta: sigue contando como despachado
async function devolver(pool, sesion, d, opciones) {
    exigir(sesion, 'devolver');
    const num = numero(d.despacho, 1, 1e12, 'despacho'), piezas = numero(d.piezas, 1, 100000, 'piezas');
    if (!Number.isInteger(num) || !Number.isInteger(piezas)) throw new Rechazo('Las piezas se cuentan enteras');
    const causa = escoger(d.causa, ['DEVUELTO', 'VENCIDO'], 'por qué volvió');
    const motivo = texto(d.motivo, 'qué pasó', 300);
    if (motivo.length < 5) throw new Rechazo('Escribe qué pasó (al menos 5 letras)');
    const en = instante(d.hora), origen = origenDe(opciones);
    return enTransaccion(pool, async (c) => {
        const x = (await c.query('SELECT unidad::text AS unidad FROM mes.despacho_vigente WHERE num = $1', [num])).rows[0];
        if (!x) throw new Rechazo('Ese despacho no existe o se anuló');
        await c.query('INSERT INTO mes.devolucion (unidad, despacho, piezas, causa, motivo, persona, origen, en) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)',
            [x.unidad, num, piezas, causa, motivo, sesion.persona, origen, en.toISOString()]);
        return { lote: x.unidad, piezas };
    });
}

module.exports = { devolver, recibirLeche, registrarInsumo, aprobarReceta, abrirLoteTina, anotarPaso, anotarMuestra, agregarIngrediente, anotarQueso, enlazarEmpaque,
    empacarE17, anotarLimpieza, estadoLimpieza, anotarSuero, despachar, evaluarLeche, evaluarAcidez, evaluarCondiciones, ROLES, QUESOS, EMPAQUE_E17, TINAS,
    EQUIPOS_CIP, DESTINOS_SUERO, diaDePlanta,
    util: { numero, texto, instante, diaDePlanta, parametros, evaluarLeche, evaluarAcidez, evaluarCondiciones, condicionesDe, hayDe, POSIBLE, ultimaMuestra, cremaDe, retener } };
