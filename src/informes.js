// El historial de informes de turno: cada registro de turno que el MES ha recibido, con sus versiones y con lo que el
// MES sabe de ese turno (lotes y su calidad, causas de paro, aprobación). La base ya los guarda sin borrar nada.
// Un registro llega de fuera: lo que no venga, o venga con otra forma, se muestra como «sin dato», nunca como cero.
'use strict';
const { canonico } = require('./registros');
const { leer } = require('./calidad');
const { lotesEn } = require('./reglas');

const esObjeto = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const obj = (x) => (esObjeto(x) ? x : {});
const lista = (x) => (Array.isArray(x) ? x.filter(esObjeto) : []);
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const txt = (x, n = 300) => (typeof x === 'string' && x.trim() ? x.slice(0, n) : null);
// una explicación puede llegar como texto o como lista de textos
const textos = (x) => (Array.isArray(x) ? x.map((y) => txt(y)).filter(Boolean) : txt(x, 600) ? [txt(x, 600)] : []);

const ordenesDe = (r) => [...(esObjeto(r.orden) ? [r.orden] : []), ...lista(r.ordenes_cerradas)];

// Lo que se muestra en la lista
function resumen(r) {
    const prod = obj(r.produccion);
    return {
        id: r.id, inicio: txt(r.inicio), fin: txt(r.fin), responsable: txt(r.responsable, 60),
        oee: num(obj(r.oee).oee), buenas: num(prod.buenas), rechazadas: num(prod.fallidas),
        ordenes: [...new Set(ordenesDe(r).map((o) => txt(o.id, 60)).filter(Boolean))],
        // los registros antiguos del SCADA no lo dicen: entonces no es ni completo ni provisional
        completo: r.datos_turno_completos === true, provisional: r.datos_turno_completos === false, ensayo: r.datos_de_ensayo === true
    };
}

// Qué cambió entre una versión de un informe y la siguiente, dicho por partes
const PARTES = {
    responsable: 'Responsable', trabajadores: 'Trabajadores', observaciones_supervisor: 'Observaciones', datos_turno_completos: 'Si el turno está completo',
    inicio: 'Hora de inicio', fin: 'Hora de cierre', produccion: 'Producción', oee: 'OEE', tiempos_s: 'Tiempos', paros: 'Paros', paros_total: 'Número de paros',
    paros_programados: 'Paros programados', peso_inspeccion: 'Peso', gestion_alarmas: 'Alarmas', alarmas_turno: 'Alarmas', orden: 'Orden en curso',
    ordenes_cerradas: 'Órdenes cerradas', datos_de_ensayo: 'Marca de datos de ensayo', linea_tiempo: 'Línea de tiempo'
};
function cambiosEntre(antes, ahora) {
    const claves = new Set([...Object.keys(antes), ...Object.keys(ahora)]);
    claves.delete('mes_ack');                                  // lo escribe el SCADA después del acuse: no es parte del informe
    const distintas = [...claves].filter((k) => canonico(antes[k] === undefined ? null : antes[k]) !== canonico(ahora[k] === undefined ? null : ahora[k]));
    return [...new Set(distintas.map((k) => PARTES[k] || 'Otros datos'))];
}

// En qué va la aprobación. Solo cuenta la que se hizo sobre la versión vigente.
function estadoAprobacion(r, aprobada, alguna) {
    if (r.ensayo) return 'ensayo';
    if (aprobada) return 'aprobado';
    if (r.provisional) return 'provisional';
    return alguna ? 'cambio' : 'por_aprobar';
}

async function listaInformes(pool) {
    const r = await pool.query(`SELECT m.contenido, m.simulado, m.numero_revisiones::int AS versiones,
            (SELECT a.en FROM mes.aprobacion_turno a WHERE a.turno = m.id AND a.huella = m.huella) AS aprobado,
            EXISTS (SELECT 1 FROM mes.aprobacion_turno a WHERE a.turno = m.id) AS alguna,
            EXISTS (SELECT 1 FROM mes.informe_pdf p WHERE p.turno = m.id) AS pdf,
            (SELECT min(x.recibido) FROM mes.mensaje_scada x WHERE x.tipo = m.tipo AND x.id = m.id) AS recibido
        FROM mes.mensaje_vigente m WHERE m.tipo = 'registro_turno'`);
    return r.rows.map((f) => {
        const x = resumen(f.contenido);
        return { ...x, simulado: f.simulado, versiones: f.versiones, recibido: f.recibido, aprobado: f.aprobado, pdf: f.pdf,
            aprobacion: estadoAprobacion(x, !!f.aprobado, f.alguna) };
    }).sort((a, b) => Date.parse(b.inicio) - Date.parse(a.inicio) || b.id.localeCompare(a.id));
}

