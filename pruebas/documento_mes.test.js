// El informe del mes como documento en PDF: lo que escribe una persona no puede volverse código, la plata solo va a quien
// la ve, no lleva scripts ni pide nada de fuera, y las cifras y los plurales se leen bien.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { documentoMes, codigoDe } = require('../src/documento_mes');
const { htmlAPdf, navegador } = require('../src/pdf');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const archivos = ['tres_turnos', 'dia_tipico'].flatMap((d) => fs.readdirSync(path.join(BASE, d)).filter((f) => f.endsWith('.json') && /^(TURNO|ORDEN)-/.test(f)).map((f) => path.join(BASE, d, f)));
const QUIEN = { nombre: 'Persona de prueba', cargo: 'Jefe de quesería' };
const EMITIDO = new Date('2026-11-26T15:00:00Z');

let servidor, pool, almacen, conPlata, sinPlata;
const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, x.nombre, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id, x.nombre', [usuario + '.prueba']);
    return { persona: r.rows[0].id, nombre: r.rows[0].nombre, roles: r.rows[0].roles };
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
    const servicio = require('../src/servicio_produccion');
    const panel = await servicio.panelProduccion(pool, almacen);
    const empacado = panel.sin_tina.find((x) => x.origen === 'SIMULADO' && x.inicio && x.producto === 'Q1');
    await servicio.simular(pool, almacen, await sesion('jq'), 'pruebas', empacado.id);
    await calidad.sincronizarLotes(pool, almacen);
    const { resumenMes } = require('../src/mes_negocio');
    conPlata = await resumenMes(pool, almacen, { mes: '2026-11', vePlata: true, ahora: EMITIDO });
    sinPlata = await resumenMes(pool, almacen, { mes: '2026-11', vePlata: false, ahora: EMITIDO });
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

const copia = () => structuredClone(conPlata);
// el texto que se lee, sin etiquetas ni estilos
const leible = (html) => html.replace(/<style>[\s\S]*?<\/style>/g, ' ').replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ');

