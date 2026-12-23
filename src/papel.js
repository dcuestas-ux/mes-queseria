// Pasar al MES lo que se anotó en papel mientras no se pudo registrar (N-13). No hay formularios aparte: mientras una
// persona está «pasando una hoja», usa los de siempre, con sus mismas reglas, y la base marca cada dato.
//   · cada hoja tiene su número, por qué hubo que usar papel y quién la llenó a mano;
//   · la hora es obligatoria (la que dice la hoja) y no puede estar en el futuro;
//   · pasado el plazo se carga igual, y queda señalado como tarde: rechazarlo haría perder el dato.
'use strict';
const { enTransaccion, texto, cual, parametros, vacio, Rechazo, comoRechazo } = require('./comun');

const MOTIVOS = { MES_APAGADO: 'El MES estaba apagado o caído', SIN_RED: 'No había red', SIN_EQUIPO: 'No había un equipo a la mano', OTRO: 'Otro motivo' };
// lo que se puede anotar desde una hoja, con el nombre que se muestra. Lo demás (aprobar, decidir, corregir, pedir,
// anotar devoluciones)
// se hace en el momento: no sale de un papel
const ACCIONES = {
    recibir: 'Leche recibida', insumo: 'Insumo recibido', a_silo: 'Leche pasada al silo', tina: 'Lote de tina abierto', paso: 'Paso del lote',
    muestra: 'Muestra de pH y elasticidad', ingrediente: 'Crema o sal agregada', queso: 'Queso de la tina', suero: 'Suero',
    enlazar: 'Lote de tina unido al empacado', empacar: 'Empaque en E17', limpieza: 'Limpieza de un equipo', temperatura: 'Temperatura de silo o cámara',
    a_camara: 'Lote guardado en cámara', despachar: 'Despacho', verificar: 'Prueba del detector o del expulsor'
};
const ROLES_HOJA = ['OP', 'JQ', 'CA', 'MT', 'VP'];
const esDePapel = (accion) => Object.hasOwn(ACCIONES, accion);

function puede(sesion) {
    if (!sesion.roles.some((r) => ROLES_HOJA.includes(r))) throw new Rechazo('Tu rol no anota datos: no puede pasar hojas de papel');
}

const CAMPOS = `h.id::int AS id, h.numero, h.motivo, h.detalle, h.escrita_por, h.en, x.nombre AS abierta_por`;
const ficha = (f) => (f ? { ...f, motivo_nombre: MOTIVOS[f.motivo] } : null);

async function hojaPorId(pool, id) {
    const n = Number(id);
    if (!Number.isInteger(n) || n < 1) return null;
    return ficha((await pool.query(`SELECT ${CAMPOS} FROM mes.hoja_papel h JOIN mes.persona x ON x.id = h.abierta_por WHERE h.id = $1`, [n])).rows[0]);
}

async function abrirHoja(pool, sesion, d) {
    puede(sesion);
    const numero = String(d.numero === undefined || d.numero === null ? '' : d.numero).replace(/\s+/g, ' ').trim().toUpperCase();
    if (!numero || numero.length > 30) throw new Rechazo('Escribe el número de la hoja (el que trae impreso o el que le pusieron)');
    const motivo = cual(d.motivo, Object.keys(MOTIVOS), 'Escoge por qué hubo que anotar en papel');
    const detalle = vacio(d.detalle) ? null : texto(d.detalle, 'qué pasó', 300);
    if (motivo === 'OTRO' && (!detalle || detalle.length < 5)) throw new Rechazo('Cuenta qué pasó (al menos 5 letras)');
    const escritaPor = texto(d.escrita_por, 'quién llenó la hoja', 80);
    if (escritaPor.length < 3) throw new Rechazo('Escribe el nombre de quien llenó la hoja');
    try {
        const id = await enTransaccion(pool, async (c) => {
            const ya = (await c.query('SELECT 1 FROM mes.hoja_papel WHERE numero = $1', [numero])).rowCount;
            if (ya) throw new Rechazo(`La hoja ${numero} ya existe: si es la misma, búscala abajo y usa «Seguir pasando»`);
            return (await c.query('INSERT INTO mes.hoja_papel (numero, motivo, detalle, escrita_por, abierta_por) VALUES ($1, $2, $3, $4, $5) RETURNING id',
                [numero, motivo, detalle, escritaPor, sesion.persona])).rows[0].id;
        });
        return hojaPorId(pool, id);
    } catch (e) { throw comoRechazo(e); }
}

async function seguirHoja(pool, sesion, d) {
    puede(sesion);
    const h = await hojaPorId(pool, d.id);
    if (!h) throw new Rechazo('Esa hoja no existe');
    return h;
}

// Marcas de papel de unas partidas o lotes: [{ unidad, numero, accion, ocurrido, tarde }]
async function marcas(pool, ids) {
    if (!ids.length) return [];
    const horas = (await parametros(pool)).papel_carga_max_h;
    return (await pool.query(`SELECT d.unidad, h.numero, d.accion, max(d.ocurrido) AS ocurrido, max(d.cargado) AS cargado,
            max(d.cargado) - max(d.ocurrido) > make_interval(hours => $2) AS tarde
        FROM mes.dato_en_papel d JOIN mes.hoja_papel h ON h.id = d.hoja WHERE d.unidad = ANY($1)
        GROUP BY d.unidad, h.numero, d.accion, d.anotacion ORDER BY d.anotacion`, [ids, horas])).rows
        .map((x) => ({ ...x, que: ACCIONES[x.accion] || x.accion }));
}

// Lo que viene de papel en un lote y en todo aquello de lo que salió: lo que Calidad debe saber antes de decidir
async function marcasDeLote(pool, id) {
    const atras = (await pool.query('SELECT unidad FROM mes.atras($1)', [id])).rows.map((x) => x.unidad);
    return marcas(pool, [id, ...atras]);
}

async function panelPapel(pool, sesion) {
    const horas = (await parametros(pool)).papel_carga_max_h;
    const hojas = (await pool.query(`SELECT ${CAMPOS} FROM mes.hoja_papel h JOIN mes.persona x ON x.id = h.abierta_por ORDER BY h.id DESC LIMIT 30`)).rows.map(ficha);
    const datos = (await pool.query(`SELECT d.hoja::int AS hoja, d.anotacion::text AS anotacion, d.accion, x.nombre AS persona,
            array_remove(array_agg(DISTINCT d.unidad), NULL) AS unidades, array_remove(array_agg(DISTINCT d.equipo), NULL) AS equipos,
            max(d.ocurrido) AS ocurrido, max(d.cargado) AS cargado, max(d.cargado) - max(d.ocurrido) > make_interval(hours => $2) AS tarde
        FROM mes.dato_en_papel d JOIN mes.persona x ON x.id = d.persona WHERE d.hoja = ANY($1)
        GROUP BY d.hoja, d.anotacion, d.accion, x.nombre ORDER BY min(d.num)`, [hojas.map((h) => h.id), horas])).rows;
    for (const h of hojas) {
        h.anotaciones = datos.filter((d) => d.hoja === h.id).map(({ hoja, ...d }) => ({ ...d, que: ACCIONES[d.accion] || d.accion }));
        h.tarde = h.anotaciones.filter((a) => a.tarde).length;
    }
    return { puede: sesion.roles.some((r) => ROLES_HOJA.includes(r)), horas, motivos: Object.entries(MOTIVOS).map(([id, nombre]) => ({ id, nombre })), hojas };
}

module.exports = { abrirHoja, seguirHoja, hojaPorId, marcas, marcasDeLote, panelPapel, esDePapel, ACCIONES, MOTIVOS };
