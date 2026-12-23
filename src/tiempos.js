// Por qué un lote tardó lo que tardó en el empaque (E16). Funciones puras.
//
//   duración (inicio → fin del lote) = tiempo ideal + marcha lenta + paro no programado + paro programado
//                                      + sin orden programada + sin datos
//
// La suma es exacta por construcción. Lo que no se sabe queda como «sin datos»: no se reparte entre las demás partes.
// El SCADA permite saber CUÁNTO estuvo parada o lenta la línea; no POR QUÉ fue lenta (S5) ni la causa de un paro (S3).
'use strict';

const PARTES = ['ideal', 'paro_no_programado', 'paro_programado', 'sin_programa', 'marcha_lenta', 'sin_datos'];
const MAX_TRAMOS = 60;                            // el registro de turno recorta cada fila a 60 tramos
const ms = (t) => Date.parse(t);

// Recorta los tramos a [a, b], los ordena y quita lo que se pise (para no contar dos veces)
function recortar(tramos, a, b) {
    const dentro = tramos.map((s) => ({ estado: s.estado, x: Math.max(a, ms(s.desde)), y: Math.min(b, ms(s.hasta)) }))
        .filter((s) => s.y > s.x).sort((p, q) => p.x - q.x || p.y - q.y);
    let hasta = a;
    const limpios = [];
    for (const s of dentro) {
        const x = Math.max(s.x, hasta);
        if (s.y > x) { limpios.push({ ...s, x }); hasta = s.y; }
    }
    return limpios;
}

// registros: los registros de turno que NO son de ensayo
function descomponer(lote, registros) {
    if (!lote.inicio || !lote.fin) return null;
    const a = ms(lote.inicio), b = ms(lote.fin);
    if (!(b > a)) return null;
    const tocan = registros.filter((r) => ms(r.inicio) < b && ms(r.fin) > a);
    const fila = (r, k) => (r.linea_tiempo && r.linea_tiempo[k]) || [];
    const linea = recortar(tocan.flatMap((r) => fila(r, 'linea')), a, b);
    const programa = recortar(tocan.flatMap((r) => fila(r, 'programa')), a, b);

    const seg = { paro_no_programado: 0, paro_programado: 0, sin_programa: 0 };
    const porEstado = {};
    let marcha = 0, cubierto = 0;
    for (const s of linea) {
        const largo = (s.y - s.x) / 1000;
        cubierto += largo;
        if (s.estado === 'EN_MARCHA') { marcha += largo; continue; }
        porEstado[s.estado] = (porEstado[s.estado] || 0) + largo;
        // lo parado se separa según qué había programado en ese mismo rato
        let repartido = 0;
        for (const p of programa) {
            const comun = (Math.min(s.y, p.y) - Math.max(s.x, p.x)) / 1000;
            if (comun <= 0) continue;
            repartido += comun;
            if (p.estado === 'PARO_PROG') seg.paro_programado += comun;       // así lo escribe el SCADA en la fila «programa»
            else if (p.estado === 'SIN_PROGRAMA') seg.sin_programa += comun;
            else seg.paro_no_programado += comun;
        }
        seg.paro_no_programado += largo - repartido;      // sin fila de programa no se puede excusar el paro
    }

    const duracion = (b - a) / 1000;
    const ciclos = [...new Set(tocan.map((r) => r.ciclo_ideal_s).filter((x) => x > 0))];
    const piezas = lote.buenas + lote.rechazadas;
    const idealTeorico = ciclos.length === 1 ? piezas * ciclos[0] : null;
    // En marcha menos de lo ideal solo puede ser porque faltan datos o el ciclo ideal está mal puesto
    const ideal = idealTeorico === null ? 0 : Math.min(idealTeorico, marcha);
    const partes = { ideal, ...seg, marcha_lenta: marcha - ideal, sin_datos: duracion - cubierto };

    const avisos = [];
    if (!linea.length) avisos.push('El registro no trae la línea de tiempo de este lote.');
    if (ciclos.length > 1) avisos.push('El ciclo ideal cambió durante el lote: no se separa el tiempo ideal de la marcha lenta.');
    if (idealTeorico !== null && linea.length && marcha < idealTeorico) {
        avisos.push('La línea marchó menos de lo que pedirían esas piezas a ciclo ideal: faltan datos o el ciclo ideal es mayor que el real.');
    }
    if (tocan.some((r) => fila(r, 'linea').length >= MAX_TRAMOS || fila(r, 'programa').length >= MAX_TRAMOS)) {
        avisos.push('Un turno llegó al tope de 60 tramos: lo que falte aparece como «sin datos» (S4).');
    }
    return {
        duracion_s: duracion, piezas, ciclo_ideal_s: ciclos.length === 1 ? ciclos[0] : null,
        ideal_teorico_s: idealTeorico, partes, parado_por_estado_s: porEstado, avisos, turnos: tocan.map((r) => r.id)
    };
}

