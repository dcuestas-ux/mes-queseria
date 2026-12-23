// Los archivos de los tableros: que sumados como los sumará Power BI den lo mismo que las pantallas del MES, que se lean
// bien, que un texto de fuera no pueda ser una fórmula y que cada indicador tenga su ficha (F-28).
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { ESQUEMA, SIN_CAUSA, celda, aCsv, calendarioDe, datosDeTableros, escribirTableros } = require('../src/tableros');
const { fichas, SIN_REFERENCIA } = require('../src/fichas');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const archivos = ['tres_turnos', 'dia_tipico'].flatMap((d) => fs.readdirSync(path.join(BASE, d)).filter((f) => f.endsWith('.json') && /^(TURNO|ORDEN)-/.test(f)).map((f) => path.join(BASE, d, f)));
const AHORA = new Date('2026-11-26T15:00:00Z');
const cerca = (a, b, que, margen = 1e-4) => assert.ok(Math.abs(a - b) <= margen, `${que}: ${a} no está cerca de ${b}`);

// un lector de CSV mínimo, con comillas
function leerCsv(texto) {
    const filas = [];
    let fila = [], celdaActual = '', comillas = false;
    for (let i = 0; i < texto.length; i++) {
        const ch = texto[i];
        if (comillas) {
            if (ch === '"' && texto[i + 1] === '"') { celdaActual += '"'; i++; } else if (ch === '"') comillas = false; else celdaActual += ch;
        } else if (ch === '"') comillas = true;
        else if (ch === ',') { fila.push(celdaActual); celdaActual = ''; }
        else if (ch === '\n') { fila.push(celdaActual); filas.push(fila); fila = []; celdaActual = ''; }
        else if (ch !== '\r') celdaActual += ch;
    }
    const [cabeza, ...resto] = filas;
    return resto.map((f) => { assert.equal(f.length, cabeza.length, f.join(' | ')); return Object.fromEntries(cabeza.map((k, i) => [k, f[i]])); });
}

test('las celdas van en formato internacional y un texto de fuera no puede ser una fórmula', () => {
    assert.deepEqual([celda(null, 'decimal'), celda(undefined, 'texto'), celda(NaN, 'decimal'), celda(0, 'entero')], ['', '', '', '0']);
    assert.deepEqual([celda(1234.5, 'decimal'), celda(0.1 + 0.2, 'decimal'), celda(true, 'logico'), celda(false, 'logico')], ['1234.5', '0.3', 'true', 'false']);
    assert.equal(celda('=HYPERLINK("http://x","y")', 'texto'), '"\'=HYPERLINK(""http://x"",""y"")"');
    assert.equal(celda('uno,\r\ndos', 'texto'), '"uno, dos"');
    assert.equal(celda(new Date('2026-11-01T03:00:00Z'), 'fecha'), '2026-10-31', 'la fecha es la de planta');
    assert.equal(celda('2026-11-30', 'fecha'), '2026-11-30');
    assert.equal(celda('mañana', 'fecha'), '');
    assert.equal(celda(new Date('2026-11-26T15:00:00Z'), 'fechahora'), '2026-11-26T10:00:00');
    assert.throws(() => aCsv('insumos', [{ mes: '2026-11', sorpresa: 1 }]), /no tiene la columna sorpresa/);
});

test('el calendario cubre los meses completos, sin saltos', () => {
    const c = calendarioDe(['2026-11-23', null, '2027-01-02', '2026-11-25']);
    assert.deepEqual([c[0].dia, c[c.length - 1].dia, c.length], ['2026-11-01', '2027-01-31', 30 + 31 + 31]);
    assert.equal(new Set(c.map((x) => x.dia)).size, c.length);
    assert.deepEqual([c[0].dia_semana, c[0].mes], ['domingo', '2026-11']);
    assert.deepEqual(calendarioDe([]), []);
});

