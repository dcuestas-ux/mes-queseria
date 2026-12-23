// Duración de los lotes. Las cifras esperadas son las de la tabla 4.4 del diseño, calculadas aparte (en Python).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const t = require('../src/tiempos');
const { scadaDeMentira, SIN_SCADA, SCADA } = require('./scada_de_mentira');
const { armarParo } = require('../src/pedidos');
const { crearAlmacen } = require('../src/almacen_memoria');
const { importar } = require('../src/importador');
const { proyectar } = require('../src/proyeccion');

const BASE = path.join(__dirname, '..', 'datos_prueba', 'scada_simulado');
async function datos() {
    const a = crearAlmacen();
    for (const d of ['tres_turnos', 'dia_tipico']) {
        for (const f of fs.readdirSync(path.join(BASE, d))) await importar(a, fs.readFileSync(path.join(BASE, d, f), 'utf8'), { simulado: true });
    }
    const p = await proyectar(a);
    const registros = (await a.vigentes()).filter((m) => m.tipo === 'registro_turno').map((m) => m.registro);
    const lote = (id) => p.lotes.find((l) => l.id === id);
    return { p, registros, lote, de: (id) => t.descomponer(lote(id), registros) };
}
const cerca = (a, b, margen, que) => assert.ok(Math.abs(a - b) <= margen, `${que}: ${a} y se esperaba ${b}`);
const min = (s) => s / 60;

test('reproduce la tabla 4.4: total, ideal, línea parada, marcha lenta y sin datos', async () => {
    const d = await datos();
    //                      total (h*60+min), ideal, parada, lenta, sin datos (s)
    // 0231: la lenta es 368,6 s = 6,1 min. La tabla decía 6,2 por redondear dos veces; se corrigió en el diseño.
    const esperado = {
        'B-Q1-0231': [118, 109.8, 2.2, 6.1, 0], 'B-Q1-0241': [137, 109.8, 9.0, 18.4, 5],
        'B-Q1-0233': [161, 109.8, 41.5, 9.5, 0], 'B-Q2-0112': [116, 81.9, 20.2, 13.6, 0]
    };
    for (const [id, [total, ideal, parada, lenta, nada]] of Object.entries(esperado)) {
        const x = d.de(id);
        cerca(Math.floor(min(x.duracion_s)), total, 1, `${id} total`);
        cerca(min(x.partes.ideal), ideal, 0.05, `${id} ideal`);
        const parado = x.partes.paro_no_programado + x.partes.paro_programado + x.partes.sin_programa;
        cerca(min(parado), parada, 0.05, `${id} parada`);
        cerca(min(x.partes.marcha_lenta), lenta, 0.05, `${id} lenta`);
        cerca(x.partes.sin_datos, nada, 1, `${id} sin datos`);
    }
});

test('el detalle por estado también coincide: falla, detenida y sin comunicación', async () => {
    const d = await datos();
    const b = d.de('B-Q1-0233').parado_por_estado_s;
    cerca(min(b.FALLA), 25, 0.05, 'falla'); cerca(min(b.DETENIDO), 15.5, 0.05, 'detenida'); cerca(min(b.SIN_COM), 1, 0.05, 'sin comunicación');
    const q = d.de('B-Q2-0112').parado_por_estado_s;
    cerca(min(q.FALLA), 14, 0.05, 'falla Q2'); cerca(min(q.DETENIDO), 6.2, 0.05, 'detenida Q2');
});

test('las partes suman exactamente el total en todos los lotes terminados', async () => {
    const d = await datos();
    const terminados = d.p.lotes.filter((l) => l.inicio && l.fin);
    assert.equal(terminados.length, 4);
    for (const l of terminados) {
        const x = t.descomponer(l, d.registros);
        const suma = t.PARTES.reduce((s, k) => s + x.partes[k], 0);
        cerca(suma, x.duracion_s, 1e-6, l.id);
        assert.ok(t.PARTES.every((k) => x.partes[k] >= -1e-6), `${l.id} tiene una parte negativa`);
    }
});

test('un lote sin terminar no se descompone', async () => {
    const d = await datos();
    for (const id of ['B-Q1-0232', 'B-Q1-0235', 'B-Q1-0237']) assert.equal(d.de(id), null, id);
});

