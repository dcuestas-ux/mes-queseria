// B2MML (ISA-95 escrito en XML, de MESA International, versión 0701) entre el MES y el sistema de gestión (ERP), en
// ARCHIVOS: sale el desempeño del mes (OperationsPerformance) y entra el programa de producción (OperationsSchedule).
// No se publica nada en el broker ni se envía ninguna orden sola: lo que llega queda como PROPUESTA para que la
// jefatura la pase al formulario de órdenes, la revise y la envíe como cualquier otra.
// The Business To Manufacturing Markup Language (B2MML) is used courtesy of MESA International.
// No se ha leído el texto de la norma ISA-95 (es de pago); los documentos se validan contra los XSD publicados por MESA.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { Rechazo } = require('./comun');

const NS = 'http://www.mesa.org/xml/B2MML';
const VALIDADOR = path.join(__dirname, '..', 'scripts', 'validar_b2mml.ps1');
const MAX_BYTES = 200000;
const MAX_ORDENES = 20;
const PRODUCTOS_E16 = ['Q1', 'Q2'];

// ───────── escribir XML ─────────
// XML 1.0 no admite la mayoría de los caracteres de control ni medias parejas de caracteres
const valido = (t) => String(t).replace(/[\u0000-\u0008\u000B\u000C\u000E-\u001F￾￿]/g, ' ')
    .replace(/[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g, ' ');
const esc = (t) => valido(t).replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
const hay = (v) => v !== undefined && v !== null && v !== '' && !(typeof v === 'number' && !Number.isFinite(v));

// un elemento es [nombre, contenido, atributos]; lo que no tiene contenido no se escribe (lo que no se sabe no va en cero)
function escribir(el, sangria) {
    if (!el) return '';
    const [nombre, contenido, atributos] = el;
    const attrs = Object.entries(atributos || {}).map(([k, v]) => ` ${k}="${esc(v)}"`).join('');
    if (Array.isArray(contenido)) {
        const hijos = contenido.map((h) => escribir(h, sangria + '  ')).filter(Boolean);
        return hijos.length ? `${sangria}<${nombre}${attrs}>\n${hijos.join('\n')}\n${sangria}</${nombre}>` : '';
    }
    return hay(contenido) ? `${sangria}<${nombre}${attrs}>${esc(contenido)}</${nombre}>` : '';
}

const fechaHora = (d) => (hay(d) && !Number.isNaN(new Date(d).getTime()) ? new Date(d).toISOString() : null);
const dato = (id, v, tipo, unidad) => (hay(v) ? ['SegmentData', [['ID', id], ['Value', [['ValueString', String(v)], ['DataType', tipo], ['UnitOfMeasure', unidad]]]]] : null);
const decimal = (v) => (hay(v) ? Math.round(v * 1e6) / 1e6 : null);
const cantidad = (n) => ['Quantity', [['QuantityString', String(Math.round(n))], ['DataType', 'integer'], ['UnitOfMeasure', 'pieza']]];
// «rechazada» no está en la lista del esquema: se usa Other con OtherValue, que es lo que prevé (igual que el SCADA)
const material = (id, uso, n, { definicion, lote } = {}) => (hay(n) ? ['MaterialActual', [['ID', id], ['MaterialDefinitionID', definicion], ['MaterialLotID', lote],
    uso === 'Rejected' ? ['MaterialUse', 'Other', { OtherValue: 'Rejected' }] : ['MaterialUse', uso], cantidad(n)]] : null);

const ESTADO_ORDEN = { COMPLETADA: 'Completed', CUMPLIDA: 'Completed', EN_CURSO: 'Running', CERRADA_INCOMPLETA: 'Aborted', RETIRADA: 'Aborted', REEMPLAZADA: 'Aborted' };

// ───────── salida: el desempeño del mes ─────────
// r = lo que devuelve resumenMes. No lleva cifras en pesos: es producción, órdenes y lotes
function desempenoDelMes(r) {
    const P = r.produccion.mes, c = r.cobertura, desde = new Date(`${r.mes}-01T00:00:00-05:00`);
    const [a, m] = r.mes.split('-').map(Number);
    const finDelMes = new Date(`${m === 12 ? a + 1 : a}-${String(m === 12 ? 1 : m + 1).padStart(2, '0')}-01T00:00:00-05:00`);
    const hasta = r.en_curso ? new Date(r.generado) : finDelMes;
    const completos = c.esperados === null ? null : c.cubiertos >= c.esperados;
    const respuesta = (id, descripcion, estado, extra, ...tramos) => ['OperationsResponse', [['ID', id], ['Description', descripcion], ['StartTime', fechaHora(desde)], ['EndTime', fechaHora(hasta)],
        ['OperationsType', 'Production'], ['OperationsRequestID', extra], ['ResponseState', estado], ...tramos]];

    const totales = respuesta(`${r.mes}-TOTALES`, 'Totales del mes. El mes suma sus turnos: no se promedian porcentajes', r.en_curso ? 'Running' : 'Completed', null,
        ['SegmentResponse', [['ID', 'E16-MES'],
            dato('OEE', decimal(P.oee), 'decimal'), dato('Disponibilidad', decimal(P.disponibilidad), 'decimal'), dato('Rendimiento', decimal(P.rendimiento), 'decimal'),
            dato('Calidad', decimal(P.calidad), 'decimal'), dato('TiempoParos', decimal(P.paro_s), 'decimal', 's'), dato('TurnosRecibidos', c.turnos, 'integer'),
            dato('TurnosEsperados', c.esperados, 'integer'), dato('TurnosAprobados', r.decisiones.turnos.aprobados, 'integer'),
            dato('DatosSimulados', r.simulado, 'boolean'), dato('MesEnCurso', r.en_curso, 'boolean'), dato('DatosCompletos', completos, 'boolean'),
            ['EquipmentActual', [['ID', 'E16'], ['EquipmentID', 'E16']]],
            material('PIEZAS-BUENAS', 'Produced', P.buenas), material('PIEZAS-RECHAZADAS', 'Rejected', P.rechazadas)]]);

    const ordenes = r.ordenes.map((o) => respuesta(`${r.mes}-${o.id}`, 'Orden frente a su meta en piezas buenas', ESTADO_ORDEN[o.estado] || 'Other', o.id,
        ['SegmentResponse', [['ID', 'RESUMEN-ORDEN'],
            dato('EstadoEnElMES', o.estado, 'string'), dato('MetaPiezas', o.meta, 'integer', 'pieza'), dato('FaltaronEnBuenas', o.faltan, 'integer', 'pieza'),
            dato('CompletaEnBuenas', o.cumplida, 'boolean'), dato('ATiempo', o.a_tiempo, 'boolean'),
            material('ORDEN-BUENAS', 'Produced', o.buenas, { definicion: o.codigo || codigoDe(o.producto) }), material('ORDEN-RECHAZADAS', 'Rejected', o.rechazadas, { definicion: o.codigo || codigoDe(o.producto) })]]));

    // los lotes empacados en el mes, con lo que Calidad dice de cada uno AL EMITIR
    const lotes = r.producto.lotes.length ? [respuesta(`${r.mes}-LOTES`, 'Lotes empacados en el mes y su estado de calidad al emitir', r.en_curso ? 'Running' : 'Completed', null,
        ...r.producto.lotes.map((x) => ['SegmentResponse', [['ID', x.id], ['ActualStartTime', fechaHora(x.empacado_en)],
            dato('EstadoDeCalidad', x.estado, 'string'), dato('Situacion', x.grupo, 'string'), dato('PiezasQueQuedan', x.quedan, 'integer', 'pieza'), dato('Vence', x.vence, 'string'),
            material(`${x.id}-PRODUCIDO`, 'Produced', x.piezas, { definicion: x.producto, lote: x.id })]]))] : [];

    const raiz = ['OperationsPerformance', [
        ['ID', `LF-MES-PERF-${r.mes}`],
        ['Description', `Desempeño de la quesería · ${r.mes}${r.simulado ? ' · DATOS SIMULADOS, no son de planta' : ''}${r.en_curso ? ' · mes en curso' : ''}`],
        ['PublishedDate', fechaHora(r.generado)], ['StartTime', fechaHora(desde)], ['Endtime', fechaHora(hasta)],        // «Endtime»: así está en el esquema
        ['OperationsType', 'Production'], totales, ...ordenes, ...lotes], { xmlns: NS }];
    return '<?xml version="1.0" encoding="UTF-8"?>\n<!-- The Business To Manufacturing Markup Language (B2MML) is used courtesy of MESA International. -->\n' + escribir(raiz, '') + '\n';
}
// los productos de las órdenes llegan como «Q1 campesino 500 g»: el código es lo primero
const codigoDe = (producto) => { const x = /^(Q\d+)\b/.exec(String(producto || '')); return x ? x[1] : null; };

// ───────── entrada: el programa de producción ─────────
// Lo valida y lo lee Windows (.NET) contra el XSD oficial: aquí no se interpreta XML que venga de fuera
function validador(archivo) {
    return new Promise((ok, mal) => {
        execFile('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', VALIDADOR, '-Tipo', 'OperationsSchedule', '-Leer', archivo],
            { timeout: 60000, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, salida) => {
                try { return ok(JSON.parse(String(salida).replace(/^﻿/, '').trim())); }
                catch { return mal(new Error(error ? error.message : 'el validador no contestó nada que se entienda')); }
            });
    });
}

