// Pruebas de la importación (fase 1) con registros SIMULADOS del SCADA.
// Las cifras esperadas de los tres turnos salen de la «clave de respuestas» del SCADA, no de este código.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { crearAlmacen } = require('../src/almacen_memoria');
const { importar } = require('../src/importador');
const { proyectar, totales } = require('../src/proyeccion');

const BASE = path.join(__dirname, '..', 'datos_prueba', 'scada_simulado');
const carpeta = (n) => fs.readdirSync(path.join(BASE, n)).filter((f) => f.endsWith('.json')).sort()
    .map((f) => ({ f, texto: fs.readFileSync(path.join(BASE, n, f), 'utf8') }));
const TODOS = () => [...carpeta('tres_turnos'), ...carpeta('dia_tipico')];
const registro = (n, f) => JSON.parse(fs.readFileSync(path.join(BASE, n, f), 'utf8'));

async function cargar(lista, almacen = crearAlmacen()) {
    const estados = [];
    for (const { texto } of lista) estados.push((await importar(almacen, texto, { simulado: true })).estado);
    return { almacen, estados, datos: await proyectar(almacen) };
}

test('los tres turnos de demostración cuadran con la clave de respuestas', async () => {
    const { datos } = await cargar(carpeta('tres_turnos'));
    const esperado = { 'TURNO-E16-20261123-0600': [1635, 9], 'TURNO-E16-20261123-1400': [1265, 6], 'TURNO-E16-20261123-2200': [1125, 239] };
    assert.equal(datos.turnos.length, 3);
    for (const t of datos.turnos) {
        assert.deepEqual([t.buenas, t.rechazadas], esperado[t.id], t.id);
        assert.equal(t.cuadre, true, t.id);
    }
    const tot = totales(datos.turnos);
    assert.deepEqual([tot.buenas, tot.rechazadas], [4025, 254]);
});

test('importar dos veces da exactamente lo mismo', async () => {
    const una = await cargar(TODOS());
    const dos = await cargar(TODOS(), una.almacen);
    assert.ok(una.estados.every((e) => e === 'nuevo'));
    assert.ok(dos.estados.every((e) => e === 'repetido'));
    assert.deepEqual(dos.datos, una.datos);
});

test('el orden de llegada no cambia el resultado', async () => {
    const directo = await cargar(TODOS());
    const alReves = await cargar(TODOS().reverse());
    assert.deepEqual(alReves.datos, directo.datos);
});

test('una orden que llega por su cierre y dentro del turno se cuenta una vez', async () => {
    const { datos } = await cargar(carpeta('tres_turnos'));
    const uno = datos.ordenes.filter((x) => x.id === 'OP-20261123-01');
    assert.equal(uno.length, 1);
    assert.equal(uno[0].conflicto, false);
    assert.equal(new Set(datos.lotes.map((l) => l.id)).size, datos.lotes.length);
});

test('orden que cruza dos turnos: la suma de cada turno es el total, sin contar dos veces', async () => {
    const { datos } = await cargar(carpeta('dia_tipico'));
    const q1 = datos.ordenes.find((x) => x.id === 'OP-20261125-Q1');
    assert.equal(q1.turnos, 2);
    assert.deepEqual(q1.suma_turnos, { buenas: q1.buenas, rechazadas: q1.rechazadas });
});

test('sin registro final, la orden queda como foto del turno y no como cerrada', async () => {
    const { datos } = await cargar(carpeta('tres_turnos'));
    const tres = datos.ordenes.find((x) => x.id === 'OP-20261123-03');
    assert.equal(tres.final, false);
    assert.equal(tres.estado, 'EN_CURSO');
});

test('un registro final no lo pisa una foto más vieja que llega después', async () => {
    const dia = carpeta('dia_tipico');
    const primeroCierres = [...dia.filter((x) => x.f.startsWith('ORDEN')), ...dia.filter((x) => x.f.startsWith('TURNO'))];
    const { datos } = await cargar(primeroCierres);
    assert.ok(datos.ordenes.every((x) => x.final && x.estado === 'COMPLETADA'));
});

test('el turno sin responsable queda provisional', async () => {
    const { datos } = await cargar(carpeta('tres_turnos'));
    assert.deepEqual(datos.turnos.filter((t) => t.provisional).map((t) => t.id), ['TURNO-E16-20261123-1400']);
});

test('los turnos de ensayo no entran en los totales', async () => {
    const r = registro('tres_turnos', 'TURNO-E16-20261123-0600.json');
    const { datos } = await cargar([{ texto: JSON.stringify({ ...r, datos_de_ensayo: true }) }]);
    const tot = totales(datos.turnos);
    assert.deepEqual([tot.turnos, tot.excluidos_por_ensayo, tot.buenas], [0, 1, 0]);
});