// tramos artificiales, de un solo turno
const hora = (s) => new Date(Date.parse('2026-11-23T10:00:00Z') + s * 1000).toISOString();
const tramo = (estado, a, b) => ({ estado, desde: hora(a), hasta: hora(b) });
const registro = (linea, programa, extra = {}) => ({ id: 'T', inicio: hora(0), fin: hora(10000), ciclo_ideal_s: 6, linea_tiempo: { linea, programa }, ...extra });
const lote = (piezas = 100) => ({ inicio: hora(0), fin: hora(1000), buenas: piezas, rechazadas: 0 });

test('lo parado se separa en programado, sin orden y no programado según lo que había en ese rato', () => {
    const r = registro([tramo('EN_MARCHA', 0, 600), tramo('DETENIDO', 600, 900), tramo('EN_MARCHA', 900, 1000)],
        [tramo('PROGRAMADO', 0, 700), tramo('PARO_PROG', 700, 800), tramo('SIN_PROGRAMA', 800, 1000)]);
    const x = t.descomponer(lote(), [r]).partes;
    assert.deepEqual([x.paro_no_programado, x.paro_programado, x.sin_programa, x.ideal, x.marcha_lenta, x.sin_datos], [100, 100, 100, 600, 100, 0]);
});

// El nombre de cada estado lo pone el SCADA. Esta prueba no lo escribe a mano: lo producen sus funciones de verdad
// (solo se leen). La de arriba usaba un nombre que el SCADA nunca manda, y por eso el fallo no se veía.
test('un paro programado que anota el SCADA se cuenta como programado', { skip: SIN_SCADA }, () => {
    const s = scadaDeMentira({ inicio: Date.parse('2026-11-23T10:00:00Z') });
    const calcular = () => { s.correr('20_oee', {}); s.correr('20_historial', {}); };
    const dejarParada = (segundos) => { for (let i = 0; i < segundos; i++) { s.segundo('DETENIDO'); calcular(); } };
    calcular();
    dejarParada(60);                                                       // sin orden
    const paro = armarParo({ tipo: 'CIP', duracion_min: 5, motivo: 'Lavado entre lotes' }, { ahora: new Date(s.ahora()) }).cuerpo;
    s.recibir('apm/mes/paro', JSON.stringify({ id: 'PP-20261123-M01', ...paro }));
    dejarParada(120);                                                      // en paro programado

    const h = s.scada().historial, iso = (x) => new Date(x).toISOString();
    const fila = (f) => f.map((p) => ({ estado: p.estado, desde: iso(p.desde), hasta: iso(p.hasta) }));
    const r = { id: 'T', inicio: iso(h.inicio), fin: iso(s.ahora()), ciclo_ideal_s: 6, linea_tiempo: { linea: fila(h.filas.linea), programa: fila(h.filas.programa) } };
    const x = t.descomponer({ inicio: r.inicio, fin: r.fin, buenas: 0, rechazadas: 0 }, [r]).partes;
    const cerca = (valor, esperado) => assert.ok(Math.abs(valor - esperado) <= 3, `${JSON.stringify(x)} · programa del SCADA: ${r.linea_tiempo.programa.map((p) => p.estado)}`);
    cerca(x.paro_programado, 120);
    cerca(x.sin_programa, 60);
    cerca(x.paro_no_programado, 0);

    // si el SCADA agrega o cambia un estado de esa fila, aquí se nota
    const linea = fs.readFileSync(path.join(SCADA, 'tools', 'funciones', '20_oee.js'), 'utf8').split('\n').find((l) => l.startsWith('o.estadoPrograma = '));
    assert.deepEqual([...linea.matchAll(/'([A-Z_]+)'/g)].map((m) => m[1]).sort(), ['PARO_PROG', 'PROGRAMADO', 'SIN_PROGRAMA']);
});

test('un hueco queda como «sin datos» y no se reparte; sin fila de programa el paro no se excusa', () => {
    const x = t.descomponer(lote(), [registro([tramo('EN_MARCHA', 0, 650), tramo('FALLA', 750, 800)], [])]).partes;
    assert.deepEqual([x.sin_datos, x.paro_no_programado, x.ideal, x.marcha_lenta], [300, 50, 600, 50]);
});