async function leerPrograma(xml, { ejecutar = validador } = {}) {
    if (typeof xml !== 'string' || !xml.trim()) throw new Rechazo('Escoge el archivo del programa (un XML de B2MML)');
    if (Buffer.byteLength(xml, 'utf8') > MAX_BYTES) throw new Rechazo('El archivo pasa de 200 kB: no se lee');
    if (/<!DOCTYPE|<!ENTITY/i.test(xml)) throw new Rechazo('No se aceptan documentos con DOCTYPE ni entidades propias');
    const limpio = xml.replace(/^﻿/, '').trim();
    if (limpio[0] !== '<') throw new Rechazo('El archivo no es un XML');
    let carpeta, r;
    try {
        carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'mes-b2mml-'));
        const archivo = path.join(carpeta, 'programa.xml');
        fs.writeFileSync(archivo, limpio, 'utf8');
        r = await ejecutar(archivo);
    } catch (e) {
        throw Object.assign(new Rechazo('No se pudo revisar el archivo contra el esquema en este computador'), { causa: e.message });
    } finally {
        if (carpeta) fs.rmSync(carpeta, { recursive: true, force: true, maxRetries: 3, retryDelay: 200 });
    }
    if (!r || r.valido !== true || !r.programa) {
        const primero = [].concat((r && r.errores) || [])[0] || 'no cumple el esquema';
        throw new Rechazo(`El archivo no es un programa B2MML válido: ${String(primero).slice(0, 220)}`);
    }
    const peticiones = [].concat(r.programa.peticiones || []);
    if (!peticiones.length) throw new Rechazo('El programa no trae ningún pedido (OperationsRequest)');
    if (peticiones.length > MAX_ORDENES) throw new Rechazo(`El programa trae más de ${MAX_ORDENES} pedidos: divídelo`);
    return { id: r.programa.id, peticiones };
}

