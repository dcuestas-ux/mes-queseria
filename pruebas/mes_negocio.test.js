// El informe del mes: las sumas (sin promediar porcentajes), la cobertura de turnos, el calendario en hora de planta,
// la plata solo para quien la puede ver, los archivos para el ERP y lo que el ERP tendría que hacer.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const negocio = require('../src/mes_negocio');
const { archivosErp, celda, csv } = require('../src/exportar_erp');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const archivos = ['tres_turnos', 'dia_tipico'].flatMap((d) => fs.readdirSync(path.join(BASE, d)).filter((f) => f.endsWith('.json') && /^(TURNO|ORDEN)-/.test(f)).map((f) => path.join(BASE, d, f)));
const TURNOS = archivos.filter((f) => path.basename(f).startsWith('TURNO-')).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
const AHORA = new Date('2026-11-26T15:00:00Z');
const cerca = (a, b, margen = 0.0005) => assert.ok(Math.abs(a - b) <= margen, `${a} no está cerca de ${b}`);
const turno = (dia, hora, programado_s, buenas, extra = {}) => ({
    dia, aprobado_en: null,
    r: { id: `T-${dia}-${hora}`, inicio: `${dia}T${hora}:00:00-05:00`, fin: new Date(Date.parse(`${dia}T${hora}:00:00-05:00`) + programado_s * 1000).toISOString(),
        tiempos_s: { programado: programado_s, en_marcha: programado_s }, ciclo_ideal_s: 6, produccion: { buenas, fallidas: 0 }, ...extra }
});

test('el mes se suma: un turno corto no pesa como uno largo', () => {
    // el ejemplo acordado: 2 h al 90 % y 10 min al 40 % dan 86 %, no 65 %
    const p = negocio.produccionDe([turno('2026-11-02', '06', 7200, 1080), turno('2026-11-03', '06', 600, 40)], []);
    cerca(p.mes.oee, 0.8615);
    assert.deepEqual(p.dias.map((d) => Math.round(d.oee * 100)), [90, 40]);
    // el día típico es el promedio por día de lo que se CUENTA; el OEE no se promedia
    assert.deepEqual([p.dia_tipico.dias, p.dia_tipico.buenas, 'oee' in p.dia_tipico], [2, 560, false]);
    assert.deepEqual([p.mejor.dia, p.peor.dia], ['2026-11-02', '2026-11-03']);
    const vacio = negocio.produccionDe([], []);
    assert.deepEqual([vacio.mes.oee, vacio.mes.buenas, vacio.dia_tipico, vacio.mejor], [null, null, null, null]);
});

test('el calendario va en hora de planta y cuenta de lunes a sábado', () => {
    assert.deepEqual(Object.values(negocio.limites('2026-11')).map((d) => d.toISOString()), ['2026-11-01T05:00:00.000Z', '2026-12-01T05:00:00.000Z']);
    assert.equal(negocio.limites('2026-12').hasta.toISOString(), '2027-01-01T05:00:00.000Z');
    assert.equal(negocio.diasHabiles('2026-11', '2026-11-26').length, 22);      // 26 días menos 4 domingos
    assert.equal(negocio.diasHabiles('2026-10', '2026-11-26').length, 27);      // mes completo
    assert.equal(negocio.diasHabiles('2026-12', '2026-11-26').length, 0);
    for (const mal of ['2026-13', '2026-1', 'noviembre', null, '2026-11-01']) assert.equal(negocio.mesValido(mal), false, String(mal));
});