test('cada indicador tiene su ficha completa; una referencia que no existe se dice', () => {
    const lista = fichas({ paro_exige_causa_min: 5, turnos_por_dia: 2, insumo_cobertura_min_dias: 15, rendimiento_banda_min_pct: 90, rendimiento_banda_max_pct: 110 });
    assert.equal(new Set(lista.map((x) => x.id)).size, lista.length);
    const campos = ['id', 'grupo', 'nombre', 'objetivo', 'definicion', 'responsable', 'recurso', 'frecuencia', 'referencia', 'forma'];
    for (const f of lista) for (const k of campos) assert.ok(typeof f[k] === 'string' && f[k].length > 1, `${f.id}.${k}`);
    for (const id of ['oee', 'disponibilidad', 'rendimiento', 'calidad', 'rechazo', 'paro', 'ordenes_completas', 'disponible', 'bloqueado', 'perdida', 'costo_kg', 'cobertura']) {
        assert.ok(lista.some((x) => x.id === id), id);
    }
    assert.match(lista.find((x) => x.id === 'insumos_dias').referencia, /menos de 15 días/);
    assert.equal(fichas({}).find((x) => x.id === 'insumos_dias').referencia, SIN_REFERENCIA);
    assert.ok(!JSON.stringify(lista).includes('undefined'));
});

// ───────── con la base ─────────
let servidor, pool, almacen, datos, informe;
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
    for (const id of ['B-Q1-0233', 'B-Q2-0112']) await servicio.simular(pool, almacen, await sesion('jq'), 'pruebas', id);
    await calidad.sincronizarLotes(pool, almacen);
    datos = await datosDeTableros(pool, almacen, { ahora: AHORA });
    informe = await require('../src/mes_negocio').resumenMes(pool, almacen, { mes: '2026-11', vePlata: true, ahora: AHORA });
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

const delMes = (tabla) => datos[tabla].filter((x) => x.mes === '2026-11');
const sumar = (lista, k) => lista.reduce((s, x) => s + (x[k] || 0), 0);

test('juntando los días como Power BI, el OEE y sus partes dan lo del informe del mes', { skip: SALTAR }, () => {
    // las MISMAS fórmulas de las medidas del tablero (tools/generar_tableros.js)
    const oee = (dias) => {
        const programado = sumar(dias, 'suma_programado_s'), marcha = sumar(dias, 'suma_marcha_s'), procesadas = sumar(dias, 'suma_procesadas');
        if (!(programado > 0 && marcha > 0 && procesadas > 0)) return null;
        const disponibilidad = Math.min(1, marcha / programado), rendimiento = Math.min(1, sumar(dias, 'suma_teorico_s') / marcha), calidad = sumar(dias, 'suma_buenas') / procesadas;
        return { disponibilidad, rendimiento, calidad, oee: disponibilidad * rendimiento * calidad };
    };
    const mio = oee(delMes('produccion_dias')), suyo = informe.produccion.mes;
    for (const k of ['oee', 'disponibilidad', 'rendimiento', 'calidad']) cerca(mio[k], suyo[k], k);
    for (const d of informe.produccion.dias) cerca(oee(delMes('produccion_dias').filter((x) => x.dia === d.dia)).oee, d.oee, d.dia);
    assert.equal(sumar(delMes('produccion_dias'), 'buenas'), suyo.buenas);
    assert.equal(sumar(delMes('produccion_dias'), 'rechazadas'), suyo.rechazadas);
    cerca(sumar(delMes('produccion_dias'), 'paro_s'), suyo.paro_s, 'paro');
});

test('los paros, los rechazos, las pérdidas, las órdenes y los lotes cuadran con el informe', { skip: SALTAR }, () => {
    const sinCausa = sumar(delMes('paros_causas').filter((x) => x.causa === SIN_CAUSA), 'segundos');
    cerca(sinCausa, informe.causas.sin_anotar_s, 'sin causa');
    for (const e of informe.equipos) cerca(sumar(delMes('paros_equipos').filter((x) => x.equipo === e.equipo), 'segundos'), e.segundos, e.equipo);
    for (const c of informe.perdidas.rechazos.causas) assert.equal(sumar(delMes('rechazos_causas').filter((x) => x.causa === c.causa), 'piezas'), c.piezas, c.causa);
    // la pérdida nunca es negativa en el total; los conceptos sumados lo explican
    cerca(Math.max(0, sumar(delMes('perdidas'), 'minimo')), informe.perdidas.total.minimo, 'pérdida mínima', 0.01);
    cerca(Math.max(0, sumar(delMes('perdidas'), 'maximo')), informe.perdidas.total.maximo, 'pérdida máxima', 0.01);
    assert.ok(!delMes('perdidas').some((x) => x.concepto === 'Total'), 'sin fila de total: Power BI la sumaría dos veces');
    const o = delMes('ordenes');
    assert.deepEqual([o.length, o.filter((x) => x.cerrada && !x.anulada).length, o.filter((x) => x.completa).length],
        [informe.ordenes.length, informe.resumen.ordenes_cerradas, informe.resumen.ordenes_cumplidas]);
    assert.equal(delMes('lotes').length, informe.producto.del_mes.total.lotes);
    const mes = datos.meses.find((x) => x.mes === '2026-11');
    assert.deepEqual([mes.turnos_recibidos, mes.turnos_esperados, mes.ordenes_completas], [informe.cobertura.turnos, informe.cobertura.esperados, informe.resumen.ordenes_cumplidas]);
    cerca(mes.bloqueado_kg, informe.resumen.bloqueado.kg, 'bloqueado');
});