// ───────── de lo que pide el ERP a una propuesta para el formulario de órdenes (función pura) ─────────
const UNIDADES_PIEZA = ['pieza', 'piezas', 'pcs', 'piece', 'pieces', 'unit', 'units', 'ea', 'c62', 'h87'];
const corto = (x, n = 60) => String(x === null || x === undefined ? '' : x).replace(/[\p{Cc}<>]/gu, ' ').trim().slice(0, n);
// la hora como la espera el formulario (hora de planta, sin zona)
const paraFormulario = (d) => new Date(d).toLocaleString('sv-SE', { timeZone: 'America/Bogota' }).slice(0, 16).replace(' ', 'T');

// productos: [{ id, nombre, receta (texto, o null si no está aprobada), piezas }] como los da la página de órdenes
function proponer(peticion, productos, ahora = new Date()) {
    const problemas = [], avisos = [];
    const erp = corto(peticion.id) || null;
    if (!erp) problemas.push('No trae número (ID)');
    const lineas = [...new Set([].concat(peticion.equipos || []).map((x) => corto(x)).filter(Boolean))];
    if (lineas.some((x) => x !== 'E16')) problemas.push(`Pide el equipo ${lineas.filter((x) => x !== 'E16').join(', ')}: el MES solo manda órdenes a la E16`);

    const materiales = [].concat(peticion.materiales || []).filter((m) => !m.uso || /^produced$/i.test(m.uso));
    if (!materiales.length) problemas.push('No dice qué producir (MaterialRequirement)');
    const definiciones = [...new Set(materiales.map((m) => corto(m.definicion)).filter(Boolean))];
    if (materiales.length && definiciones.length !== 1) problemas.push(definiciones.length ? 'Pide varios quesos: una orden es de uno solo' : 'No dice qué queso es (MaterialDefinitionID)');
    const producto = definiciones.length === 1 ? productos.find((p) => p.id === definiciones[0] && PRODUCTOS_E16.includes(p.id)) || null : null;
    if (definiciones.length === 1 && !producto) problemas.push(`«${definiciones[0]}» no es un queso de la E16 (campesino Q1 o doble crema Q2)`);
    if (producto && !producto.receta) problemas.push(`Calidad no ha aprobado la receta de ${producto.nombre}`);

    let meta = 0, sinCantidad = false;
    for (const m of materiales) {
        const n = Number(m.cantidad);
        if (m.unidad && !UNIDADES_PIEZA.includes(String(m.unidad).toLowerCase())) { problemas.push(`La cantidad viene en «${corto(m.unidad, 12)}»: las órdenes van en piezas y el MES no convierte unidades`); sinCantidad = true; }
        else if (!(Number.isInteger(n) && n > 0)) { problemas.push('Cada material necesita una cantidad entera de piezas'); sinCantidad = true; }
        else meta += n;
    }
    const lotesErp = materiales.map((m) => corto(m.lote)).filter(Boolean);
    let lotes = null;
    if (producto && producto.piezas && !sinCantidad && materiales.length) {
        const porLote = producto.piezas;
        if (lotesErp.length === materiales.length) {
            if (materiales.some((m) => Number(m.cantidad) !== porLote)) {
                problemas.push(`Pide lotes de ${[...new Set(materiales.map((m) => Number(m.cantidad).toLocaleString('es-CO')))].join(' y ')} piezas y la receta aprobada hace ${porLote.toLocaleString('es-CO')} por lote`);
            } else lotes = materiales.length;
        } else if (materiales.length === 1) {
            if (meta % porLote) problemas.push(`Pide ${meta.toLocaleString('es-CO')} piezas, que no son lotes enteros de ${porLote.toLocaleString('es-CO')} (la receta aprobada)`);
            else lotes = meta / porLote;
        } else problemas.push('Con varios materiales, cada uno necesita su número de lote');
        if (lotes !== null && lotes > 10) { problemas.push(`Son ${lotes} lotes y una orden admite hasta 10`); lotes = null; }
    }

    const primera = (lista) => [].concat(lista || []).filter(Boolean).sort()[0] || null;
    const ultima = (lista) => [].concat(lista || []).filter(Boolean).sort().pop() || null;
    const pideInicio = peticion.inicio || primera(peticion.inicios_de_tramo), pideFin = peticion.fin || ultima(peticion.fines_de_tramo);
    let inicio = '', fin = '';
    const t0 = pideInicio ? new Date(pideInicio) : null, t1 = pideFin ? new Date(pideFin) : null;
    if ((t0 && Number.isNaN(t0.getTime())) || (t1 && Number.isNaN(t1.getTime()))) problemas.push('Una de sus fechas no se entiende');
    else {
        if (t0) {
            if (t0.getTime() < ahora.getTime() - 2 * 60000) avisos.push(`Pedía el queso listo el ${paraFormulario(t0).replace('T', ' ')}, que ya pasó: al usarla, la hora queda vacía (ahora)`);
            else if (t0.getTime() > ahora.getTime() + 7 * 86400000) problemas.push('Es para dentro de más de una semana: todavía no se puede enviar');
            else inicio = paraFormulario(t0);
        }
        if (t1) {
            if (t1.getTime() <= ahora.getTime()) problemas.push(`La hora de entrega (${paraFormulario(t1).replace('T', ' ')}) ya pasó`);
            else if (t0 && t1 <= t0) problemas.push('La entrega es anterior a la hora de inicio');
            else fin = paraFormulario(t1);
        }
    }
    const urgente = String(peticion.prioridad || '') === '1';
    if (lotesErp.length) avisos.push(`El MES pone sus propios números de lote; los del ERP son ${lotesErp.slice(0, 4).join(', ')}${lotesErp.length > 4 ? ' y más' : ''}`);
    const nota = erp ? `Pedido del ERP ${erp}`.slice(0, 140) : '';
    const usable = !problemas.length && !!producto && lotes !== null;
    return {
        erp, producto: producto ? producto.id : definiciones[0] || null, nombre: producto ? producto.nombre : definiciones[0] || 'sin dato', piezas: sinCantidad ? null : meta, lotes,
        inicio: pideInicio || null, fin: pideFin || null, urgente, problemas, avisos,
        formulario: usable ? { producto: producto.id, lotes, prueba: false, piezas: 20, inicio, fin, urgente, nota } : null
    };
}

module.exports = { desempenoDelMes, leerPrograma, proponer, NS, MAX_BYTES };
