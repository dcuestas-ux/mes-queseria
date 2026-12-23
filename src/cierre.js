// Cerrar el mes. Se revisa qué quedó sin resolver, se confirma y el MES guarda el PDF y los archivos de ESE momento.
// Reglas: se cierra lo que se estaba mirando (si las cifras cambian mientras tanto, no se cierra); con pendientes hay
// que escribir por qué; un cierre no se cambia ni se borra: se cierra otra versión diciendo por qué; la operación sigue
// (Calidad puede decidir después) y la pantalla dice qué cambió desde el cierre. La base repite las reglas duras.
'use strict';
const crypto = require('crypto');
const { resumenMes, mesValido } = require('./mes_negocio');
const { archivosErp } = require('./exportar_erp');
const { documentoMes, codigoDe } = require('./documento_mes');
const { limpio, ROLES_PESO } = require('./calidad');
const { enTransaccion, Rechazo, comoRechazo } = require('./comun');

const ROLES_CIERRA = ['JQ', 'GE'];                 // supuesto de diseño: falta que lo confirme la empresa
const OBSERVACION_MINIMA = 10;

const redondo = (x, d = 0) => (x === null || x === undefined || !Number.isFinite(x) ? null : Math.round(x * 10 ** d) / 10 ** d);
const varios = (n, uno, muchos) => `${n.toLocaleString('es-CO')} ${n === 1 ? uno : muchos}`;
const entero = (x) => x.toLocaleString('es-CO');

// las cifras del mes que no deberían moverse: con ellas se dice qué cambió desde el cierre
const CIFRAS = [
    ['turnos_recibidos', 'Turnos con informe', entero], ['turnos_aprobados', 'Turnos aprobados', entero], ['buenas', 'Piezas buenas', entero], ['rechazadas', 'Piezas rechazadas', entero],
    ['oee', 'OEE', (x) => (x * 100).toLocaleString('es-CO', { maximumFractionDigits: 2 }) + ' %'], ['paro_min', 'Minutos en paro', entero],
    ['ordenes_cerradas', 'Órdenes cerradas', entero], ['ordenes_completas', 'Órdenes completas', entero], ['lotes', 'Lotes empacados en el mes', entero],
    ['lotes_sin_visto_bueno', 'Lotes del mes sin visto bueno de Calidad', entero],
    ['perdida_minima', 'Pérdida estimada, mínimo', (x) => '$' + entero(x), 'plata'], ['perdida_maxima', 'Pérdida estimada, máximo', (x) => '$' + entero(x), 'plata']
];

function cifrasDe(r) {
    const P = r.produccion.mes, g = r.producto.del_mes;
    return {
        turnos_recibidos: r.cobertura.turnos, turnos_aprobados: r.decisiones.turnos.aprobados, buenas: P.buenas, rechazadas: P.rechazadas, oee: redondo(P.oee, 4),
        paro_min: redondo(P.paro_s / 60), ordenes_cerradas: r.resumen.ordenes_cerradas, ordenes_completas: r.resumen.ordenes_cumplidas, lotes: g.total.lotes,
        lotes_sin_visto_bueno: g.pendiente.lotes + g.retenido.lotes,
        perdida_minima: r.perdidas ? redondo(r.perdidas.total.minimo) : null, perdida_maxima: r.perdidas ? redondo(r.perdidas.total.maximo) : null
    };
}

// Lo que queda sin resolver. No impide cerrar, pero obliga a escribir por qué se cierra así
function pendientesDe(r) {
    const c = r.cobertura, d = r.decisiones, g = r.producto.del_mes, p = [];
    if (r.en_curso) p.push('El mes no ha terminado: sería un cierre de ensayo.');
    if (c.esperados !== null && c.cubiertos < c.esperados) p.push(`Llegaron ${entero(c.cubiertos)} de ${varios(c.esperados, 'turno esperado', 'turnos esperados')}.`);
    if (c.sin_aprobar) p.push(`${varios(c.sin_aprobar, 'turno sin aprobar', 'turnos sin aprobar')} por el jefe de quesería.`);
    if (c.provisionales) p.push(`${varios(c.provisionales, 'cierre de turno provisional', 'cierres de turno provisionales')}.`);
    const sinCausa = d.paros.largos - d.paros.con_causa;
    if (sinCausa > 0) p.push(`${varios(sinCausa, 'paro largo sin causa anotada', 'paros largos sin causa anotada')}.`);
    if (d.espera.sin_decidir) p.push(`${varios(d.espera.sin_decidir, 'retenido del mes sin decisión', 'retenidos del mes sin decisión')} de Calidad.`);
    const sinVisto = g.pendiente.lotes + g.retenido.lotes;
    if (sinVisto) p.push(`${varios(sinVisto, 'lote del mes sin visto bueno', 'lotes del mes sin visto bueno')} de Calidad.`);
    const abiertas = r.ordenes.filter((o) => !o.cerrada).length;
    if (abiertas) p.push(`${varios(abiertas, 'orden del mes sin cerrar', 'órdenes del mes sin cerrar')}.`);
    return p;
}

