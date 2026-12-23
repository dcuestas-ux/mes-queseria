// B2MML: lo que sale cumple el esquema OFICIAL de MESA y dice lo mismo que el informe; lo que entra se revisa contra ese
// esquema y solo queda como propuesta; y el validador de verdad detecta los errores (si no, un «válido» no diría nada).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawnSync } = require('child_process');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { desempenoDelMes, leerPrograma, proponer } = require('../src/b2mml');
const { armarOrden } = require('../src/pedidos');
const { SCADA, SIN_SCADA } = require('./scada_de_mentira');

const SIN_PS = process.platform === 'win32' ? false : 'el validador necesita Windows (.NET)';
const EJEMPLO = fs.readFileSync(path.join(RAIZ, 'datos_prueba', 'b2mml', 'programa_erp_ejemplo.xml'), 'utf8');
const tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'mes-b2mml-prueba-'));
let cuenta = 0;
// valida varios documentos a la vez (preparar el esquema tarda unos segundos)
function validar(tipo, documentos) {
    const archivos = documentos.map((x) => { const f = path.join(tmp, `doc-${++cuenta}.xml`); fs.writeFileSync(f, x, 'utf8'); return f; });
    const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', path.join(RAIZ, 'scripts', 'validar_b2mml.ps1'), '-Tipo', tipo, ...archivos],
        { encoding: 'utf8', timeout: 120000 });
    const lineas = r.stdout.split(/\r?\n/);
    return { codigo: r.status, salida: r.stdout, validos: archivos.map((f) => lineas.some((l) => l === 'VALIDO: ' + path.basename(f))) };
}