test('el costo por lote es el de «Costo por lote», y las relaciones entre tablas no tienen huecos', { skip: SALTAR }, async () => {
    const panel = await require('../src/costos').panelCostos(pool, almacen, await sesion('co'));
    for (const x of panel.lotes) {
        const mio = datos.costo_lotes.find((y) => y.lote === x.id);
        assert.deepEqual([mio.costo, mio.costo_por_kg], [x.costo, x.costo_por_kg], x.id);
    }
    const meses = new Set(datos.meses.map((x) => x.mes)), dias = new Set(datos.calendario.map((x) => x.dia));
    assert.equal(meses.size, datos.meses.length, 'un mes por fila');
    for (const tabla of Object.keys(ESQUEMA)) {
        for (const f of datos[tabla]) {
            if (f.mes !== undefined && tabla !== 'meses') assert.ok(meses.has(f.mes), `${tabla}: mes ${f.mes}`);
            if (f.dia && tabla !== 'calendario') assert.ok(dias.has(aCsv(tabla, [{ dia: f.dia }]).split('\r\n')[1].split(',')[ESQUEMA[tabla].findIndex((c) => c.nombre === 'dia')]), `${tabla}: día ${f.dia}`);
        }
    }
    assert.equal(datos.corte.length, 1);
    assert.equal(datos.corte[0].datos_simulados, true);
    assert.match(datos.corte[0].precios, /precios/);
});

test('los archivos salen completos, se leen y se reemplazan sin dejar sobras', { skip: SALTAR }, () => {
    const carpeta = path.join(servidor.tmp, 'tableros');
    const hechos = escribirTableros(carpeta, datos);
    escribirTableros(carpeta, datos);
    assert.deepEqual(fs.readdirSync(carpeta).sort(), [...Object.keys(ESQUEMA).map((x) => x + '.csv'), 'LEEME.txt'].sort());
    assert.equal(hechos.length, Object.keys(ESQUEMA).length);
    for (const [tabla, columnas] of Object.entries(ESQUEMA)) {
        const texto = fs.readFileSync(path.join(carpeta, tabla + '.csv'), 'utf8');
        assert.equal(texto.split('\r\n')[0], columnas.map((c) => c.nombre).join(','));
        const filas = leerCsv(texto);
        assert.equal(filas.length, datos[tabla].length, tabla);
        for (const f of filas) {
            for (const c of columnas) {
                const v = f[c.nombre];
                if (v === '') continue;
                if (c.tipo === 'decimal') assert.match(v, /^-?\d+(\.\d+)?(e-?\d+)?$/, `${tabla}.${c.nombre}: ${v}`);
                if (c.tipo === 'entero') assert.match(v, /^-?\d+$/, `${tabla}.${c.nombre}: ${v}`);
                if (c.tipo === 'fecha') assert.match(v, /^\d{4}-\d{2}-\d{2}$/, `${tabla}.${c.nombre}: ${v}`);
                if (c.tipo === 'logico') assert.match(v, /^(true|false)$/, `${tabla}.${c.nombre}: ${v}`);
            }
        }
    }
    assert.ok(datos.indicadores.length >= 15 && datos.paros_causas.length && datos.perdidas.length && datos.costo_lotes.length);
});

