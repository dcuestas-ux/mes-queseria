// Lo que comparten la producción y los depósitos: quién puede qué, revisar lo que llega de la pantalla y anotar en la base.
'use strict';
const { CANDADO, transaccion, comoRechazo, Rechazo, limpio } = require('./calidad');
const { hojaEnCurso } = require('./papel_contexto');

const ROLES = {
    recibir: ['OP', 'JQ', 'CA'], producir: ['OP', 'JQ'], limpiar: ['OP', 'JQ', 'CA'], aprobar: ['CA'], despachar: ['OP', 'JQ', 'VP'], devolver: ['OP', 'JQ', 'VP', 'CA'],
    medir: ['OP', 'JQ', 'CA', 'MT'], ubicar: ['OP', 'JQ', 'VP']
};
const QUE = {
    recibir: 'recibir leche o insumos', producir: 'anotar la producción', limpiar: 'anotar limpiezas', aprobar: 'aprobar recetas', despachar: 'despachar', devolver: 'anotar devoluciones',
    medir: 'anotar temperaturas', ubicar: 'guardar lotes en las cámaras'
};
const exigir = (sesion, que) => {
    if (!sesion.roles.some((r) => ROLES[que].includes(r))) throw new Rechazo(`Tu rol no puede ${QUE[que]}`);
};

const numero = (x, min, max, nombre) => {
    const n = typeof x === 'string' ? Number(x.replace(',', '.')) : Number(x);
    if (x === '' || x === null || x === undefined || !Number.isFinite(n) || n < min || n > max) throw new Rechazo(`«${nombre}» debe estar entre ${min} y ${max}`);
    return n;
};
const texto = (x, nombre, max = 80) => {
    const t = limpio(x, max);
    if (t.length < 2) throw new Rechazo(`Falta «${nombre}»`);
    return t;
};
const escoger = (x, opciones, nombre) => {
    if (!opciones.includes(x)) throw new Rechazo(`Escoge el resultado de «${nombre}»`);
    return x;
};
// escoger de una lista de cosas (un silo, un equipo…): el mensaje dice qué hay que escoger
const cual = (x, opciones, mensaje) => {
    if (!opciones.includes(x)) throw new Rechazo(mensaje);
    return x;
};
const vacio = (x) => x === undefined || x === null || x === '';
// fecha y hora de la planta (sin zona), un ISO completo, o vacío = ahora. Pasando una hoja de papel no vale «ahora»:
// es la hora que dice la hoja, y ya tiene que haber pasado
function horaEscrita(x) {
    const enPapel = !!hojaEnCurso();
    if (vacio(x)) {
        if (enPapel) throw new Rechazo('Escribe la hora que dice la hoja');
        return new Date();
    }
    const t = String(x);
    const d = new Date(/^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}$/.test(t) ? t + ':00-05:00' : t);
    if (Number.isNaN(d.getTime())) throw new Rechazo('La fecha y hora no son válidas');
    return enPapel ? yaPaso(d) : d;
}
// Lo que se anota ya pasó: una hora futura se rechaza. Es lo normal; lo que se programa usa «horaEscrita»
const instante = (x) => yaPaso(horaEscrita(x));
const yaPaso = (d) => {
    if (d.getTime() > Date.now() + 5 * 60000) throw new Rechazo('Esa hora todavía no ha llegado');
    return d;
};
const diaDePlanta = (cuando) => cuando.toLocaleDateString('en-CA', { timeZone: 'America/Bogota' });
// «25/11 14:05», para los avisos y los motivos
const horaDePlanta = (d) => {
    const t = new Date(d).toLocaleString('sv-SE', { timeZone: 'America/Bogota' });
    return `${t.slice(8, 10)}/${t.slice(5, 7)} ${t.slice(11, 16)}`;
};
const coma = (x) => String(x).replace('.', ',');
const origenDe = (opciones) => (opciones && opciones.simulado ? 'SIMULADO' : 'PERSONA');

async function parametros(c) {
    const r = await c.query('SELECT DISTINCT ON (nombre) nombre, valor::float8 AS v FROM mes.parametro ORDER BY nombre, version DESC');
    return Object.fromEntries(r.rows.map((x) => [x.nombre, x.v]));
}

const lectura = (c, unidad, variable, valor, medida, en, persona, origen) => c.query(
    'INSERT INTO mes.lectura (variable, valor, unidad_medida, unidad, persona, origen, en) VALUES ($1, $2, $3, $4, $5, $6, $7)',
    [variable, valor, medida, unidad, persona, origen, en.toISOString()]);

const retener = (c, unidad, motivo, en) => c.query(
    `INSERT INTO mes.decision_calidad (unidad, estado, motivo, automatica, en) VALUES ($1, 'RETENIDO', $2, true, $3)`, [unidad, motivo, en.toISOString()]);

// retiene por algo nuevo, salvo que ya esté retenido o destruido. Devuelve si lo retuvo ahora
async function retenerSiHaceFalta(c, unidad, motivo, en) {
    const e = (await c.query('SELECT estado FROM mes.estado_calidad WHERE unidad::text = $1', [unidad])).rows[0];
    if (e && ['RETENIDO', 'DESTRUIDO'].includes(e.estado)) return false;
    await retener(c, unidad, motivo, en);
    return true;
}

// todo lo que se anota va en una transacción, con el mismo candado que usan las reglas de calidad de la base
async function enTransaccion(pool, f) {
    try {
        return await transaccion(pool, async (c) => { await c.query(CANDADO); return f(c); });
    } catch (e) { throw comoRechazo(e); }
}

module.exports = {
    ROLES, exigir, numero, texto, escoger, cual, vacio, instante, horaEscrita, yaPaso, diaDePlanta, horaDePlanta, coma, origenDe, parametros, lectura, retener,
    retenerSiHaceFalta, enTransaccion, Rechazo, comoRechazo
};
