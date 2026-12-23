// Peso: qué se puede afirmar de un turno y cuánto vale cada opción en plata. Funciones puras.
//
// Lo que el SCADA entrega es la estadística de TODAS las piezas pesadas en el turno y un histograma de barras de 2 g.
// No entrega el peso de cada pieza ni por lote (S1, S2). Por eso lo de las piezas ACEPTADAS se da como un intervalo:
// entre el mínimo y el máximo que es compatible con el histograma. No se inventa una cifra exacta.
'use strict';

const ANCHO = 2;                                  // gramos de cada barra del histograma del SCADA

// ── distribución normal ──
function erfc(x) {
    const z = Math.abs(x);
    let r;
    if (z < 2) {                                  // serie de erf
        let termino = z, suma = z;
        for (let n = 1; n < 80; n++) {
            termino *= -z * z / n;
            suma += termino / (2 * n + 1);
        }
        r = 1 - (2 / Math.sqrt(Math.PI)) * suma;
    } else {                                      // fracción continua
        let f = 0;
        for (let n = 80; n >= 1; n--) f = (n / 2) / (z + f);
        r = Math.exp(-z * z) / Math.sqrt(Math.PI) / (z + f);
    }
    return x >= 0 ? r : 2 - r;
}
const phi = (z) => 0.5 * erfc(-z / Math.SQRT2);                  // acumulada
const densidad = (z) => Math.exp(-z * z / 2) / Math.sqrt(2 * Math.PI);

// ── lo que se puede afirmar de las piezas aceptadas (las que pesan al menos `limite`) ──
function aceptadas(histograma, limite) {
    let n = 0, bajos = 0, altos = 0, nDudosas = 0, sumaDudosas = 0, nSeguras = 0, sumaAltas = 0, sumaBajas = 0;
    for (const b of histograma) {
        const desde = b.desde_g, hasta = b.desde_g + ANCHO;
        if (hasta <= limite) continue;                                        // toda la barra se rechazó
        if (desde < limite) { nDudosas += b.n; continue; }                    // el límite parte la barra
        nSeguras += b.n; sumaBajas += desde * b.n; sumaAltas += hasta * b.n;
    }
    // la barra partida solo puede bajar el promedio: para el mínimo cuentan todas (en el límite); para el máximo, ninguna
    sumaDudosas = nDudosas * limite;
    n = nSeguras + nDudosas;
    if (!n) return null;
    bajos = (sumaBajas + sumaDudosas) / n;
    altos = nSeguras ? sumaAltas / nSeguras : limite + ANCHO;
    return { n_min: nSeguras, n_max: n, media_min: bajos, media_max: altos };
}

// Cuántas aceptadas pesan menos que `umbral`: [seguro, como máximo]
function aceptadasBajo(histograma, limite, umbral) {
    let seguras = 0, posibles = 0;
    for (const b of histograma) {
        const desde = Math.max(b.desde_g, limite), hasta = b.desde_g + ANCHO;
        if (hasta <= limite || desde >= umbral) continue;
        posibles += b.n;
        if (hasta <= umbral && b.desde_g >= limite) seguras += b.n;
    }
    return { seguras, posibles };
}

const veredicto = (seguroQueSi, seguroQueNo) => (seguroQueSi ? 'si' : seguroQueNo ? 'no' : 'no_se_sabe');

// peso = registro.peso_inspeccion; especificacion = fila de mes.especificacion_peso
function analizarTurno(peso, especificacion) {
    if (!peso || !Array.isArray(peso.histograma) || !peso.histograma.length) return null;
    const limite = typeof peso.limite_aplicado_g === 'number' ? peso.limite_aplicado_g : peso.minimo_g;
    if (typeof limite !== 'number') return null;
    const a = aceptadas(peso.histograma, limite);
    if (!a) return null;
    const t1 = aceptadasBajo(peso.histograma, limite, especificacion.legal_t1_g);
    const t2 = aceptadasBajo(peso.histograma, limite, especificacion.legal_t2_g);
    const maxT1 = especificacion.legal_t1_max_pct / 100;
    const promedio = veredicto(a.media_min >= especificacion.promedio_lote_min_g, a.media_max < especificacion.promedio_lote_min_g);
    const legalNo = promedio === 'no' || t2.seguras > 0 || t1.seguras / a.n_max > maxT1;
    const legalSi = promedio === 'si' && t2.posibles === 0 && t1.posibles / Math.max(1, a.n_min) <= maxT1;
    // con menos de 30 piezas, el promedio de un bloque se mueve solo por azar
    const bloques = (peso.tendencia || []).filter((x) => typeof x.medio_g === 'number' && !(x.n < 30));
    const cambio = bloques.length > 1 ? bloques[bloques.length - 1].medio_g - bloques[0].medio_g : 0;
    // Que el turno entero cumpla no dice que cada LOTE cumpla: si algún tramo promedió bajo el mínimo, un lote hecho
    // en ese rato podría no cumplir, y con estos datos no se sabe cuál. Ahí un «sí» pasa a «no se puede saber».
    const flojos = bloques.filter((x) => x.medio_g < especificacion.promedio_lote_min_g);
    const peor = flojos.length ? Math.min(...flojos.map((x) => x.medio_g)) : null;
    const dudar = (v) => (v === 'si' && flojos.length ? 'no_se_sabe' : v);
    return {
        tramos_bajo_minimo: flojos.length, peor_tramo_g: peor,
        n: peso.n, media_g: peso.medio_g, desviacion_g: peso.desviacion_g, cpk: peso.cpk_inferior === undefined ? null : peso.cpk_inferior,
        limite_linea_g: limite, limite_orden_g: peso.minimo_g === undefined ? null : peso.minimo_g,
        aceptadas: a, bajo_t1: t1, bajo_t2: t2, cumple_promedio: dudar(promedio), cumple_legal: dudar(veredicto(legalSi, legalNo)),
        cambio_en_el_turno_g: cambio,
        // criterio de arranque: si del primer bloque al último el promedio se movió más de una desviación entre piezas,
        // el turno no es estable y su Cpk no sirve para predecir
        estable: bloques.length > 1 ? Math.abs(cambio) <= peso.desviacion_g : null
    };
}