test('una corrección se guarda como revisión, y la copia vieja no la deshace', async () => {
    const viejo = registro('tres_turnos', 'TURNO-E16-20261123-1400.json');
    const completo = { ...viejo, datos_turno_completos: true, responsable: 'Supervisor de prueba' };
    const almacen = crearAlmacen();
    const pasos = [];
    for (const r of [viejo, completo, viejo]) pasos.push((await importar(almacen, JSON.stringify(r), { simulado: true })).estado);
    assert.deepEqual(pasos, ['nuevo', 'corregido', 'repetido']);
    assert.equal((await almacen.revisiones('registro_turno', viejo.id)).length, 2);
    assert.equal((await proyectar(almacen)).turnos[0].provisional, false);
});

test('que el SCADA anote el acuse en su archivo no cuenta como cambio', async () => {
    const r = registro('tres_turnos', 'TURNO-E16-20261123-0600.json');
    const almacen = crearAlmacen();
    await importar(almacen, JSON.stringify(r), { simulado: true });
    const otra = await importar(almacen, JSON.stringify({ ...r, mes_ack: '2027-01-01T00:00:00Z' }), { simulado: true });
    assert.equal(otra.estado, 'repetido');
});

test('el acuse sale solo si quedó guardado; un reenvío también se acusa', async () => {
    const { texto } = carpeta('tres_turnos').find((x) => x.f.startsWith('TURNO'));
    const roto = { ...crearAlmacen(), guardar: async () => { throw new Error('base de datos caída'); } };
    const fallo = await importar(roto, texto, { simulado: true });
    assert.deepEqual([fallo.estado, fallo.acuse], ['error', null]);
    const almacen = crearAlmacen();
    const a = await importar(almacen, texto, { simulado: true });
    const b = await importar(almacen, texto, { simulado: true });
    assert.deepEqual([a.acuse, b.estado, b.acuse], [{ id: a.id }, 'repetido', { id: a.id }]);
});

test('los mensajes malos se rechazan sin guardar y sin acuse', async () => {
    const bueno = registro('tres_turnos', 'TURNO-E16-20261123-0600.json');
    const malos = ['no es json', '[]', '{"tipo":"otra_cosa","id":"x"}',
        JSON.stringify({ ...bueno, id: '../../etc' }),
        JSON.stringify({ ...bueno, produccion: { buenas: -1, fallidas: 0 } }),
        JSON.stringify({ ...bueno, fin: 'ayer' }),
        JSON.stringify({ ...bueno, ordenes_cerradas: [{ id: 'OP-1' }] }),
        'x'.repeat(3 * 1024 * 1024)];
    const almacen = crearAlmacen();
    for (const texto of malos) {
        const r = await importar(almacen, texto, { simulado: true });
        assert.equal(r.estado, 'rechazado', texto.slice(0, 60));
        assert.equal(r.acuse, null);
        assert.ok(r.motivos.length);
    }
    assert.equal((await almacen.vigentes()).length, 0);
});

test('un texto con caracteres dañados o demasiado anidado se rechaza con motivo', async () => {
    const bueno = registro('tres_turnos', 'TURNO-E16-20261123-0600.json');
    const hondo = JSON.stringify(bueno).slice(0, -1) + ',"x":' + '['.repeat(60000) + ']'.repeat(60000) + '}';
    const casos = [[JSON.stringify({ ...bueno, responsable: 'a\u0000b' }), /dañados/],
        [JSON.stringify({ ...bueno, responsable: 'a\ud800b' }), /dañados/], [hondo, /anidados|JSON/]];
    for (const [texto, motivo] of casos) {
        const r = await importar(crearAlmacen(), texto, { simulado: true });
        assert.deepEqual([r.estado, r.acuse], ['rechazado', null]);
        assert.match(r.motivos.join(), motivo);
    }
});

test('si los totales no cuadran, el turno queda marcado (no se corrige solo)', async () => {
    const r = registro('tres_turnos', 'TURNO-E16-20261123-0600.json');
    const mal = { ...r, produccion: { ...r.produccion, buenas: r.produccion.buenas + 1 } };
    const { datos } = await cargar([{ texto: JSON.stringify(mal) }]);
    assert.equal(datos.turnos[0].cuadre, false);
    assert.equal(totales(datos.turnos).descuadrados, 1);
});

test('en un registro antiguo, lo que falta queda como desconocido y no como cero', async () => {
    const r = registro('tres_turnos', 'TURNO-E16-20261123-0600.json');
    const { sin_orden, ...produccion } = r.produccion;
    const { datos_turno_completos, paros_total, ...resto } = r;
    const { datos } = await cargar([{ texto: JSON.stringify({ ...resto, produccion }) }]);
    const t = datos.turnos[0];
    assert.deepEqual([t.cuadre, t.provisional, t.sin_orden, t.paros_total], [null, null, null, null]);
});

test('hay que decir si los datos son simulados', async () => {
    await assert.rejects(() => importar(crearAlmacen(), '{}'), /simulados/);
});