// La causa vigente (la última anotada) de cada paro de esos turnos
async function causasAnotadas(db, turnos) {
    return (await db.query(`SELECT DISTINCT ON (c.turno, c.equipo, c.desde) c.turno::text AS turno, c.equipo, c.desde, k.nombre AS causa, c.detalle, x.nombre AS persona
        FROM mes.paro_clasificacion c JOIN mes.causa_paro k ON k.codigo = c.causa JOIN mes.persona x ON x.id = c.persona
        WHERE c.turno::text = ANY($1) ORDER BY c.turno, c.equipo, c.desde, c.num DESC`, [turnos])).rows;
}

function alarmasDe(r) {
    const g = obj(r.gestion_alarmas);
    const fichas = lista(g.fichas).map((x) => ({
        clave: txt(x.clave, 60), sistema: txt(x.sistema, 40), mensaje: txt(x.mensaje), prioridad: txt(x.prioridad, 10),
        responder: textos(x.responder), causa_probable: textos(x.causa_probable), consecuencia: textos(x.consecuencia), que_hacer: textos(x.que_hacer)
    }));
    return {
        hay_gestion: esObjeto(r.gestion_alarmas), anunciadas: num(g.anunciadas), indicativo: g.indicativo === true,
        reconocidas: num(g.reconocidas), sin_reconocer: num(g.normalizadas_sin_reconocer),
        frecuentes: lista(g.mas_frecuentes).map((x) => ({ sistema: txt(x.sistema, 40), mensaje: txt(x.mensaje), prioridad: txt(x.prioridad, 10), veces: num(x.veces) })),
        fichas,
        // los registros antiguos no traen la gestión de alarmas, solo las últimas
        sueltas: lista(r.alarmas_turno).map((x) => ({ hora: txt(x.hora, 20), sistema: txt(x.sistema, 40), mensaje: txt(x.mensaje) }))
    };
}

// El informe en una forma fija, para que la pantalla no dependa de lo que traiga el registro
function cuerpo(r) {
    const prod = obj(r.produccion), oee = obj(r.oee), t = obj(r.tiempos_s), p = esObjeto(r.peso_inspeccion) ? r.peso_inspeccion : null;
    const cierre = obj(obj(r.control_de_acceso).cerrado_por);
    return {
        ...resumen(r), planta: txt(r.planta, 100), linea: txt(r.linea, 100),
        trabajadores: Array.isArray(r.trabajadores) ? r.trabajadores.map((x) => txt(x, 60)).filter(Boolean) : [],
        observaciones: txt(r.observaciones_supervisor, 800), cerrado_por: txt(cierre.nombre, 60),
        indicadores: {
            oee: num(oee.oee), disponibilidad: num(oee.disponibilidad), rendimiento: num(oee.rendimiento), calidad: num(oee.calidad),
            sobre: oee.base === 'tiempo_programado' ? 'el tiempo con orden programada' : oee.base === 'turno_completo' ? 'el turno completo' : null
        },
        tiempos: { turno: num(t.turno), programado: num(t.programado), en_marcha: num(t.en_marcha), paros: num(t.paros), paro_programado: num(t.paro_programado), sin_programa: num(t.sin_programa) },
        produccion: {
            plan: num(prod.plan), buenas: num(prod.buenas), rechazadas: num(prod.fallidas),
            sin_orden: esObjeto(prod.sin_orden) ? { buenas: num(prod.sin_orden.buenas), rechazadas: num(prod.sin_orden.rechazadas) } : null,
            causas: Object.entries(obj(prod.rechazos_por_causa)).map(([causa, piezas]) => ({ causa: causa.slice(0, 60), piezas: num(piezas) }))
        },
        // «en este turno» es lo que se puede sumar: una orden puede durar varios turnos
        ordenes: ordenesDe(r).map((o) => ({
            id: txt(o.id, 60), estado: txt(o.estado, 30), producto: txt(o.producto, 100), receta: txt(o.receta, 40), meta: num(o.meta_piezas),
            buenas_turno: num(o.producido_turno), rechazadas_turno: num(o.rechazadas_turno), buenas_total: num(o.producido),
            lotes: lista(o.lotes).map((l) => txt(l.id, 60)).filter(Boolean)
        })),
        paros: lista(r.paros).map((x) => ({ equipo: txt(x.equipo, 40), estado: txt(x.estado, 30), desde: txt(x.desde), duracion_s: num(x.duracion_s) })),
        paros_total: num(r.paros_total),
        paros_programados: lista(r.paros_programados).map((x) => ({ nombre: txt(x.nombre, 60) || txt(x.tipo, 30), motivo: txt(x.motivo), duracion_s: num(x.duracion_s), excedio: x.excedio_lo_previsto === true })),
        peso: p ? { n: num(p.n), medio_g: num(p.medio_g), desviacion_g: num(p.desviacion_g), minimo_g: num(p.minimo_g), bajo_minimo: num(p.bajo_minimo), cpk: num(p.cpk_inferior) } : null,
        alarmas: alarmasDe(r)
    };
}