test('desde la pantalla: las fichas las ve cualquiera que entre; los datos los prepara solo quien ve la plata', { skip: SALTAR }, async () => {
    const { crearPantalla } = require('../src/pantalla');
    const { guardar } = require('../scripts/usuarios');
    const usuarios = path.join(servidor.tmp, 'usuarios-tableros.local.json');
    const clave = 'prueba-' + require('crypto').randomBytes(6).toString('hex');
    guardar(['op.prueba', 'co.prueba'], clave, usuarios);
    const carpeta = path.join(servidor.tmp, 'tableros-pantalla');
    const quejas = [];
    const pantalla = crearPantalla({ entorno: 'pruebas', config: servidor.config, usuarios, carpetaTableros: carpeta, registrar: (x) => quejas.push(x) });
    try {
        assert.equal((await pantalla.atender('z', { accion: 'preparar_tableros' })).indicadores, null, 'sin entrar no se entrega nada');
        await pantalla.atender('o', { accion: 'entrar', usuario: 'op.prueba', clave });
        await pantalla.atender('c', { accion: 'entrar', usuario: 'co.prueba', clave });
        const op = await pantalla.atender('o', { accion: 'indicadores' });
        assert.ok(op.indicadores.fichas.length >= 15);
        assert.deepEqual([op.indicadores.tableros.puede, op.indicadores.tableros.carpeta], [false, null]);
        const no = await pantalla.atender('o', { accion: 'preparar_tableros', vista: 'indicadores', ve_peso: true, roles: ['CO'] });
        assert.deepEqual([no.aviso.bien, fs.existsSync(carpeta)], [false, false], 'no se escribió nada');
        const antes = await pantalla.atender('c', { accion: 'indicadores' });
        assert.deepEqual([antes.indicadores.tableros.puede, antes.indicadores.tableros.preparado], [true, null]);
        const si = await pantalla.atender('c', { accion: 'preparar_tableros', vista: 'indicadores' });
        assert.match(si.aviso.texto, /Datos preparados: \d+ archivos/);
        assert.ok(si.indicadores.tableros.preparado && fs.existsSync(path.join(carpeta, 'produccion_dias.csv')));
        // si la carpeta no se puede escribir, se dice sin detalles internos y queda anotado en el registro
        const tapada = path.join(servidor.tmp, 'es-un-archivo');
        fs.writeFileSync(tapada, 'x');
        const otra = crearPantalla({ entorno: 'pruebas', config: servidor.config, usuarios, carpetaTableros: tapada, registrar: (x) => quejas.push(x) });
        try {
            await otra.atender('c', { accion: 'entrar', usuario: 'co.prueba', clave });
            const mal = await otra.atender('c', { accion: 'preparar_tableros' });
            assert.equal(mal.aviso.bien, false);
            assert.ok(!/EEXIST|ENOTDIR/.test(mal.aviso.texto) && !mal.aviso.texto.includes(servidor.tmp), 'el aviso no enseña rutas ni códigos');
            assert.ok(quejas.some((x) => /tableros/.test(x)));
        } finally { await otra.cerrar(); }
        const sinCarpeta = crearPantalla({ entorno: 'pruebas', config: servidor.config, usuarios });
        try {
            await sinCarpeta.atender('c', { accion: 'entrar', usuario: 'co.prueba', clave });
            const x = await sinCarpeta.atender('c', { accion: 'preparar_tableros' });
            assert.deepEqual([x.aviso.bien, x.indicadores.tableros.disponible], [false, false]);
        } finally { await sinCarpeta.cerrar(); }
    } finally {
        await pantalla.cerrar();
    }
});

// ───────── el proyecto de Power BI ─────────
// Esto NO prueba que Power BI lo abra (eso solo se ve en Power BI): comprueba que no tenga referencias rotas.
const G = require('../tools/generar_tableros');

test('el proyecto de Power BI guardado es el que sale del generador (no se editó a mano)', () => {
    const limpio = (x) => x.replace(/\r\n/g, '\n');
    // Power BI necesita la carpeta completa: se toma la guardada, para que la prueba sirva también desde un git worktree
    const datos = /CarpetaDatos = "([^"]+)"/.exec(fs.readFileSync(path.join(G.DESTINO, 'Queseria.SemanticModel', 'definition', 'expressions.tmdl'), 'utf8'))[1];
    assert.ok(datos.endsWith(path.join('tableros', 'datos')), datos);
    // en la carpeta principal del MES (.git es una carpeta) debe ser la suya: si se movió, Power BI no puede actualizar
    const git = path.join(G.DESTINO, '..', '.git');
    if (!datos.startsWith('C:\\ruta\\') && fs.existsSync(git) && fs.statSync(git).isDirectory()) assert.equal(datos, G.DATOS, 'la carpeta del MES se movió: cambia CarpetaDatos en tableros/…/expressions.tmdl');
    const esperado = G.proyecto({ datos });
    for (const [ruta, contenido] of Object.entries(esperado)) assert.equal(limpio(fs.readFileSync(path.join(G.DESTINO, ruta), 'utf8')), contenido, ruta);
    const guardados = [];
    const recorrer = (d) => {
        for (const x of fs.readdirSync(d, { withFileTypes: true })) {
            const p = path.join(d, x.name);
            if (x.isDirectory()) recorrer(p); else guardados.push(path.relative(G.DESTINO, p).split(path.sep).join('/'));
        }
    };
    for (const parte of ['Queseria.Report/definition', 'Queseria.SemanticModel/definition']) recorrer(path.join(G.DESTINO, parte));
    for (const x of guardados) assert.ok(x in esperado, 'sobra ' + x);
});