test('tramos repetidos o pisados no se cuentan dos veces', () => {
    const r = registro([tramo('EN_MARCHA', 0, 700), tramo('EN_MARCHA', 0, 700), tramo('DETENIDO', 650, 1000)], [tramo('PROGRAMADO', 0, 1000)]);
    const x = t.descomponer(lote(), [r]);
    cerca(t.PARTES.reduce((s, k) => s + x.partes[k], 0), 1000, 1e-9, 'suma');
    assert.deepEqual([x.partes.ideal + x.partes.marcha_lenta, x.partes.paro_no_programado, x.partes.sin_datos], [700, 300, 0]);
});

test('si la línea marchó menos que el tiempo ideal, no sale una parte negativa y se avisa', () => {
    const x = t.descomponer(lote(1000), [registro([tramo('EN_MARCHA', 0, 400)], [])]);
    assert.deepEqual([x.partes.ideal, x.partes.marcha_lenta, x.partes.sin_datos, x.ideal_teorico_s], [400, 0, 600, 6000]);
    assert.match(x.avisos.join(' '), /menos de lo que pedirían/);
});

test('sin línea de tiempo todo es «sin datos»; con 60 tramos o ciclo cambiado se avisa', () => {
    const nada = t.descomponer(lote(), [registro([], [])]);
    assert.equal(nada.partes.sin_datos, 1000);
    const muchos = Array.from({ length: 60 }, (_, i) => tramo('EN_MARCHA', i * 10, i * 10 + 10));
    assert.match(t.descomponer(lote(), [registro(muchos, [])]).avisos.join(' '), /60 tramos/);
    const dos = [registro([tramo('EN_MARCHA', 0, 500)], [], { fin: hora(500) }),
        registro([tramo('EN_MARCHA', 500, 1000)], [], { id: 'U', inicio: hora(500), ciclo_ideal_s: 8 })];
    const x = t.descomponer(lote(), dos);
    assert.deepEqual([x.ideal_teorico_s, x.partes.ideal, x.partes.marcha_lenta], [null, 0, 1000]);
});

test('la comparación: el 0233 está fuera de lo normal y la diferencia con el más rápido es sobre todo línea parada', async () => {
    const d = await datos();
    const lista = d.p.lotes.filter((l) => l.inicio && l.fin).map((l) => ({ id: l.id, producto: l.id.slice(2, 4), piezas_programadas: l.piezas, ...d.de(l.id) }));
    const c = Object.fromEntries(t.comparar(lista, 15).map((x) => [x.id, x]));
    assert.deepEqual([c['B-Q1-0233'].fuera_de_lo_normal, c['B-Q1-0241'].fuera_de_lo_normal, c['B-Q1-0231'].fuera_de_lo_normal], [true, false, false]);
    assert.equal(c['B-Q1-0233'].referencia, 'B-Q1-0231');
    assert.deepEqual([c['B-Q2-0112'].mediana_s, c['B-Q2-0112'].fuera_de_lo_normal, c['B-Q2-0112'].referencia], [null, false, null]);
    const uno = t.diferencia(c['B-Q1-0233'], c['B-Q1-0231']);
    cerca(Object.values(uno).reduce((s, x) => s + x, 0), c['B-Q1-0233'].duracion_s - c['B-Q1-0231'].duracion_s, 1e-6, 'la suma de diferencias');
    assert.equal(t.principal(uno).parte, 'paro_no_programado');
    cerca(min(uno.paro_no_programado), 39, 1, 'minutos de más parada');
    // la misma cantidad de quesos, y esta vez la demora es de otra clase
    assert.equal(t.principal(t.diferencia(c['B-Q1-0241'], c['B-Q1-0231'])).parte, 'marcha_lenta');
    assert.equal(t.principal(t.diferencia(c['B-Q1-0231'], c['B-Q1-0233'])), null);
});

test('los paros de un lote son los que coinciden con él, con lo que cayó dentro', async () => {
    const d = await datos();
    const paros = t.parosDelLote(d.lote('B-Q1-0233'), d.p.paros);
    assert.ok(paros.some((x) => x.estado === 'FALLA' && Math.round(x.dentro_s / 60) === 25));
    assert.ok(paros.every((x) => x.dentro_s > 0 && x.dentro_s <= x.duracion_s + 1 && x.turno === 'TURNO-E16-20261123-1400'));
});