async function detalleInforme(pool, almacen, id) {
    const versiones = (await pool.query(`SELECT contenido, simulado, fuente, recibido FROM mes.mensaje_scada WHERE tipo = 'registro_turno' AND id::text = $1 ORDER BY num`,
        [id])).rows;
    if (!versiones.length) return null;
    const vigente = versiones[versiones.length - 1];
    const informe = cuerpo(vigente.contenido);

    // lo que el MES sabe de ese turno. Un turno de ensayo no entra a calidad ni a los indicadores
    const { p, parametros } = await leer(pool, almacen);
    const turno = p.turnos.find((x) => x.id === id);
    const delTurno = turno ? lotesEn(turno, p, Date.parse(turno.inicio), Date.parse(turno.fin)).map((x) => x.lote.id) : [];
    // un lote que todavía se está empacando no ha entrado a calidad: se nombra igual y se dice
    const lotes = delTurno.length ? (await pool.query(`SELECT x.id, q.nombre AS producto, e.estado, u.id IS NOT NULL AS en_calidad,
            ARRAY(SELECT m.texto FROM mes.retencion_motivo m WHERE m.unidad::text = x.id AND m.turno::text = $2 ORDER BY m.num) AS motivos
        FROM unnest($1::text[]) AS x(id) LEFT JOIN mes.unidad u ON u.id::text = x.id LEFT JOIN mes.producto q ON q.id = u.producto
        LEFT JOIN mes.estado_calidad e ON e.unidad = u.id ORDER BY x.id`, [delTurno, id])).rows : [];
    const causas = await causasAnotadas(pool, [id]);
    for (const paro of informe.paros) {
        paro.causa = causas.find((c) => c.equipo === paro.equipo && c.desde.getTime() === Date.parse(paro.desde)) || null;
    }
    const pdf = (await pool.query(`SELECT octet_length(contenido)::int AS bytes, recibido, count(*) OVER ()::int AS copias FROM mes.informe_pdf
        WHERE turno::text = $1 ORDER BY num DESC LIMIT 1`, [id])).rows[0] || null;
    return {
        ...informe, simulado: vigente.simulado, lotes, pdf,
        minutos_causa: parametros.paro_exige_causa_min === undefined ? null : parametros.paro_exige_causa_min,
        versiones: versiones.map((v, i) => ({
            numero: i + 1, recibido: v.recibido, fuente: v.fuente, vigente: i === versiones.length - 1,
            cambios: i ? cambiosEntre(versiones[i - 1].contenido, v.contenido) : []
        })).reverse()
    };
}

// La copia más reciente del PDF de un turno, lista para mandarla al navegador que la pidió
async function pdfDe(pool, id) {
    const f = (await pool.query('SELECT turno::text AS id, contenido FROM mes.informe_pdf WHERE turno::text = $1 ORDER BY num DESC LIMIT 1', [id])).rows[0];
    return f ? { id: f.id, base64: f.contenido.toString('base64') } : null;
}

module.exports = { listaInformes, detalleInforme, pdfDe, cuerpo, resumen, cambiosEntre, causasAnotadas, estadoAprobacion };