test('en el tablero no hay referencias rotas: cada campo, fórmula y relación apunta a algo que existe', () => {
    const columnas = new Set(Object.keys(ESQUEMA).flatMap((t) => ESQUEMA[t].map((c) => G.TABLAS[t] + '.' + G.columnaDe(t, c.nombre))));
    const medidas = new Map(Object.entries(G.MEDIDAS).flatMap(([t, lista]) => lista.map(([nombre]) => [nombre, G.TABLAS[t]])));
    assert.equal(medidas.size, Object.values(G.MEDIDAS).flat().length, 'dos medidas se llaman igual');
    for (const t of Object.keys(ESQUEMA)) {
        const nombres = ESQUEMA[t].map((c) => G.columnaDe(t, c.nombre));
        assert.equal(new Set(nombres).size, nombres.length, 'columnas repetidas en ' + t);
        for (const [m] of G.MEDIDAS[t] || []) assert.ok(!nombres.includes(m), 'una medida y una columna se llaman igual: ' + m);
    }
    let referencias = 0;
    for (const [t, lista] of Object.entries(G.MEDIDAS)) {
        for (const [nombre, dax] of lista) {
            const sinTextos = dax.replace(/"(?:[^"]|"")*"/g, '""');
            for (const m of sinTextos.matchAll(/(?:'([^']+)'|([A-Za-zÀ-ÿ_]+))?\[([^\]]+)\]/g)) {
                const tabla = m[1] || m[2];
                referencias++;
                if (tabla) assert.ok(columnas.has(tabla + '.' + m[3]), `${t} · ${nombre}: no existe ${tabla}[${m[3]}]`);
                else assert.ok(medidas.has(m[3]), `${t} · ${nombre}: no existe la medida [${m[3]}]`);
            }
            assert.equal((sinTextos.match(/\(/g) || []).length, (sinTextos.match(/\)/g) || []).length, 'paréntesis sin cerrar: ' + nombre);
        }
    }
    assert.ok(referencias > 60, 'el revisor de fórmulas dejó de encontrar referencias: ' + referencias);
    for (const [, titulo, visuales] of G.PAGINAS) {
        for (const v of visuales) {
            const q = v.visual.query;
            const campos = [...Object.values(q.queryState).flatMap((x) => x.projections.map((p) => p.field)), ...(q.sortDefinition ? q.sortDefinition.sort.map((s) => s.field) : [])];
            for (const c of campos) {
                const [tipo, x] = Object.entries(c)[0], tabla = x.Expression.SourceRef.Entity;
                if (tipo === 'Measure') assert.equal(medidas.get(x.Property), tabla, titulo + ': ' + x.Property);
                else assert.ok(columnas.has(tabla + '.' + x.Property), `${titulo}: ${tabla}.${x.Property}`);
            }
        }
    }
    for (const [t, c, u, d] of G.RELACIONES) assert.ok(columnas.has(G.TABLAS[t] + '.' + G.columnaDe(t, c)) && columnas.has(G.TABLAS[u] + '.' + G.columnaDe(u, d)), t + '.' + c);
    // cada ficha tiene su valor en el resumen
    const valor = G.MEDIDAS.indicadores[0][1];
    for (const x of fichas({})) assert.ok(valor.includes('"' + x.id + '",'), 'la ficha ' + x.id + ' no tiene valor en el tablero');
    for (const [ruta, contenido] of Object.entries(G.proyecto())) if (/\.(json|pbip|pbir|pbism)$/.test(ruta)) assert.doesNotThrow(() => JSON.parse(contenido), ruta);
});
