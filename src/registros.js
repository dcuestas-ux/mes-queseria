// Lectura de los registros que manda el SCADA (turno y orden). Todo lo que llega se trata como no confiable:
// se valida antes de guardar y nunca se lanza un error por un mensaje malo.
// Funciones puras: no leen ni escriben nada.
'use strict';
const crypto = require('crypto');

const MAX_BYTES = 2 * 1024 * 1024;
const ID = /^[A-Za-z0-9_.\-]{1,60}$/;

const esObjeto = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const esConteo = (x) => Number.isInteger(x) && x >= 0;
const esFecha = (x) => typeof x === 'string' && Number.isFinite(Date.parse(x));

// JSON con las claves ordenadas: dos mensajes con el mismo contenido tienen la misma huella.
const canonico = (x) => {
    if (Array.isArray(x)) return '[' + x.map(canonico).join(',') + ']';
    if (esObjeto(x)) return '{' + Object.keys(x).sort().map((k) => JSON.stringify(k) + ':' + canonico(x[k])).join(',') + '}';
    return JSON.stringify(x);
};

// `mes_ack` lo escribe el SCADA en su archivo DESPUÉS de que el MES acusa recibo: no cambia el registro.
const huella = (registro) => {
    const { mes_ack, ...resto } = registro;
    return crypto.createHash('sha256').update(canonico(resto)).digest('hex');
};

// PostgreSQL no guarda el carácter nulo ni medias parejas de un carácter: se rechaza aquí, con motivo,
// en vez de fallar al guardar una y otra vez.
const textoDanado = (x) => {
    if (typeof x === 'string') return x.includes('\u0000') || !x.isWellFormed();
    if (Array.isArray(x)) return x.some(textoDanado);
    return esObjeto(x) && Object.entries(x).some(([k, v]) => textoDanado(k) || textoDanado(v));
};

function motivosOrden(o, donde) {
    const m = [];
    if (!esObjeto(o)) return [`${donde}: no es un objeto`];
    if (typeof o.id !== 'string' || !ID.test(o.id)) m.push(`${donde}: id no válido`);
    for (const k of ['producido', 'rechazadas']) if (!esConteo(o[k])) m.push(`${donde}: «${k}» debe ser un entero de 0 en adelante`);
    for (const k of ['producido_turno', 'rechazadas_turno']) {
        if (o[k] !== undefined && !esConteo(o[k])) m.push(`${donde}: «${k}» debe ser un entero de 0 en adelante`);
    }
    if (!Array.isArray(o.lotes)) m.push(`${donde}: falta la lista de lotes`);
    else if (o.lotes.some((l) => !esObjeto(l) || typeof l.id !== 'string' || !ID.test(l.id) || !esConteo(l.buenas) || !esConteo(l.rechazadas))) {
        m.push(`${donde}: hay un lote sin id válido o sin cantidades`);
    }
    return m;
}

function motivosTurno(r) {
    const m = [];
    if (!esFecha(r.inicio) || !esFecha(r.fin)) m.push('faltan las fechas de inicio y fin');
    else if (Date.parse(r.fin) < Date.parse(r.inicio)) m.push('el turno termina antes de empezar');
    if (!esObjeto(r.produccion) || !esConteo(r.produccion.buenas) || !esConteo(r.produccion.fallidas)) m.push('falta la producción del turno');
    if (r.orden !== undefined && r.orden !== null) m.push(...motivosOrden(r.orden, 'orden vigente'));
    if (r.ordenes_cerradas !== undefined) {
        if (!Array.isArray(r.ordenes_cerradas)) m.push('«ordenes_cerradas» no es una lista');
        else r.ordenes_cerradas.forEach((o, i) => m.push(...motivosOrden(o, `orden cerrada ${i + 1}`)));
    }
    if (r.paros !== undefined && !Array.isArray(r.paros)) m.push('«paros» no es una lista');
    return m;
}

// Devuelve { ok: true, tipo, id, huella, registro } o { ok: false, motivos }.
function leerRegistro(texto) {
    const no = (...motivos) => ({ ok: false, motivos });
    if (Buffer.isBuffer(texto)) texto = texto.toString('utf8');
    if (typeof texto !== 'string') return no('el mensaje no es texto');
    if (Buffer.byteLength(texto, 'utf8') > MAX_BYTES) return no('el mensaje pasa de 2 MB');
    let r;
    try { r = JSON.parse(texto.replace(/^﻿/, '')); } catch { return no('no es JSON válido'); }
    if (!esObjeto(r)) return no('no es un objeto');
    if (r.tipo !== 'registro_turno' && r.tipo !== 'registro_orden') return no('tipo de registro desconocido');
    if (typeof r.id !== 'string' || !ID.test(r.id)) return no('id no válido');
    let danado;
    try { danado = textoDanado(r); } catch { return no('tiene demasiados niveles anidados'); }
    if (danado) return no('trae un texto con caracteres dañados');
    const motivos = r.tipo === 'registro_turno' ? motivosTurno(r) : motivosOrden(r, 'orden');
    return motivos.length ? no(...motivos) : { ok: true, tipo: r.tipo, id: r.id, huella: huella(r), registro: r };
}

module.exports = { leerRegistro, huella, canonico, MAX_BYTES };
