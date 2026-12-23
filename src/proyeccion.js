// De los mensajes guardados a turnos, órdenes, lotes y paros. Se calcula siempre desde los mensajes vigentes,
// así que el resultado no depende del orden ni de cuántas veces llegaron.
'use strict';
const { canonico } = require('./registros');

const suma = (lista, f) => lista.reduce((t, x) => t + f(x), 0);
const o = (x) => (x === undefined ? null : x);        // un dato que no llegó es «desconocido», no cero

function turnoDe(m) {
    const r = m.registro;
    const ordenes = [...(r.orden ? [r.orden] : []), ...(r.ordenes_cerradas || [])];
    const sinOrden = r.produccion.sin_orden;
    // Cuadre (C-14): lo bueno del turno = lo que cada orden produjo EN ESTE turno + lo producido sin orden
    const sePuede = !!sinOrden && ordenes.every((x) => x.producido_turno !== undefined && x.rechazadas_turno !== undefined);
    let cuadre = null;
    if (sePuede) {
        const buenas = suma(ordenes, (x) => x.producido_turno) + sinOrden.buenas === r.produccion.buenas;
        // Sin inspección, «fallidas» son tomas del robot y no se comparan con rechazos por orden
        const rechazos = r.produccion.calidad_origen !== 'inspeccion_E18' ? null
            : suma(ordenes, (x) => x.rechazadas_turno) + sinOrden.rechazadas === r.produccion.fallidas;
        cuadre = buenas && rechazos !== false;
    }
    return {
        id: m.id, inicio: r.inicio, fin: r.fin, simulado: m.simulado,
        ensayo: r.datos_de_ensayo === true,
        provisional: r.datos_turno_completos === undefined ? null : r.datos_turno_completos === false,
        buenas: r.produccion.buenas, rechazadas: r.produccion.fallidas,
        sin_orden: o(sinOrden),
        cuadre, revisiones: m.numero_revisiones,
        paros_listados: (r.paros || []).length, paros_total: o(r.paros_total),
        participacion: ordenes.map((x) => ({ orden: x.id, buenas: o(x.producido_turno), rechazadas: o(x.rechazadas_turno) }))
    };
}

// Una orden llega por tres caminos: su registro de cierre, la lista de cerradas de un turno y la «foto» de la vigente
// al cerrar un turno. Se cuenta UNA vez: manda el registro final; sin él, la foto del turno más reciente.
function ordenesDe(mensajes) {
    const finales = new Map(), fotos = new Map();
    const anotar = (mapa, id, dato) => mapa.set(id, [...(mapa.get(id) || []), dato]);
    for (const m of mensajes) {
        if (m.tipo === 'registro_orden') anotar(finales, m.id, { orden: m.registro, simulado: m.simulado });
        else {
            for (const x of m.registro.ordenes_cerradas || []) anotar(finales, x.id, { orden: x, simulado: m.simulado });
            if (m.registro.orden) anotar(fotos, m.registro.orden.id, { orden: m.registro.orden, simulado: m.simulado, hasta: m.registro.fin });
        }
    }
    const ids = [...new Set([...finales.keys(), ...fotos.keys()])].sort();
    return ids.map((id) => {
        const f = (finales.get(id) || []).slice().sort((a, b) => String(a.orden.cierre).localeCompare(String(b.orden.cierre)));
        const p = (fotos.get(id) || []).slice().sort((a, b) => a.hasta.localeCompare(b.hasta));
        const elegido = f.length ? f[f.length - 1] : p[p.length - 1];
        const x = elegido.orden;
        // dos registros finales distintos del mismo id: no se esconde, se marca
        const contenido = (y) => canonico({ estado: y.estado, producido: y.producido, rechazadas: y.rechazadas, cierre: y.cierre });
        return {
            id, estado: x.estado, cierre: f.length ? o(x.cierre) : null, final: f.length > 0,
            a_tiempo: f.length ? o(x.a_tiempo) : null, ventana_s: o(x.ventana_programada_s), conflicto: new Set(f.map((y) => contenido(y.orden))).size > 1,
            simulado: elegido.simulado, producto: o(x.producto), receta: o(x.receta), tina: o(x.tina),
            meta_piezas: o(x.meta_piezas), buenas: x.producido, rechazadas: x.rechazadas,
            lotes: x.lotes.map((l) => ({ id: l.id, orden: id, piezas: o(l.piezas), buenas: l.buenas, rechazadas: l.rechazadas, inicio: o(l.inicio), fin: o(l.fin) }))
        };
    });
}

function parosDe(mensajes) {
    return mensajes.filter((m) => m.tipo === 'registro_turno').flatMap((m) => (m.registro.paros || []).map((p) => ({
        turno: m.id, equipo: p.equipo, estado: p.estado, desde: p.desde, hasta: p.hasta, duracion_s: p.duracion_s,
        causa: null                                   // el SCADA no la manda todavía (F-12, S3)
    })));
}

async function proyectar(almacen) {
    const mensajes = await almacen.vigentes();
    const turnos = mensajes.filter((m) => m.tipo === 'registro_turno').map(turnoDe).sort((a, b) => a.inicio.localeCompare(b.inicio));
    const ordenes = ordenesDe(mensajes);
    for (const ord of ordenes) {
        const partes = turnos.flatMap((t) => t.participacion.filter((p) => p.orden === ord.id));
        const completas = partes.length && partes.every((p) => p.buenas !== null && p.rechazadas !== null);
        ord.turnos = partes.length;
        ord.suma_turnos = completas ? { buenas: suma(partes, (p) => p.buenas), rechazadas: suma(partes, (p) => p.rechazadas) } : null;
    }
    return { turnos, ordenes, lotes: ordenes.flatMap((x) => x.lotes), paros: parosDe(mensajes) };
}

// Totales: se suman cantidades de los turnos, nunca los acumulados de las órdenes. Los turnos de ensayo no cuentan.
function totales(turnos) {
    const cuentan = turnos.filter((t) => !t.ensayo);
    return {
        turnos: cuentan.length, excluidos_por_ensayo: turnos.length - cuentan.length,
        provisionales: cuentan.filter((t) => t.provisional === true).length,
        descuadrados: cuentan.filter((t) => t.cuadre === false).length,
        buenas: suma(cuentan, (t) => t.buenas), rechazadas: suma(cuentan, (t) => t.rechazadas),
        incluye_simulados: cuentan.some((t) => t.simulado)
    };
}

module.exports = { proyectar, totales };