test('lleva código, las diez secciones, las firmas y el aviso de que las cifras son simuladas', { skip: SALTAR }, () => {
    const h = documentoMes(conPlata, QUIEN, EMITIDO), t = leible(h);
    assert.equal(codigoDe('2026-11'), 'LF-MES-IM-202611');
    assert.ok(h.includes('LF-MES-IM-202611') && /counter\(pages\)/.test(h), 'código y «Página X de Y»');
    const titulos = [...h.matchAll(/<h2>(\d+) · /g)].map((m) => Number(m[1]));
    assert.deepEqual(titulos, [1, 2, 3, 4, 5, 6, 7, 8, 9, 10]);
    assert.match(t, /CIFRAS SIMULADAS · no son datos de planta/);
    assert.match(t, /MES EN CURSO/);
    for (const firma of ['Jefe de quesería (nombre y firma)', 'Calidad (nombre y firma)', 'Gerencia (nombre y firma)']) assert.ok(t.includes(firma), firma);
    assert.ok(t.includes('Persona de prueba · Jefe de quesería'), 'dice quién lo emitió');
    assert.match(t, /con los precios del negocio/);
    assert.doesNotMatch(t, /precios supuestos|undefined|NaN|\[object/);
});

test('no lleva scripts ni pide nada de fuera', { skip: SALTAR }, () => {
    const h = documentoMes(conPlata, QUIEN, EMITIDO);
    assert.match(h, /Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:"/);
    assert.doesNotMatch(h, /<script|<link|<iframe|<img| src=| href=|url\(|@import/i);
});

test('lo que escribe una persona sale como texto, nunca como código', { skip: SALTAR }, () => {
    const r = copia(), malo = '<img src=x onerror="alert(1)">';
    r.tareas = [{ area: malo, tarea: 'Reponer: ' + malo, datos: malo, prioridad: 'alta' }];
    r.ordenes = [{ id: malo, producto: malo, meta: 1, buenas: 0, faltan: 1, cerrada: true, anulada: false, a_tiempo: null, estado: malo }];
    r.producto.vence_pronto = [{ id: malo, producto: malo, vence: '2026-12-01', quedan: 1, camara: malo }];
    r.causas = { primeras: [{ causa: malo, segundos: 60 }], sin_anotar_s: 0 };
    r.equipos = [{ equipo: malo, paros: 1, segundos: 60 }];
    r.materiales.insumos = [{ nombre: malo, medida: malo, consumido: 1, queda: 1, alcanza_dias: 1 }];
    r.materiales.rendimiento = [{ nombre: malo, tinas: 1, litros: 1, kg: 1, por_100_l: 1, sin_dato: 0 }];
    r.perdidas.rechazos.causas = [{ causa: malo, piezas: 1 }];
    r.decisiones.retenciones_automaticas.reglas = [{ nombre: malo, lotes: 1 }];
    r.decisiones.calidad = [{ nombre: malo, n: 1, estado: 'RETENIDO' }];
    const h = documentoMes(r, { nombre: malo, cargo: malo }, EMITIDO);
    assert.doesNotMatch(h, /<img/i);
    assert.ok(h.includes('&lt;img src=x onerror=&quot;alert(1)&quot;&gt;'));
});

test('sin permiso para la plata no sale ni una cifra en pesos', { skip: SALTAR }, () => {
    const h = documentoMes(sinPlata, QUIEN, EMITIDO), t = leible(h);
    assert.ok(!t.includes('$'));
    assert.doesNotMatch(t, /Pérdida estimada/);
    assert.match(t, /Las cifras en pesos no se incluyen/);
    assert.ok(leible(documentoMes(conPlata, QUIEN, EMITIDO)).includes('$'), 'quien la ve sí la recibe');
});

test('las duraciones y los plurales se leen bien', { skip: SALTAR }, () => {
    const r = copia();
    r.produccion.dia_tipico = { dias: 4, buenas: 1840, rechazadas: 118, paro_s: 2039.8 };
    r.ordenes = [{ id: 'OP-1', producto: 'Q1', meta: 24, buenas: 24, faltan: 0, cerrada: true, anulada: true, a_tiempo: null, estado: 'RETIRADA' }];
    r.resumen.ordenes_cerradas = 1;
    r.resumen.ordenes_cumplidas = 1;
    const t = leible(documentoMes(r, QUIEN, EMITIDO));
    assert.match(t, /34 min 0 s de paro/);
    assert.doesNotMatch(t, /\b60 s\b|\b60 min\b/);
    assert.match(t, /1 orden en el mes: 1 completa de 1 cerrada, 0 con faltantes, 0 abiertas y 1 retirada o reemplazada\./);
});

test('la sección 1 es como la del reporte de turno: tabla de indicadores con su referencia y observaciones con cifras', { skip: SALTAR }, () => {
    const r = copia();
    r.tareas = [{ area: 'Compras', tarea: 'Reponer: Sal', datos: 'dato de la sal', prioridad: 'alta' },
        { area: 'Compras', tarea: 'Reponer: Cuajo', datos: 'dato del cuajo', prioridad: 'alta' },
        { area: 'Compras', tarea: 'Reponer: Cloruro', datos: 'no urge', prioridad: 'media' }];
    r.producto.hoy.bloqueado = { lotes: 1, piezas: 30, kg: 15 };
    r.producto.devoluciones = 1;
    r.producto.vence_pronto = [{ id: 'B-1', producto: 'Q1', vence: '2026-11-30', quedan: 10, camara: null }];
    r.ordenes = [{ id: 'OP-A', producto: 'Q1', meta: 24, buenas: 22, faltan: 2, cerrada: true, anulada: false, a_tiempo: true, estado: 'COMPLETADA' },
        { id: 'OP-B', producto: 'Q1', meta: 40, buenas: 31, faltan: 9, cerrada: true, anulada: false, a_tiempo: true, estado: 'COMPLETADA' }];
    r.resumen.ordenes_cerradas = 2;
    r.cobertura.largos = ['T-1'];
    const h = documentoMes(r, QUIEN, EMITIDO);
    const uno = h.slice(h.indexOf('<h2>1 ·'), h.indexOf('<h2>2 ·')), t = leible(uno);
    for (const columna of ['Indicador', 'Resultado', 'Referencia', 'Producto y negocio']) assert.ok(uno.includes(`>${columna}</th>`), columna);
    for (const indicador of ['OEE', 'Disponibilidad', 'Rendimiento', 'Calidad']) assert.ok(t.includes(indicador), indicador);
    for (const frase of [/1 lote \(30 piezas\) no tiene visto bueno de Calidad y no se puede vender\./, /1 lote disponible vence en \d+ días o menos: conviene despacharlo primero\./,
        /2 de 2 órdenes cerradas no completaron su meta en piezas buenas; la mayor diferencia fue la de OP-B: faltaron 9 de 40 piezas\./,
        /En el mes hubo 1 devolución\./, /2 insumos están por reponer: Sal, Cuajo\./, /1 turno pasó de las/, /todavía no se debe cerrar el mes/]) assert.match(t, frase);
    assert.doesNotMatch(t, /dato de la sal|Cloruro/, 'el detalle y lo que no urge quedan en la sección 2');
    assert.doesNotMatch(h, /class="cifras"/);
    assert.equal((h.match(/class="aviso"/g) || []).length, 1, 'los avisos van en un solo renglón');
    const dos = leible(h.slice(h.indexOf('<h2>2 ·'), h.indexOf('<h2>3 ·')));
    for (const x of ['dato de la sal', 'dato del cuajo', 'no urge']) assert.ok(dos.includes(x), x);
});

test('desde la pantalla: el PDF respeta lo que ve cada cargo y, si no se puede armar, lo dice', { skip: SALTAR }, async () => {
    const { crearPantalla } = require('../src/pantalla');
    const { guardar } = require('../scripts/usuarios');
    const usuarios = path.join(servidor.tmp, 'usuarios-pdf.local.json');
    const clave = 'prueba-' + require('crypto').randomBytes(6).toString('hex');
    guardar(['jq.prueba', 'op.prueba'], clave, usuarios);
    const documentos = [], quejas = [];
    let falla = false;
    const aPdf = async (html) => {
        if (falla) throw new Error('en este computador no hay Edge ni Chrome para armar el PDF');
        documentos.push(html);
        return Buffer.from('%PDF-de mentira');
    };
    const pantalla = crearPantalla({ entorno: 'pruebas', config: servidor.config, usuarios, aPdf, registrar: (x) => quejas.push(x) });
    try {
        assert.equal((await pantalla.atender('z', { accion: 'pdf_mes', mes: '2026-11' })).pdf_mes, null, 'sin entrar no se entrega nada');
        assert.equal(documentos.length, 0);
        await pantalla.atender('j', { accion: 'entrar', usuario: 'jq.prueba', clave });
        await pantalla.atender('o', { accion: 'entrar', usuario: 'op.prueba', clave });
        const jq = await pantalla.atender('j', { accion: 'pdf_mes', mes: '2026-11' });
        assert.deepEqual([jq.pdf_mes.mes, jq.pdf_mes.nombre, jq.accion], ['2026-11', 'LF-MES-IM-202611-borrador.pdf', 'pdf_mes']);
        assert.equal(Buffer.from(jq.pdf_mes.base64, 'base64').toString(), '%PDF-de mentira');
        assert.equal(jq.mensual, null, 'la página no se vuelve a calcular');
        assert.ok(leible(documentos[0]).includes('$') && leible(documentos[0]).includes('Jefe de quesería'));
        await pantalla.atender('o', { accion: 'pdf_mes', mes: '2026-11', vePlata: true, ve_plata: true, roles: ['GE'] });
        assert.ok(!leible(documentos[1]).includes('$'), 'la plata no se puede pedir desde el navegador');
        falla = true;
        const no = await pantalla.atender('j', { accion: 'pdf_mes', mes: '2026-11' });
        assert.deepEqual([no.pdf_mes, no.aviso.bien], [null, false]);
        assert.match(no.aviso.texto, /No se pudo armar el PDF: en este computador no hay Edge ni Chrome/);
        assert.equal(quejas.filter((x) => /PDF del mes/.test(x)).length, 1);
    } finally {
        await pantalla.cerrar();
    }
});

test('sin navegador en el equipo el error se entiende', async () => {
    await assert.rejects(htmlAPdf('<p>x</p>', { programa: null }), /no hay Edge ni Chrome/);
    assert.equal(navegador({}), null);
});

test('con Edge o Chrome sale un PDF de verdad, con sus páginas', { skip: SALTAR || (!navegador() && 'no hay Edge ni Chrome') }, async () => {
    const pdf = await htmlAPdf(documentoMes(conPlata, QUIEN, EMITIDO));
    assert.equal(pdf.subarray(0, 5).toString(), '%PDF-');
    const paginas = (pdf.toString('latin1').match(/\/Type\s*\/Page(?![s])/g) || []).length;
    assert.ok(paginas >= 3 && paginas <= 12, `salieron ${paginas} páginas`);
});