test('la cobertura no deja que turnos de más tapen un día vacío, y señala los turnos de más de 7 h', () => {
    const t = [turno('2026-11-02', '06', 3600, 1), turno('2026-11-02', '08', 3600, 1), turno('2026-11-02', '10', 3600, 1),
        turno('2026-11-03', '05', 8 * 3600, 1), turno('2026-11-01', '06', 3600, 1), turno('2026-11-04', '06', 3600, 1, { datos_de_ensayo: true }),
        turno('2026-11-03', '14', 7 * 3600, 1, { datos_turno_completos: false })];
    const c = negocio.coberturaDe('2026-11', '2026-11-04', t, { turnos_por_dia: 2, turno_max_h: 7 });
    assert.deepEqual([c.dias_habiles, c.esperados, c.cubiertos, c.turnos, c.ensayo, c.dias_sin_informe, c.provisionales, c.en_curso], [3, 6, 4, 6, 1, 1, 1, true]);
    assert.deepEqual(c.largos.map((x) => [x.id, x.horas]), [['T-2026-11-03-05', 8]]);
    const sin = negocio.coberturaDe('2026-11', '2026-11-04', t, {});
    assert.deepEqual([sin.esperados, sin.cubiertos, sin.largos], [null, null, []]);
});

test('una orden se compara con las piezas buenas, que son las que le sirven al cliente', () => {
    const p = { turnos: [{ id: 'T1', participacion: [{ orden: 'OP-1' }] }], ordenes: [
        { id: 'OP-1', meta_piezas: 100, buenas: 95, rechazadas: 5, final: true, estado: 'COMPLETADA', cierre: '2026-11-02T12:00:00Z' },
        { id: 'OP-2', meta_piezas: 100, buenas: 100, rechazadas: 0, final: true, estado: 'COMPLETADA', cierre: '2026-11-30T23:00:00Z' },
        { id: 'OP-3', meta_piezas: 100, buenas: 100, rechazadas: 0, final: true, estado: 'COMPLETADA', cierre: '2026-12-01T06:00:00Z' },
        { id: 'OP-4', meta_piezas: 200, buenas: 40, rechazadas: 0, final: true, estado: 'REEMPLAZADA', cierre: '2026-11-03T12:00:00Z' }] };
    const { desde, hasta } = negocio.limites('2026-11');
    const o = negocio.ordenesDe(p, new Set(['T1']), desde, hasta);
    // la reemplazada se muestra, pero no cuenta como incumplida
    assert.deepEqual(o.map((x) => [x.id, x.faltan, x.cumplida]), [['OP-1', 5, false], ['OP-2', 0, true], ['OP-4', null, null]]);
    const tareas = negocio.tareasErp({ producto: { hoy: { disponible: { piezas: 0 }, bloqueado: { piezas: 0, lotes: 0 } }, del_mes: { desviado: { lotes: 0 } }, vence_pronto: [], devoluciones: 0 }, ordenes: o,
        materiales: { insumos: [{ nombre: 'Cuajo 200 IMCU/mL', medida: 'mL', queda: 0, consumido: 900, alcanza_dias: 0 }], leche: { litros: null } }, perdidas: null, equipos: [], cobertura: { largos: [], esperados: null }, decisiones: { espera: { sin_decidir: 0 } } }, 15);
    assert.deepEqual(tareas.map((t) => t.area), ['Ventas', 'Compras', 'Costos']);   // lo urgente primero
    assert.match(tareas[0].datos, /OP-1: faltaron 5/);
    assert.doesNotMatch(tareas[0].datos, /OP-4/);
    assert.equal(tareas[1].tarea, 'Reponer: Cuajo 200 IMCU/mL');
    assert.match(tareas[1].datos, /no queda nada anotado/);
});

test('cada lote queda en un solo grupo de venta', () => {
    const grupo = (x) => negocio.clasificarLote({ piezas: 10, despachadas: 0, impedimento: null, vencido: false, ...x }).grupo;
    assert.equal(grupo({ estado: 'LIBERADO' }), 'disponible');
    assert.equal(grupo({ estado: 'CONCESION', despachadas: 10 }), 'despachado');
    assert.equal(grupo({ estado: 'LIBERADO', vencido: true }), 'retenido');
    assert.equal(grupo({ estado: 'LIBERADO', impedimento: 'viene de algo retenido' }), 'retenido');
    assert.equal(grupo({ estado: null }), 'pendiente');
    assert.equal(grupo({ estado: 'RETENIDO' }), 'retenido');
    assert.equal(grupo({ estado: 'DESTRUIDO' }), 'desviado');
});