test('los esquemas oficiales están completos y no apuntan a internet', () => {
    const carpeta = path.join(RAIZ, 'esquemas', 'b2mml', 'xsd');
    const lista = JSON.parse(fs.readFileSync(path.join(RAIZ, 'esquemas', 'b2mml', 'manifiesto.json'), 'utf8'));
    const { createHash } = require('crypto');
    assert.deepEqual(fs.readdirSync(carpeta).sort(), Object.keys(lista.archivos).sort());
    for (const [nombre, huella] of Object.entries(lista.archivos)) {
        const bytes = fs.readFileSync(path.join(carpeta, nombre));
        assert.equal(createHash('sha256').update(bytes).digest('hex'), huella, nombre + ' cambió: son los de MESA y no se editan');
        assert.doesNotMatch(bytes.toString('utf8'), /schemaLocation="(https?|ftp):/i, nombre);
    }
    assert.match(fs.readFileSync(path.join(RAIZ, 'esquemas', 'b2mml', 'LEEME.md'), 'utf8'), /used courtesy of MESA International/);
});

test('el validador acepta el programa de ejemplo y rechaza los errores puestos a propósito', { skip: SIN_PS }, () => {
    const malos = [
        EJEMPLO.replace('<Priority>1</Priority>', '<Priority>1</Priority><Invento>x</Invento>'),
        EJEMPLO.replace('<ID>ERP-PROG-EJEMPLO</ID>', ''),
        EJEMPLO.replace('<ProcessSegmentID>EMPAQUE-E16</ProcessSegmentID>', ''),
        EJEMPLO.replace(' xmlns="http://www.mesa.org/xml/B2MML"', ''),
        EJEMPLO.replace(/OperationsSchedule/g, 'CualquierCosa')
    ];
    for (const x of malos) assert.notEqual(x, EJEMPLO);
    const r = validar('OperationsSchedule', [EJEMPLO, ...malos]);
    assert.deepEqual(r.validos, [true, false, false, false, false, false], r.salida);
    assert.equal(r.codigo, 1);
});

test('los ejemplos de B2MML del SCADA cumplen el mismo esquema (solo se leen)', { skip: SIN_PS || SIN_SCADA }, () => {
    const scada = path.join(SCADA, 'docs', 'ejemplos_b2mml');
    const leer = (f) => fs.readFileSync(path.join(scada, f), 'utf8');
    assert.equal(validar('OperationsSchedule', [leer('programa_ejemplo.xml')]).codigo, 0);
    assert.equal(validar('OperationsPerformance', [leer('desempeno_ejemplo.xml')]).codigo, 0);
});

test('lo que entra se lee solo si cumple el esquema; lo peligroso ni se intenta', { skip: SIN_PS }, async () => {
    const nunca = { ejecutar: async () => { throw new Error('no debía llegar al validador'); } };
    await assert.rejects(leerPrograma('', nunca), /Escoge el archivo/);
    await assert.rejects(leerPrograma('hola', nunca), /no es un XML/);
    await assert.rejects(leerPrograma('<a>' + 'x'.repeat(200001) + '</a>', nunca), /200 kB/);
    await assert.rejects(leerPrograma('<?xml version="1.0"?><!DOCTYPE a [<!ENTITY b SYSTEM "file:///c:/windows/win.ini">]><a>&b;</a>', nunca), /DOCTYPE/);
    await assert.rejects(leerPrograma('<a/>', { ejecutar: async () => { throw new Error('C:\\ruta\\interna'); } }),
        (e) => /No se pudo revisar/.test(e.message) && !e.message.includes('interna') && /interna/.test(e.causa));
    await assert.rejects(leerPrograma(EJEMPLO.replace('<ID>ERP-PROG-EJEMPLO</ID>', '')), /no es un programa B2MML válido: linea/);
    const bien = await leerPrograma(EJEMPLO);
    assert.equal(bien.id, 'ERP-PROG-EJEMPLO');
    assert.deepEqual(bien.peticiones.map((p) => [p.id, p.prioridad, p.equipos, p.materiales.map((m) => [m.definicion, m.cantidad, m.unidad])]),
        [['ERP-PED-0001', '1', ['E16'], [['Q1', '2196', 'pieza']]], ['ERP-PED-0002', '2', ['E16'], [['Q2', '500', 'kg']]]]);
});

const AHORA = new Date('2026-11-26T15:00:00Z');                       // 10:00 en la planta
const PRODUCTOS = [{ id: 'Q1', nombre: 'Queso campesino 500 g', receta: 'RM-Q1 v3', piezas: 1098 }, { id: 'Q2', nombre: 'Queso doble crema 500 g', receta: null, piezas: null }];
const pide = (extra = {}, materiales = [{ definicion: 'Q1', cantidad: '1098', unidad: 'pieza', uso: 'Produced', lote: 'B-1' }]) =>
    ({ id: 'ERP-1', inicio: null, fin: null, prioridad: '5', equipos: ['E16'], materiales, ...extra });
const problema = (x, patron) => { assert.equal(x.formulario, null); assert.ok(x.problemas.some((p) => patron.test(p)), x.problemas.join(' | ')); };

test('de un pedido del ERP sale un formulario solo si de verdad se puede enviar así', () => {
    const x = proponer(pide({ prioridad: '1', inicio: '2026-11-26T16:30:00Z', fin: '2026-11-26T14:00:00-05:00' }), PRODUCTOS, AHORA);
    assert.deepEqual(x.problemas, []);
    assert.deepEqual(x.formulario, { producto: 'Q1', lotes: 1, prueba: false, piezas: 20, inicio: '2026-11-26T11:30', fin: '2026-11-26T14:00', urgente: true, nota: 'Pedido del ERP ERP-1' });
    assert.ok(x.avisos.some((a) => /números de lote; los del ERP son B-1/.test(a)));
    // sin número de lote: la meta debe ser de lotes enteros
    assert.equal(proponer(pide({}, [{ definicion: 'Q1', cantidad: '3294' }]), PRODUCTOS, AHORA).formulario.lotes, 3);
    problema(proponer(pide({}, [{ definicion: 'Q1', cantidad: '1000' }]), PRODUCTOS, AHORA), /no son lotes enteros de 1\.098/);
    problema(proponer(pide({}, [{ definicion: 'Q1', cantidad: '900', lote: 'B-1' }]), PRODUCTOS, AHORA), /900 piezas y la receta aprobada hace 1\.098/);
    problema(proponer(pide({}, [{ definicion: 'Q1', cantidad: String(11 * 1098) }]), PRODUCTOS, AHORA), /hasta 10/);
    problema(proponer(pide({}, [{ definicion: 'Q1', cantidad: '500', unidad: 'kg' }]), PRODUCTOS, AHORA), /«kg»/);
    problema(proponer(pide({}, [{ definicion: 'Q1', cantidad: 'muchas' }]), PRODUCTOS, AHORA), /cantidad entera/);
    problema(proponer(pide({}, [{ definicion: 'Q3', cantidad: '60' }]), PRODUCTOS, AHORA), /no es un queso de la E16/);
    problema(proponer(pide({}, [{ definicion: 'Q2', cantidad: '819' }]), PRODUCTOS, AHORA), /no ha aprobado la receta de Queso doble crema/);
    problema(proponer(pide({}, [{ definicion: 'Q1', cantidad: '1098' }, { definicion: 'Q2', cantidad: '819' }]), PRODUCTOS, AHORA), /varios quesos/);
    problema(proponer(pide({}, [{ definicion: 'Q1', cantidad: '1098', uso: 'Consumed' }]), PRODUCTOS, AHORA), /No dice qué producir/);
    problema(proponer(pide({ equipos: ['E17'] }), PRODUCTOS, AHORA), /E17/);
    problema(proponer(pide({ id: null }), PRODUCTOS, AHORA), /No trae número/);
    problema(proponer(pide({ fin: '2026-11-26T08:00:00-05:00' }), PRODUCTOS, AHORA), /ya pasó/);
    problema(proponer(pide({ inicio: '2026-12-20T08:00:00-05:00' }), PRODUCTOS, AHORA), /más de una semana/);
    problema(proponer(pide({ inicio: 'mañana' }), PRODUCTOS, AHORA), /fechas no se entiende/);
    // un inicio que ya pasó no se cambia a escondidas: la hora queda vacía y se dice
    const tarde = proponer(pide({ inicios_de_tramo: ['2026-11-26T07:00:00-05:00'] }), PRODUCTOS, AHORA);
    assert.equal(tarde.formulario.inicio, '');
    assert.ok(tarde.avisos.some((a) => /ya pasó: al usarla, la hora queda vacía/.test(a)));
    // un texto raro no llega a la pantalla ni a la nota como marca
    assert.ok(!/[<>]/.test(JSON.stringify(proponer(pide({ id: '<script>x</script>' }), PRODUCTOS, AHORA))));
});

test('el formulario que sale lo acepta la misma revisión que las órdenes escritas a mano', () => {
    const x = proponer(pide({ inicio: '2026-11-26T11:00:00-05:00', fin: '2026-11-26T15:00:00-05:00' }), PRODUCTOS, AHORA);
    const a = armarOrden(x.formulario, { ahora: AHORA, producto: { id: 'Q1', nombre: 'Queso campesino 500 g' }, receta: { id: 'RM-Q1', version: 3, piezas_esperadas: 1098 }, pesoMinimo: 495 });
    assert.deepEqual([a.cuerpo.producto_id, a.meta, a.cuerpo.nota, a.cuerpo.inicio, a.cuerpo.cola], ['Q1', 1098, 'Pedido del ERP ERP-1', '2026-11-26T16:00:00.000Z', true]);
});

// ───────── con la base ─────────
const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const registros = ['tres_turnos', 'dia_tipico'].flatMap((d) => fs.readdirSync(path.join(BASE, d)).filter((f) => f.endsWith('.json') && /^(TURNO|ORDEN)-/.test(f)).map((f) => path.join(BASE, d, f)));
let servidor, pool, almacen, informe, vacio;
const valorDe = (xml, id) => { const m = new RegExp(`<SegmentData>\\s*<ID>${id}</ID>\\s*<Value>\\s*<ValueString>([^<]*)</ValueString>`).exec(xml); return m ? m[1] : null; };

test.before(async () => {
    if (SALTAR) return;
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    pool = await require('../src/conexion').conectar('pruebas', servidor.config);
    almacen = require('../src/almacen_pg').crearAlmacenPg(pool);
    const { importar } = require('../src/importador');
    for (const f of registros) await importar(almacen, fs.readFileSync(f, 'utf8'), { simulado: true });
    const calidad = require('../src/calidad');
    await calidad.sincronizarLotes(pool, almacen);
    const { resumenMes } = require('../src/mes_negocio');
    informe = await resumenMes(pool, almacen, { mes: '2026-11', vePlata: true });
    vacio = await resumenMes(pool, almacen, { mes: '2020-01', vePlata: true });
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); fs.rmSync(tmp, { recursive: true, force: true }); });