// Los paros del registro que coinciden con el lote
function parosDelLote(lote, paros) {
    if (!lote.inicio || !lote.fin) return [];
    const a = ms(lote.inicio), b = ms(lote.fin);
    return paros.map((p) => ({ ...p, dentro_s: (Math.min(b, ms(p.hasta)) - Math.max(a, ms(p.desde))) / 1000 }))
        .filter((p) => p.dentro_s > 0).sort((x, y) => x.desde.localeCompare(y.desde));
}

const mediana = (lista) => {
    const o = [...lista].sort((x, y) => x - y), m = Math.floor(o.length / 2);
    return o.length % 2 ? o[m] : (o[m - 1] + o[m]) / 2;
};

// Compara cada lote con los de su mismo producto y tamaño. `fueraPct`: cuánto sobre la mediana ya no es normal (T-02).
// Con menos de tres lotes no se dice qué es «normal».
function comparar(lotes, fueraPct) {
    const grupos = new Map();
    for (const l of lotes) {
        const k = `${l.producto}|${l.piezas_programadas}`;
        grupos.set(k, [...(grupos.get(k) || []), l]);
    }
    return lotes.map((l) => {
        const g = grupos.get(`${l.producto}|${l.piezas_programadas}`);
        const med = g.length >= 3 ? mediana(g.map((x) => x.duracion_s)) : null;
        const rapido = g.reduce((m, x) => (x.duracion_s < m.duracion_s ? x : m));
        return {
            ...l, grupo: g.map((x) => x.id), mediana_s: med, sobre_mediana_pct: med ? 100 * (l.duracion_s / med - 1) : null,
            fuera_de_lo_normal: med !== null && l.duracion_s > med * (1 + fueraPct / 100),
            referencia: rapido.id === l.id ? null : rapido.id
        };
    });
}

// Diferencia entre dos lotes, parte por parte. La suma de las diferencias es la diferencia de duración.
const diferencia = (lote, otro) => Object.fromEntries(PARTES.map((k) => [k, lote.partes[k] - otro.partes[k]]));

const SUGERENCIAS = {
    paro_no_programado: { quien: 'Mantenimiento y jefe de quesería', que: 'Revisar los paros no programados y registrar su causa; priorizar la que se repita.' },
    paro_programado: { quien: 'Jefe de quesería', que: 'Revisar la limpieza, el cambio o el descanso: cuánto se previó y cuánto duró.' },
    sin_programa: { quien: 'Jefe de quesería', que: 'Hubo línea parada sin orden vigente: revisar a qué hora se mandó la orden.' },
    marcha_lenta: { quien: 'Jefe de quesería y mantenimiento', que: 'Revisar la llegada de queso, el robot y la película. El SCADA todavía no dice cuál fue (S5).' },
    sin_datos: { quien: 'Quien revise el registro', que: 'Faltan datos de la línea de tiempo: no se puede explicar esa parte.' },
    ideal: { quien: 'Jefe de quesería', que: 'La diferencia está en la cantidad de piezas o en el ciclo ideal.' }
};

// En qué parte está la mayor demora frente a otro lote (null si no tardó más)
function principal(dif) {
    const [k, v] = Object.entries(dif).filter(([x]) => x !== 'ideal').reduce((m, x) => (x[1] > m[1] ? x : m), ['ideal', 0]);
    return v > 60 ? { parte: k, segundos: v, ...SUGERENCIAS[k] } : null;
}

module.exports = { descomponer, parosDelLote, comparar, diferencia, principal, mediana, recortar, PARTES };