// ── simulador: de una cantidad de queso, cuánto vale cada forma de pesarlo ──
// Supuestos (sección 4.3): peso normal y proceso estable; toda pieza buena vale lo mismo pese lo que pese;
// `recupera` = parte del precio que se rescata de una rechazada, ya descontado lo que cueste rescatarla.
function simular({ masa_g, precio_pieza, empaque_fraccion, media_g, desviacion_g, limite_g, recupera }) {
    const piezas = masa_g / media_g;
    const rechazo = phi((limite_g - media_g) / desviacion_g);
    const valor = piezas * precio_pieza * ((1 - rechazo) + rechazo * recupera) - piezas * precio_pieza * empaque_fraccion;
    return { piezas, rechazo, rechazadas: piezas * rechazo, cpk: (media_g - limite_g) / (3 * desviacion_g), valor };
}

// Lo que quedaría para vender, frente a la regla legal (con la curva normal, no con datos)
function legalEsperado({ media_g, desviacion_g, limite_g }, e, piezas) {
    const z = (limite_g - media_g) / desviacion_g;
    const queda = 1 - phi(z);
    const media = media_g + desviacion_g * densidad(z) / queda;
    const bajo = (t) => Math.max(0, phi((t - media_g) / desviacion_g) - phi(z)) / queda;
    const bajoT1 = bajo(e.legal_t1_g), bajoT2 = bajo(e.legal_t2_g);
    return { media_aceptadas_g: media, pct_bajo_t1: 100 * bajoT1, piezas_bajo_t2: bajoT2 * piezas * queda,
        cumple: media >= e.promedio_lote_min_g && 100 * bajoT1 <= e.legal_t1_max_pct && bajoT2 * piezas * queda < 0.5 };
}

// Las opciones de la tabla 4.3, comparadas con la situación de partida
const OPCIONES = [
    { id: 'HOY', nombre: 'sin cambios', cambios: {} },
    { id: 'A', nombre: 'Subir el promedio a 523 g', cambios: { media_g: 523 } },
    { id: 'B', nombre: 'Bajar la variación a 2,5 g (sin contar lo que cuesta lograrlo)', cambios: { desviacion_g: 2.5 } },
    { id: 'C', nombre: 'Rechazar bajo 485 g y apuntar a 502,5 g', cambios: { media_g: 502.5, limite_g: 485 } },
    { id: 'D', nombre: 'Variación 2,5 g y apuntar a 502,5 g', cambios: { media_g: 502.5, desviacion_g: 2.5 } },
    { id: 'E', nombre: 'Solo bajar el promedio a 502,5 g', cambios: { media_g: 502.5 } }
];
const RECUPERACIONES = [0, 0.7, 0.9];

function tablaOpciones(base, especificacion) {
    return OPCIONES.map((o) => {
        const caso = { ...base, ...o.cambios };
        const s = simular({ ...caso, recupera: 0 });
        return {
            id: o.id, nombre: o.nombre, media_g: caso.media_g, desviacion_g: caso.desviacion_g, limite_g: caso.limite_g,
            piezas: s.piezas, rechazo: s.rechazo, cpk: s.cpk,
            legal: legalEsperado(caso, especificacion, s.piezas),
            frente_a_hoy: RECUPERACIONES.map((r) => simular({ ...caso, recupera: r }).valor - simular({ ...base, recupera: r }).valor)
        };
    });
}

// Con qué recuperación de la rechazada da lo mismo una opción que la otra (null si una gana siempre)
function puntoDeEquilibrio(base, otra) {
    const gana = (r) => simular({ ...base, ...otra, recupera: r }).valor - simular({ ...base, recupera: r }).valor;
    let a = 0, b = 1;
    // sin cambio de signo, o con empate (menos de un peso) en un extremo, no hay cruce: una gana siempre
    if (gana(a) * gana(b) > 0 || Math.abs(gana(a)) < 1 || Math.abs(gana(b)) < 1) return null;
    for (let i = 0; i < 60; i++) {
        const m = (a + b) / 2;
        if (gana(m) * gana(a) > 0) a = m; else b = m;
    }
    return a;
}

module.exports = { phi, aceptadas, aceptadasBajo, analizarTurno, simular, legalEsperado, tablaOpciones, puntoDeEquilibrio, RECUPERACIONES };