test('el desempeño del mes cumple el esquema oficial, también sin datos y con textos raros', { skip: SALTAR || SIN_PS }, () => {
    const raro = structuredClone(informe);
    raro.ordenes[0].id = 'OP "<&>\' \u0001 ñ';
    raro.ordenes[0].producto = '</ID><Invento/>';
    const xmlRaro = desempenoDelMes(raro);
    assert.ok(!xmlRaro.includes('<Invento/>') && xmlRaro.includes('&lt;/ID&gt;') === false, 'el producto raro no entra como marca');
    const r = validar('OperationsPerformance', [desempenoDelMes(informe), desempenoDelMes(vacio), xmlRaro]);
    assert.deepEqual(r.validos, [true, true, true], r.salida);
    // y el validador sí se queja si el mismo documento se daña
    assert.equal(validar('OperationsPerformance', [desempenoDelMes(informe).replace('<Endtime>', '<EndTime>').replace('</Endtime>', '</EndTime>')]).codigo, 1);
});

test('el desempeño dice lo mismo que el informe del mes y no lleva plata', { skip: SALTAR }, () => {
    const xml = desempenoDelMes(informe);
    assert.equal(Number(valorDe(xml, 'OEE')), Math.round(informe.produccion.mes.oee * 1e6) / 1e6);
    assert.deepEqual([valorDe(xml, 'TurnosRecibidos'), valorDe(xml, 'DatosSimulados'), valorDe(xml, 'DatosCompletos')], [String(informe.cobertura.turnos), 'true', 'false']);
    const totales = xml.slice(0, xml.indexOf('</OperationsResponse>'));
    assert.deepEqual([...totales.matchAll(/<QuantityString>(\d+)</g)].map((m) => Number(m[1])), [informe.produccion.mes.buenas, informe.produccion.mes.rechazadas]);
    assert.equal((xml.match(/<OperationsRequestID>/g) || []).length, informe.ordenes.length);
    for (const l of informe.producto.lotes) assert.ok(xml.includes(`<MaterialLotID>${l.id}</MaterialLotID>`), l.id);
    assert.doesNotMatch(xml, /\$|pesos|precio|costo|perdida|pérdida/i);
    assert.match(xml, /DATOS SIMULADOS/);
    assert.match(xml, /used courtesy of MESA International/);
    // lo que no se sabe no va en cero
    assert.equal(valorDe(desempenoDelMes(vacio), 'OEE'), null);
    assert.doesNotMatch(desempenoDelMes(vacio), /<QuantityString>0</);
});