// en lo que queda cerrado, la tarea de «no cerrar» ya no tiene sentido: pasa a ser completar lo que faltó
const paraCerrar = (informe) => ({ ...informe, tareas: informe.tareas.map((t) => (t.area === 'Datos' && /^No cerrar el mes/.test(t.tarea)
    ? { ...t, tarea: 'Completar los informes de turno que faltan: el mes se cerró con las cifras incompletas' } : t)) });

const huellaDe = (mes, cifras, pendientes) => crypto.createHash('sha256').update(JSON.stringify([mes, cifras, pendientes])).digest('hex');

function cambiosEntre(antes, ahora, conPlata) {
    return CIFRAS.filter(([k, , , clase]) => (conPlata || clase !== 'plata') && antes[k] !== ahora[k])
        .map(([k, nombre, forma]) => ({ que: nombre, al_cerrar: antes[k] === null ? 'sin dato' : forma(antes[k]), hoy: ahora[k] === null ? 'sin dato' : forma(ahora[k]) }));
}

async function cierresDe(db, mes) {
    return (await db.query(`SELECT c.version, c.en, c.observacion, c.ensayo, c.cifras, x.nombre AS persona, octet_length(c.pdf)::int AS bytes,
            ARRAY(SELECT jsonb_object_keys(c.archivos)) AS archivos
        FROM mes.cierre_mes c JOIN mes.persona x ON x.id = c.persona WHERE c.mes = $1 ORDER BY c.version DESC`, [mes])).rows;
}

const entornoDe = async (db) => (await db.query('SELECT nombre FROM mes.entorno')).rows[0].nombre;

// Lo que muestra la pantalla. informe = el resumenMes que ya se calculó para quien mira (con o sin plata)
async function revisionCierre(db, sesion, informe) {
    const conPlata = sesion.roles.some((x) => ROLES_PESO.includes(x)) && !!informe.perdidas;
    const cierres = await cierresDe(db, informe.mes);
    const cifras = cifrasDe(informe), pendientes = pendientesDe(informe);
    const esCargo = sesion.roles.some((x) => ROLES_CIERRA.includes(x));
    let porque = null;
    if (!esCargo) porque = 'El mes lo cierra el jefe de quesería o la gerencia.';
    else if (!informe.cobertura.turnos) porque = 'Este mes no tiene informes de turno: no hay qué cerrar.';
    else if (informe.en_curso && (await entornoDe(db)) !== 'pruebas') porque = 'El mes no ha terminado: se puede cerrar desde el primer día del mes siguiente.';
    const puede = porque === null && conPlata;
    const ultimo = cierres[0] || null;
    return {
        mes: informe.mes, puede, porque, ensayo: informe.en_curso, pendientes,
        observacion_minima: pendientes.length || ultimo ? OBSERVACION_MINIMA : 0,
        huella: puede ? huellaDe(informe.mes, cifras, pendientes) : null,
        // el PDF y los archivos cerrados llevan la plata: solo se ofrecen a quien la ve
        cierres: cierres.map(({ cifras: _c, archivos, bytes, ...x }) => ({ ...x, bytes, archivos: conPlata ? archivos.sort() : [], descarga: conPlata })),
        cambios: ultimo ? cambiosEntre(ultimo.cifras, cifras, conPlata) : []
    };
}

