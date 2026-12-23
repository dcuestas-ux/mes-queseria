// Peso y plata. Las cifras esperadas son las de la tabla 4.3 del diseño, que se calcularon aparte (en Python).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const peso = require('../src/peso');

const E = { rechazo_linea_g: 495, promedio_lote_min_g: 500, legal_t1_g: 485, legal_t1_max_pct: 2.5, legal_t2_g: 470 };
const BASE = { masa_g: 549000, precio_pieza: 9750, empaque_fraccion: 0.04, media_g: 505, desviacion_g: 7, limite_g: 495 };
const cerca = (a, b, margen, que) => assert.ok(Math.abs(a - b) <= margen, `${que}: ${a} y se esperaba ${b}`);

test('la curva normal coincide con valores conocidos', () => {
    for (const [z, v] of [[0, 0.5], [1, 0.8413447461], [-1, 0.1586552539], [1.96, 0.9750021049], [-3, 0.001349898032], [-5, 2.866515719e-7]]) {
        assert.ok(Math.abs(peso.phi(z) - v) / v < 1e-8, `phi(${z}) = ${peso.phi(z)}`);
    }
});

test('reproduce la tabla 4.3: piezas, rechazo y plata frente a hoy (miles de pesos por lote)', () => {
    const t = Object.fromEntries(peso.tablaOpciones(BASE, E).map((x) => [x.id, x]));
    const esperado = {            // rechazo %, piezas, [0 %, 70 %, 90 %]
        HOY: [7.7, 1087, [0, 0, 0]], A: [0.0, 1050, [461, -107, -269]], B: [0.0, 1087, [811, 243, 81]],
        C: [0.6, 1092, [796, 274, 125]], D: [0.1, 1092, [848, 290, 130]], E: [14.2, 1092, [-650, -160, -19]]
    };
    for (const [id, [rechazo, piezas, plata]] of Object.entries(esperado)) {
        cerca(100 * t[id].rechazo, rechazo, 0.05, `${id} rechazo`);
        cerca(t[id].piezas, piezas, 0.6, `${id} piezas`);
        t[id].frente_a_hoy.forEach((v, i) => cerca(v / 1000, plata[i], 0.5, `${id} plata ${i}`));
    }
    cerca(t.A.cpk, 1.33, 0.005, 'Cpk de A');
    cerca(t.HOY.cpk, 0.48, 0.005, 'Cpk de hoy');
});

test('el punto de equilibrio entre subir a 523 g y quedarse es recuperar el 57 %', () => {
    cerca(peso.puntoDeEquilibrio(BASE, { media_g: 523 }), 0.57, 0.005, 'equilibrio');
    assert.equal(peso.puntoDeEquilibrio(BASE, { media_g: 505, desviacion_g: 2.5 }), null);   // gana siempre
});

test('la regla legal: bajar a 485 g el rechazo cumple en el cálculo; rechazar bajo 470 con promedio 495 no', () => {
    const t = Object.fromEntries(peso.tablaOpciones(BASE, E).map((x) => [x.id, x]));
    assert.ok(t.C.legal.cumple && t.HOY.legal.cumple);
    assert.equal(peso.legalEsperado({ media_g: 495, desviacion_g: 7, limite_g: 470 }, E, 1100).cumple, false);
});

test('de un histograma sale un intervalo para las aceptadas, y el intervalo contiene la verdad', () => {
    // piezas conocidas; el histograma se arma como lo hace el SCADA, en barras de 2 g
    let semilla = 7;
    const azar = () => (semilla = (semilla * 48271) % 2147483647) / 2147483647;
    for (let caso = 0; caso < 200; caso++) {
        const media = 495 + azar() * 20;
        const pesos = Array.from({ length: 400 }, () => media + (azar() + azar() + azar() - 1.5) * 12);
        const barras = new Map();
        for (const w of pesos) barras.set(Math.floor(w / 2) * 2, (barras.get(Math.floor(w / 2) * 2) || 0) + 1);
        const histograma = [...barras].sort((a, b) => a[0] - b[0]).map(([desde_g, n]) => ({ desde_g, n }));
        const limite = 495;
        const reales = pesos.filter((w) => w >= limite);
        const real = reales.reduce((a, b) => a + b, 0) / reales.length;
        const a = peso.aceptadas(histograma, limite);
        assert.ok(a.media_min <= real + 1e-9 && real <= a.media_max + 1e-9, `caso ${caso}: ${a.media_min} ≤ ${real} ≤ ${a.media_max}`);
        assert.ok(a.n_min <= reales.length && reales.length <= a.n_max);
        for (const umbral of [485, 497, 501]) {
            const verdad = reales.filter((w) => w < umbral).length;
            const b = peso.aceptadasBajo(histograma, limite, umbral);
            assert.ok(b.seguras <= verdad && verdad <= b.posibles, `caso ${caso}, bajo ${umbral}: ${b.seguras} ≤ ${verdad} ≤ ${b.posibles}`);
        }
    }
});

test('con los turnos simulados: el A es estable y cumple; el C tiene deriva', () => {
    const leer = (n) => JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'datos_prueba', 'scada_simulado', 'tres_turnos', n), 'utf8')).peso_inspeccion;
    const a = peso.analizarTurno(leer('TURNO-E16-20261123-0600.json'), E);
    assert.deepEqual([a.cumple_promedio, a.cumple_legal, a.estable], ['si', 'si', true]);
    const c = peso.analizarTurno(leer('TURNO-E16-20261123-2200.json'), E);
    assert.equal(c.estable, false);
    assert.ok(c.cambio_en_el_turno_g < -10);
});

// Visto en la pantalla: el turno C salía «cumple» aunque su último tramo promedió 496 g
test('un turno que en total cumple, pero con tramos bajo el mínimo, no se da por cumplido', () => {
    const p = JSON.parse(fs.readFileSync(path.join(__dirname, '..', 'datos_prueba', 'scada_simulado', 'tres_turnos', 'TURNO-E16-20261123-2200.json'), 'utf8')).peso_inspeccion;
    const c = peso.analizarTurno(p, E);
    assert.ok(c.aceptadas.media_min >= 500, 'en total sí cumple');
    assert.deepEqual([c.cumple_promedio, c.cumple_legal], ['no_se_sabe', 'no_se_sabe']);
    assert.deepEqual([c.tramos_bajo_minimo, c.peor_tramo_g], [2, 496.3]);
    const sinTramos = peso.analizarTurno({ ...p, tendencia: [] }, E);
    assert.deepEqual([sinTramos.cumple_promedio, sinTramos.tramos_bajo_minimo], ['si', 0]);
});

test('sin histograma no se afirma nada', () => {
    assert.equal(peso.analizarTurno(undefined, E), null);
    assert.equal(peso.analizarTurno({ medio_g: 505, minimo_g: 495 }, E), null);
});