test('desde la pantalla: el jefe carga el programa y solo ve propuestas; no se envía ni se guarda nada', { skip: SALTAR || SIN_PS }, async () => {
    const { guardar } = require('../scripts/usuarios');
    const { crearPantalla } = require('../src/pantalla');
    const usuarios = path.join(servidor.tmp, 'usuarios-b2mml.local.json');
    const clave = 'prueba-' + require('crypto').randomBytes(6).toString('hex');
    guardar(['jq.prueba', 'ca.prueba'], clave, usuarios);
    const quejas = [];
    const pantalla = crearPantalla({ entorno: 'pruebas', config: servidor.config, usuarios, registrar: (x) => quejas.push(x) });
    const pedido = { accion: 'programa_b2mml', vista: 'pedidos', xml: EJEMPLO, archivo: 'programa_erp_ejemplo.xml' };
    const contar = async () => (await pool.query('SELECT (SELECT count(*) FROM mes.envio)::int AS envios, (SELECT count(*) FROM mes.orden)::int AS ordenes')).rows[0];
    try {
        const antes = await contar();
        assert.equal((await pantalla.atender('z', pedido)).programa, null, 'sin entrar no se lee nada');
        await pantalla.atender('j', { accion: 'entrar', usuario: 'jq.prueba', clave });
        await pantalla.atender('c', { accion: 'entrar', usuario: 'ca.prueba', clave });
        const no = await pantalla.atender('c', pedido);
        assert.deepEqual([no.programa, no.aviso.bien], [null, false]);
        const si = await pantalla.atender('j', pedido);
        assert.equal(si.aviso.bien, true, si.aviso.texto + ' ' + quejas.join(' '));
        assert.match(si.aviso.texto, /2 pedidos\. Nada se ha enviado/);
        assert.deepEqual(si.programa.propuestas.map((x) => x.erp), ['ERP-PED-0001', 'ERP-PED-0002']);
        // sin receta aprobada todavía, ninguno se puede pasar al formulario; y el de kilos nunca
        assert.ok(si.programa.propuestas.every((x) => x.formulario === null && x.problemas.length));
        assert.ok(si.programa.propuestas[1].problemas.some((p) => /«kg»/.test(p)));
        assert.ok(si.pedidos, 'la página de órdenes vuelve con el programa');
        const malo = await pantalla.atender('j', { ...pedido, xml: EJEMPLO.replace('<ID>ERP-PROG-EJEMPLO</ID>', '') });
        assert.deepEqual([malo.programa, malo.aviso.bien], [null, false]);
        assert.deepEqual(await contar(), antes);
    } finally {
        await pantalla.cerrar();
    }
});