// d = { mes, huella (lo que la persona estaba mirando), observacion, confirmo }
async function cerrarMes(pool, almacen, sesion, d, { aPdf, ahora = new Date() } = {}) {
    if (!sesion.roles.some((x) => ROLES_CIERRA.includes(x))) throw new Rechazo('El mes lo cierra el jefe de quesería o la gerencia');
    if (!mesValido(d.mes)) throw new Rechazo('Escoge el mes que vas a cerrar');
    if (d.confirmo !== true) throw new Rechazo('Confirma que sabes que el cierre queda guardado y no se puede borrar');
    const informe = await resumenMes(pool, almacen, { mes: d.mes, vePlata: true, ahora });
    if (!informe.cobertura.turnos) throw new Rechazo('Ese mes no tiene informes de turno: no hay qué cerrar');
    if (informe.en_curso && (await entornoDe(pool)) !== 'pruebas') throw new Rechazo('El mes no ha terminado: se puede cerrar desde el primer día del mes siguiente');
    const cifras = cifrasDe(informe), pendientes = pendientesDe(informe), huella = huellaDe(d.mes, cifras, pendientes);
    if (huella !== d.huella) throw new Rechazo('Las cifras del mes cambiaron mientras las revisabas: míralas de nuevo antes de cerrar');
    const anterior = (await cierresDe(pool, d.mes))[0] || null;
    const observacion = limpio(d.observacion, 500);
    if ((anterior || pendientes.length) && observacion.length < OBSERVACION_MINIMA) {
        throw new Rechazo(`${anterior ? 'Para volver a cerrar el mes escribe por qué' : 'Quedan cosas sin resolver: escribe por qué se cierra así'} (al menos ${OBSERVACION_MINIMA} letras)`);
    }
    const version = anterior ? anterior.version + 1 : 1;
    const cargos = (await pool.query('SELECT nombre FROM mes.rol WHERE codigo = ANY($1) ORDER BY nombre', [sesion.roles])).rows.map((x) => x.nombre);
    const cerrado = paraCerrar(informe);
    const html = documentoMes(cerrado, { nombre: sesion.nombre, cargo: cargos.join(' y ') }, ahora, { version, observacion, ensayo: informe.en_curso });
    let pdf;
    try { pdf = await aPdf(html); }
    catch (e) { throw new Rechazo(`El mes NO se cerró porque no se pudo armar su PDF: ${e.message}`); }
    const archivos = Object.fromEntries(archivosErp(cerrado).map((a) => [a.nombre, { tipo: a.tipo, texto: a.texto }]));
    try {
        await enTransaccion(pool, (c) => c.query(`INSERT INTO mes.cierre_mes (mes, version, persona, observacion, huella, cifras, pendientes, pdf, archivos)
            VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [d.mes, version, sesion.persona, observacion || null, huella, JSON.stringify(cifras), JSON.stringify(pendientes), pdf, JSON.stringify(archivos)]));
    } catch (e) { throw comoRechazo(e); }
    return { mes: d.mes, version, ensayo: informe.en_curso };
}

const nombrePdf = (mes, version) => `${codigoDe(mes)}-R${String(version).padStart(2, '0')}.pdf`;
function puedeBajar(sesion) {
    if (!sesion.roles.some((x) => ROLES_PESO.includes(x))) throw new Rechazo('El informe cerrado lleva cifras en pesos: tu cargo no las ve');
}

async function pdfDeCierre(db, sesion, mes, version) {
    puedeBajar(sesion);
    const f = (await db.query('SELECT pdf FROM mes.cierre_mes WHERE mes = $1 AND version = $2', [String(mes).slice(0, 7), Number.isInteger(version) ? version : 0])).rows[0];
    if (!f) throw new Rechazo('Ese cierre no existe');
    return { mes, version, nombre: nombrePdf(mes, version), bytes: f.pdf.length, base64: f.pdf.toString('base64') };
}

async function archivoDeCierre(db, sesion, mes, version, nombre) {
    puedeBajar(sesion);
    const f = (await db.query('SELECT archivos -> $3 AS a FROM mes.cierre_mes WHERE mes = $1 AND version = $2',
        [String(mes).slice(0, 7), Number.isInteger(version) ? version : 0, String(nombre).slice(0, 80)])).rows[0];
    if (!f || !f.a) throw new Rechazo('Ese archivo no existe en ese cierre');
    const conVersion = String(nombre).replace(/(\.[a-z]+)$/, `-R${String(version).padStart(2, '0')}$1`);
    return { nombre: conVersion, tipo: f.a.tipo, base64: Buffer.from(f.a.texto, 'utf8').toString('base64') };
}

module.exports = { revisionCierre, cerrarMes, pdfDeCierre, archivoDeCierre, cifrasDe, pendientesDe, cambiosEntre, nombrePdf, ROLES_CIERRA, OBSERVACION_MINIMA };