test('las celdas abren bien en Excel en español y un texto de fuera no puede ser una fórmula', () => {
    assert.equal(celda(0.861538), '0,8615');
    assert.equal(celda(-12.5), '-12,5');
    assert.deepEqual([celda(null), celda(undefined), celda(true), celda(NaN)], ['', '', 'sí', '']);
    for (const mal of ['=HYPERLINK("http://x")', '+1+1', '-1+1', '@SUM(A1)', '\tx']) assert.ok(celda(mal).replace(/^"/, '').startsWith("'"), mal);
    assert.equal(celda('a;b "c"\nd'), '"a;b ""c""\nd"');
    const t = csv([['uno', (f) => f.a], ['dos', (f) => f.b]], [{ a: 'ñ', b: 1.5 }]);
    assert.equal(t, '﻿uno;dos\r\nñ;1,5\r\n');
});

// ───────── con la base ─────────
let servidor, pool, almacen;
const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id', [usuario + '.prueba']);
    return { persona: r.rows[0].id, roles: r.rows[0].roles };
};
// cuántas columnas tiene una línea de CSV: los separadores que estén fuera de comillas, más una
const columnas = (linea) => {
    let n = 1, dentro = false;
    for (const c of linea) { if (c === '"') dentro = !dentro; else if (c === ';' && !dentro) n++; }
    return n;
};

test.before(async () => {
    if (SALTAR) return;
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    pool = await require('../src/conexion').conectar('pruebas', servidor.config);
    almacen = require('../src/almacen_pg').crearAlmacenPg(pool);
    const { importar } = require('../src/importador');
    for (const f of archivos) await importar(almacen, fs.readFileSync(f, 'utf8'), { simulado: true });
    const calidad = require('../src/calidad');
    await calidad.sincronizarLotes(pool, almacen);
    // una historia de leche y tina, una decisión de Calidad, un turno aprobado y una acción: para que haya qué contar
    const servicio = require('../src/servicio_produccion');
    const panel = await servicio.panelProduccion(pool, almacen);
    const empacado = panel.sin_tina.find((x) => x.origen === 'SIMULADO' && x.inicio && x.producto === 'Q1');
    await servicio.simular(pool, almacen, await sesion('jq'), 'pruebas', empacado.id);
    await calidad.sincronizarLotes(pool, almacen);
    const retenido = (await pool.query(`SELECT unidad::text AS u, (SELECT max(num)::int FROM mes.decision_calidad d WHERE d.unidad = e.unidad) AS visto
        FROM mes.estado_calidad e WHERE estado = 'RETENIDO' ORDER BY unidad LIMIT 1`)).rows[0];
    await calidad.decidir(pool, await sesion('ca'), { unidad: retenido.u, estado: 'RETENIDO', motivo: 'se mantiene retenido para análisis', visto: retenido.visto });
    const aprobacion = require('../src/aprobacion');
    const completo = TURNOS.find((t) => t.datos_turno_completos === true);
    const rev = await aprobacion.revisionTurno(pool, completo.id);
    await aprobacion.aprobarTurno(pool, await sesion('jq'), { turno: completo.id, huella: rev.huella, observacion: 'revisado para la prueba del mes' });
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

const informe = (extra = {}) => negocio.resumenMes(pool, almacen, { mes: '2026-11', vePlata: true, ahora: AHORA, ...extra });

test('el mes junta los turnos en días, cuenta las decisiones y dice qué haría el ERP', { skip: SALTAR }, async () => {
    const r = await informe();
    const buenas = TURNOS.filter((t) => t.datos_de_ensayo !== true).reduce((s, t) => s + t.produccion.buenas, 0);
    assert.deepEqual([r.mes, r.en_curso, r.simulado, r.produccion.mes.buenas], ['2026-11', true, true, buenas]);
    assert.equal(r.produccion.dias.reduce((s, d) => s + d.buenas, 0), buenas);
    assert.equal(r.produccion.dia_tipico.dias, r.produccion.dias.length);
    assert.deepEqual([r.cobertura.turnos_por_dia, r.cobertura.esperados, r.cobertura.turnos], [2, 44, TURNOS.length]);
    assert.ok(r.ordenes.length > 0);
    assert.ok(r.producto.del_mes.total.lotes > 0);
    const g = r.producto.del_mes;
    assert.equal(g.disponible.lotes + g.despachado.lotes + g.pendiente.lotes + g.retenido.lotes + g.desviado.lotes, g.total.lotes, 'cada lote del mes está en un grupo');
    assert.ok(r.materiales.leche.litros > 0 && r.materiales.insumos.length > 0 && r.materiales.rendimiento.length > 0);
    assert.ok(r.materiales.insumos.every((i) => i.alcanza_dias === null || i.alcanza_dias >= 0));
    // el turno aprobado es de un turno de este mes; las demás decisiones quedan con la hora en que se toman (la de ahora),
    // así que se miran en el mes de hoy: la prueba no depende de cuándo se corra
    assert.deepEqual([r.decisiones.turnos.aprobados, r.decisiones.turnos.total], [1, TURNOS.length]);
    const hoy = await informe({ mes: require('../src/comun').diaDePlanta(new Date()).slice(0, 7), ahora: new Date() });
    const d = hoy.decisiones;
    assert.ok(d.retenciones_automaticas.decisiones > 0 && d.retenciones_automaticas.reglas.length > 0);
    assert.ok(d.espera.retenidos >= 1 && d.espera.decididos >= 1 && d.espera.horas_mediana !== null);
    assert.equal(d.espera.retenidos, d.espera.decididos + d.espera.sin_decidir);
    assert.ok(d.calidad.some((x) => x.estado === 'RETENIDO'));
    assert.equal(hoy.tareas.some((t) => t.area === 'Calidad'), d.espera.sin_decidir > 0);
    assert.ok(r.perdidas.total.maximo >= r.perdidas.total.minimo && r.perdidas.total.minimo >= 0);
    assert.ok(r.perdidas.rechazos.piezas > 0 && r.perdidas.rechazos.valor > 0);
    assert.ok(r.perdidas.tarifas.every((t) => t.calidad_dato === 'ESTANDAR' && /Modelo financiero de la quesería/.test(t.fuente)), 'los precios dicen de dónde salen');
    assert.equal(r.perdidas.como_precios, 'con los precios del negocio');
    const areas = new Set(r.tareas.map((t) => t.area));
    for (const a of ['Inventario', 'Costos', 'Datos']) assert.ok(areas.has(a), a);
    assert.ok(r.tareas.every((t) => t.area && t.tarea && t.datos));
    const prioridades = r.tareas.map((t) => t.prioridad);
    assert.deepEqual(prioridades, [...prioridades].sort(), 'lo urgente va primero (alta antes que media)');
});

test('un mes sin datos lo dice, sin ceros que parezcan resultados', { skip: SALTAR }, async () => {
    const r = await informe({ mes: '2026-10' });
    assert.deepEqual([r.mes, r.produccion.mes.oee, r.produccion.mes.buenas, r.produccion.dia_tipico, r.ordenes.length], ['2026-10', null, null, null, 0]);
    assert.deepEqual([r.cobertura.esperados, r.cobertura.cubiertos], [54, 0]);
    assert.equal(r.materiales.leche.litros, null);
    assert.ok(r.tareas.some((t) => t.area === 'Datos'));
    assert.deepEqual((await informe({ mes: 'cualquier cosa' })).mes, '2026-11', 'un mes mal escrito no rompe nada');
});

test('sin permiso para la plata no sale ni una cifra en pesos, tampoco en los archivos', { skip: SALTAR }, async () => {
    const r = await informe({ vePlata: false });
    assert.deepEqual([r.perdidas, r.resumen.perdida, r.ve_plata], [null, null, false]);
    const a = archivosErp(r);
    assert.ok(!a.some((x) => /perdidas\.csv$/.test(x.nombre)));
    const todo = a.map((x) => x.texto).join('\n');
    assert.doesNotMatch(todo, /\$|pesos_|precio_|leche_recibida_valor/);
    assert.ok(!JSON.stringify(r).includes('precio_'));
});

test('los archivos para el ERP salen completos y bien formados', { skip: SALTAR }, async () => {
    const r = await informe();
    const a = archivosErp(r);
    assert.deepEqual(a.map((x) => x.nombre.replace('mes-2026-11', '').replace(/^[-.]/, '')),
        ['tareas-erp.csv', 'produccion-por-dia.csv', 'ordenes.csv', 'lotes.csv', 'despachos.csv', 'materiales.csv', 'decisiones.csv', 'perdidas.csv', 'desempeno.b2mml.xml', 'json']);
    for (const x of a.filter((f) => f.nombre.endsWith('.csv'))) {
        assert.ok(x.texto.startsWith('﻿mes;datos_simulados;'), x.nombre);
        const lineas = x.texto.slice(1).split('\r\n').filter(Boolean);
        const n = columnas(lineas[0]);
        for (const l of lineas) assert.equal(columnas(l), n, `${x.nombre}: ${l}`);
        for (const l of lineas.slice(1)) assert.ok(l.startsWith('2026-11;sí;'), x.nombre);
    }
    const j = JSON.parse(a.at(-1).texto);
    assert.deepEqual([j.formato, j.version, j.mes, j.datos_simulados], ['mes-queseria/informe-mensual', 1, '2026-11', true]);
    assert.match(j.nota, /no se ha leído el texto de la norma/);
    assert.equal(j.inventario_y_calidad.lotes_del_mes.length, r.producto.del_mes.total.lotes);
});

test('desde la pantalla: cada cargo ve lo suyo y la plata no se puede pedir desde el navegador', { skip: SALTAR }, async () => {
    const { guardar } = require('../scripts/usuarios');
    const { crearPantalla } = require('../src/pantalla');
    const usuarios = path.join(servidor.tmp, 'usuarios-mes.local.json');
    const clave = 'prueba-' + require('crypto').randomBytes(6).toString('hex');
    guardar(['jq.prueba', 'op.prueba'], clave, usuarios);
    const pantalla = crearPantalla({ entorno: 'pruebas', config: servidor.config, usuarios });
    const sin = await pantalla.atender('z', { accion: 'mensual', mes: '2026-11' });
    assert.deepEqual([sin.sesion, sin.mensual, sin.archivo], [null, null, null]);
    await pantalla.atender('j', { accion: 'entrar', usuario: 'jq.prueba', clave });
    await pantalla.atender('o', { accion: 'entrar', usuario: 'op.prueba', clave });
    const jq = await pantalla.atender('j', { accion: 'mensual', mes: '2026-11' });
    assert.ok(jq.mensual.perdidas && jq.mensual.archivos.length === 10);
    assert.ok(!('lotes' in jq.mensual.producto) && !('lista' in jq.mensual.producto.despachos), 'las listas largas solo van en los archivos');
    assert.equal((await pantalla.atender('j', { accion: 'refrescar', vista: 'mensual', mes: '2026-11' })).mensual, null, 'no se recalcula en cada refresco');
    const op = await pantalla.atender('o', { accion: 'mensual', mes: '2026-11', vePlata: true, ve_plata: true, roles: ['GE'] });
    assert.deepEqual([op.mensual.perdidas, op.mensual.archivos.length], [null, 9]);
    const no = await pantalla.atender('o', { accion: 'exportar_mes', mes: '2026-11', archivo: 'mes-2026-11-perdidas.csv' });
    assert.deepEqual([no.archivo, no.aviso.bien], [null, false]);
    const si = await pantalla.atender('j', { accion: 'exportar_mes', mes: '2026-11', archivo: 'mes-2026-11-perdidas.csv' });
    assert.match(Buffer.from(si.archivo.base64, 'base64').toString('utf8'), /Queso regalado por sobrepeso/);
    await pantalla.cerrar();
});
