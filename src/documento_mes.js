// El informe del mes como DOCUMENTO para archivar, imprimir y firmar (A4), con la misma presentación que el reporte de
// turno del SCADA: encabezado con código y revisión, ficha, secciones numeradas, gráficas y validación con firmas.
// No es la página de pantalla mandada a la impresora. Función pura: recibe lo que calcula mes_negocio y devuelve HTML.
// Reglas: todo texto se escapa (hay nombres de clientes y notas escritas por personas); el documento no lleva scripts
// ni pide nada de fuera; lo que no se sabe dice «sin dato»; la plata solo va si quien lo pide la puede ver.
'use strict';

const K = { tinta: '#0F2137', sec: '#4A5C72', rejilla: '#8A9AAD', fina: '#D3DCE6', suave: '#E4EAF1', fondo: '#F3F6F9', acento: '#007AA9',
    claro: '#5F9EBF', ok: '#137A52', alerta: '#9A4B16', mal: '#B42318', oscuro: '#0D305A', gris: '#A9B6C4' };
const MAX_ORDENES = 25;                      // las demás van en el archivo de órdenes, y se dice
const MAX_DIAS_EN_GRAFICA = 31;

const esc = (t) => String(t === null || t === undefined ? '' : t).replace(/[&<>"']/g, (c) => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;', "'": '&#39;' })[c]);
const hay = (x) => x !== null && x !== undefined && Number.isFinite(x);
const num = (x, d = 0) => (hay(x) ? x.toLocaleString('es-CO', { minimumFractionDigits: d, maximumFractionDigits: d }) : 'sin dato');
const hasta1 = (x) => (hay(x) ? x.toLocaleString('es-CO', { maximumFractionDigits: 1 }) : 'sin dato');
const pct = (x, d = 1) => (hay(x) ? num(x * 100, d) + ' %' : 'sin dato');
const pesos = (x) => (hay(x) ? '$' + (Math.round(x / 1000) * 1000).toLocaleString('es-CO') : 'sin dato');
const millones = (x) => (hay(x) ? '$' + (x / 1e6).toLocaleString('es-CO', { maximumFractionDigits: 1 }) + ' M' : 'sin dato');
const varios = (n, uno, muchos) => `${num(n)} ${n === 1 ? uno : muchos}`;
const enBogota = (d, o) => new Date(d).toLocaleString('es-CO', { timeZone: 'America/Bogota', ...o });
const fechaHora = (d) => enBogota(d, { day: '2-digit', month: '2-digit', year: 'numeric', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
const diaCorto = (iso) => { const [, m, d] = String(iso).slice(0, 10).split('-'); return `${d}/${m}`; };
const diaLargo = (iso) => { const [a, m, d] = String(iso).slice(0, 10).split('-'); return `${d}/${m}/${a}`; };
const MESES = ['enero', 'febrero', 'marzo', 'abril', 'mayo', 'junio', 'julio', 'agosto', 'septiembre', 'octubre', 'noviembre', 'diciembre'];
const nombreMes = (m) => { const [a, n] = m.split('-').map(Number); return `${MESES[n - 1]} de ${a}`; };
const duracion = (s) => {
    if (!hay(s)) return 'sin dato';
    const t = Math.round(s);                                    // se redondea antes de partir: nunca «33 min 60 s»
    const h = Math.floor(t / 3600), m = Math.floor((t % 3600) / 60), z = t % 60;
    return h ? `${h} h ${m} min` : m ? `${m} min ${z} s` : `${z} s`;
};
const horas = (h) => (!hay(h) ? 'sin dato' : h < 1 ? `${Math.round(h * 60)} min` : h < 48 ? `${hasta1(h)} h` : `${hasta1(h / 24)} días`);
const mayuscula = (t) => { const s = String(t || ''); return s ? s[0].toUpperCase() + s.slice(1) : s; };
const ESTADO_ORDEN = { PLANEADA: 'Planeada', LIBERADA: 'Liberada', EN_CURSO: 'En curso', CUMPLIDA: 'Cumplida, sin cerrar', COMPLETADA: 'Completada',
    CERRADA_INCOMPLETA: 'Cerrada incompleta', RETIRADA: 'Retirada', REEMPLAZADA: 'Reemplazada' };
const GRUPOS = [['disponible', 'Disponible para vender', K.ok], ['despachado', 'Ya despachado', K.acento], ['pendiente', 'Esperando a Calidad', '#C9A227'],
    ['retenido', 'Retenido o vencido', K.mal], ['desviado', 'Destruido u otro destino', K.sec]];

// ───────── piezas del documento ─────────
// columnas: [{ t: título, n: true si es número, ancho }] · filas: arreglo de celdas YA escapadas
function tabla(columnas, filas, { vacio = 'Sin datos.', clase = '' } = {}) {
    const th = columnas.map((c) => `<th${c.n ? ' class="num"' : ''}${c.ancho ? ` style="width:${c.ancho}"` : ''}>${esc(c.t)}</th>`).join('');
    const cuerpo = filas.length ? filas.map((f) => `<tr>${f.map((x, i) => `<td${columnas[i].n ? ' class="num"' : ''}>${x}</td>`).join('')}</tr>`).join('')
        : `<tr><td colspan="${columnas.length}" class="vacio">${esc(vacio)}</td></tr>`;
    return `<table class="t ${clase}"><thead><tr>${th}</tr></thead><tbody>${cuerpo}</tbody></table>`;
}
const seccion = (n, titulo, cuerpo, { partible = false } = {}) => `<section${partible ? ' class="partible"' : ''}><h2>${n} · ${esc(titulo)}</h2>${cuerpo}</section>`;
const subtitulo = (t, extra = '') => `<div class="sub">${esc(t)}${extra ? ` <span>· ${esc(extra)}</span>` : ''}</div>`;
const nota = (t) => `<div class="nota">${t}</div>`;

// una barra repartida en partes: [{ nombre, valor, color }]
function barraRepartida(partes, unidad) {
    const total = partes.reduce((s, p) => s + p.valor, 0);
    if (!(total > 0)) return nota('Sin piezas que repartir.');
    const w = 700;
    let x = 0, s = `<svg viewBox="0 0 ${w} 62" width="100%" role="img" aria-label="Reparto de ${esc(unidad)}">`;
    for (const p of partes.filter((q) => q.valor > 0)) {
        const a = w * p.valor / total;
        s += `<rect x="${x.toFixed(1)}" y="2" width="${a.toFixed(1)}" height="24" fill="${p.color}"/>`;
        if (a > 46) s += `<text x="${(x + a / 2).toFixed(1)}" y="18" text-anchor="middle" font-size="11" font-weight="700" fill="#fff">${Math.round(100 * p.valor / total)} %</text>`;
        x += a;
    }
    partes.forEach((p, i) => {
        const cx = (i % 3) * 233, cy = 36 + Math.floor(i / 3) * 15;
        s += `<rect x="${cx}" y="${cy}" width="9" height="9" fill="${p.color}"/><text x="${cx + 14}" y="${cy + 8}" font-size="9.5" fill="${K.tinta}">${esc(p.nombre)}: ${num(p.valor)}</text>`;
    });
    return s + '</svg>';
}

// piezas de cada día (buenas y rechazadas apiladas) con el OEE del día encima
function graficaDias(dias) {
    const d = dias.slice(-MAX_DIAS_EN_GRAFICA);
    if (!d.length) return nota('Sin informes de turno este mes.');
    const w = 700, h = 200, pl = 40, pr = 8, pt = 26, pb = 36, ph = h - pt - pb, pw = w - pl - pr;
    const tope = Math.max(1, ...d.map((x) => (x.buenas || 0) + (x.rechazadas || 0)));
    const paso = pw / Math.max(d.length, 8), ancho = Math.min(46, paso * 0.62);
    const y = (v) => pt + ph * (1 - v / tope);
    let s = `<svg viewBox="0 0 ${w} ${h}" width="100%" role="img" aria-label="Piezas buenas y rechazadas por día, con el OEE de cada día">`;
    for (let i = 0; i <= 4; i++) {
        const v = tope * i / 4;
        s += `<line x1="${pl}" x2="${w - pr}" y1="${y(v)}" y2="${y(v)}" stroke="${i ? K.fina : K.rejilla}" stroke-width="${i ? 0.6 : 1}"/><text x="${pl - 5}" y="${y(v) + 3}" text-anchor="end" font-size="9" fill="${K.sec}">${num(Math.round(v))}</text>`;
    }
    d.forEach((x, i) => {
        const cx = pl + paso * i + (paso - ancho) / 2, b = x.buenas || 0, r = x.rechazadas || 0;
        s += `<rect x="${cx.toFixed(1)}" y="${y(b).toFixed(1)}" width="${ancho.toFixed(1)}" height="${(pt + ph - y(b)).toFixed(1)}" fill="${K.acento}"/>`;
        if (r > 0) s += `<rect x="${cx.toFixed(1)}" y="${y(b + r).toFixed(1)}" width="${ancho.toFixed(1)}" height="${(y(b) - y(b + r)).toFixed(1)}" fill="${K.alerta}"/>`;
        if (d.length <= 16) s += `<text x="${(cx + ancho / 2).toFixed(1)}" y="${(y(b + r) - 4).toFixed(1)}" text-anchor="middle" font-size="9" font-weight="700" fill="${K.tinta}">${hay(x.oee) ? Math.round(x.oee * 100) + ' %' : '—'}</text>`;
        if (d.length <= 16 || i % 2 === 0) s += `<text x="${(cx + ancho / 2).toFixed(1)}" y="${h - 22}" text-anchor="middle" font-size="9" fill="${K.tinta}">${diaCorto(x.dia)}</text>`;
    });
    const ley = [[K.acento, 'Piezas buenas'], [K.alerta, 'Rechazadas']];
    ley.forEach(([c, t], i) => { s += `<rect x="${pl + i * 120}" y="${h - 11}" width="9" height="9" fill="${c}"/><text x="${pl + i * 120 + 13}" y="${h - 3}" font-size="9" fill="${K.sec}">${t}</text>`; });
    if (d.length <= 16) s += `<text x="${w - pr}" y="${h - 3}" text-anchor="end" font-size="9" fill="${K.sec}">Cifra sobre cada barra: OEE del día</text>`;
    return s + '</svg>';
}

// barras horizontales: [{ nombre, valor, hasta (opcional, para un rango), texto, color }]
function barras(lista, rotulo) {
    if (!lista.length) return '';
    const w = 700, fh = 20, ni = 190, nf = 150, pista = w - ni - nf;
    const tope = Math.max(1, ...lista.map((x) => Math.max(x.valor || 0, x.hasta || 0)));
    let s = `<svg viewBox="0 0 ${w} ${lista.length * fh + 4}" width="100%" role="img" aria-label="${esc(rotulo)}">`;
    lista.forEach((x, i) => {
        const y = i * fh + 3, a = pista * Math.max(0, x.valor || 0) / tope;
        s += `<text x="${ni - 8}" y="${y + 11}" text-anchor="end" font-size="10" fill="${K.tinta}">${esc(x.nombre)}</text><rect x="${ni}" y="${y}" width="${pista}" height="14" fill="${K.fondo}"/>`;
        if (hay(x.hasta) && x.hasta > x.valor) s += `<rect x="${ni}" y="${y}" width="${(pista * x.hasta / tope).toFixed(1)}" height="14" fill="${x.color || K.claro}" opacity="0.35"/>`;
        s += `<rect x="${ni}" y="${y}" width="${a.toFixed(1)}" height="14" fill="${x.color || K.acento}"/><text x="${w - 2}" y="${y + 11}" text-anchor="end" font-size="10" font-weight="700" fill="${K.tinta}">${esc(x.texto)}</text>`;
    });
    return s + '</svg>';
}

const CSS = (codigo, colorTitular) => `
@page { size: A4; margin: 12mm 12mm 15mm; @bottom-left { content: "${codigo} · Informe mensual de operación · Lácteos Fúquene S.A.S."; font: 7.5pt 'Segoe UI', Arial; color: ${K.sec}; }
  @bottom-right { content: "Página " counter(page) " de " counter(pages); font: 7.5pt 'Segoe UI', Arial; color: ${K.sec}; } }
* { box-sizing: border-box; -webkit-print-color-adjust: exact; print-color-adjust: exact; }
html { background: #fff; }
body { margin: 0 auto; max-width: 190mm; font: 9.2pt/1.38 'Segoe UI', Arial, sans-serif; color: ${K.tinta}; }
.cab { width: 100%; border-collapse: collapse; border: 1px solid ${K.oscuro}; margin-bottom: 8px; }
.cab > tbody > tr > td { border: 1px solid ${K.rejilla}; padding: 5px 8px; vertical-align: middle; }
.cab > tbody > tr > td.marca { background: ${K.oscuro}; color: #fff; width: 39%; border-bottom: 3px solid #00BCD4; }
.mk { border-collapse: collapse; } .mk td { border: 0; padding: 0; vertical-align: middle; } .mk td.mk-l { width: 46px; }
.marca b { font-size: 11pt; letter-spacing: .5px; white-space: nowrap; } .marca div { font-size: 7.5pt; color: #A9C4DD; letter-spacing: .6px; }
.tit { text-align: center; } .tit b { font-size: 14pt; letter-spacing: .4px; white-space: nowrap; } .tit div { color: ${K.sec}; font-size: 8.2pt; }
.meta { width: 100%; border-collapse: collapse; } .meta td { font-size: 7.8pt; padding: 3px 6px; border-bottom: 1px solid ${K.fina}; white-space: nowrap; }
.meta td:first-child { color: ${K.sec}; width: 34%; border-right: 1px solid ${K.fina}; } .meta tr:last-child td { border-bottom: 0; }
.cab.ficha { table-layout: fixed; }
.cab.ficha > tbody > tr > td { font-size: 8.2pt; padding: 3px 8px; }
.cab.ficha > tbody > tr > td.l { background: ${K.fondo}; color: ${K.sec}; font-size: 7.5pt; text-transform: uppercase; letter-spacing: .4px; }
.aviso { border: 1px solid #B7791F; background: #FFF3CD; color: #6B4A05; font-weight: 700; padding: 4px 10px; margin: 0 0 6px; font-size: 8.6pt; text-align: center; letter-spacing: .3px; }
h2 { font-size: 9pt; letter-spacing: 1px; text-transform: uppercase; margin: 8px 0 4px; padding: 3px 8px; background: ${K.oscuro}; color: #fff; break-after: avoid; }
section { break-inside: avoid; margin-bottom: 4px; } section.partible { break-inside: auto; }
.junto { break-inside: avoid; }
.sub { font-weight: 700; margin: 8px 0 3px; break-after: avoid; } .sub span { font-weight: 400; color: ${K.sec}; }
table.t { width: 100%; border-collapse: collapse; margin: 3px 0 6px; }
table.t th, table.t td { border: 1px solid ${K.rejilla}; padding: 3px 7px; font-size: 8.6pt; text-align: left; vertical-align: top; }
table.t th { background: ${K.suave}; font-size: 7.8pt; text-transform: uppercase; letter-spacing: .4px; }
table.t td.num, table.t th.num { text-align: right; font-variant-numeric: tabular-nums; }
table.t tr { break-inside: avoid; }
table.t.angosta { width: 62%; }
td.vacio { color: ${K.sec}; font-style: italic; text-align: center; }
.titular { border: 1px solid ${K.rejilla}; border-left: 5px solid ${colorTitular}; padding: 6px 10px; margin: 6px 0; background: ${K.fondo}; font-size: 10pt; }
.nota { color: ${K.sec}; font-size: 8pt; margin: 2px 0 4px; }
.alta { color: ${K.alerta}; font-weight: 700; }
ul.obs { margin: 4px 0 4px 16px; padding: 0; } ul.obs li { margin: 2px 0; }
.firmas { width: 100%; border-collapse: collapse; margin-top: 6px; table-layout: fixed; }
.firmas td { border: 1px solid ${K.rejilla}; height: 54px; vertical-align: bottom; padding: 4px 8px; font-size: 8pt; color: ${K.sec}; }
.obsman { border: 1px solid ${K.rejilla}; height: 62px; margin-top: 4px; padding: 3px 8px; font-size: 8pt; color: ${K.sec}; }
.pie { margin-top: 10px; font-size: 7.5pt; color: ${K.sec}; border-top: 1px solid ${K.rejilla}; padding-top: 4px; }
svg { display: block; margin: 2px 0 4px; }
@media print { body { padding: 0 1px; } }          /* sin esto, el borde derecho de las tablas queda cortado */
@media screen { body { padding: 18px 12px 40px; } }
`;

const LOGO = '<svg width="38" height="38" viewBox="0 0 40 40" role="img" aria-label="Lácteos Fúquene"><circle cx="20" cy="20" r="18" fill="none" stroke="#00BCD4" stroke-width="2"/><path d="M20 7.5 C20 7.5 11.5 17.5 11.5 24 a8.5 8.5 0 0 0 17 0 C28.5 17.5 20 7.5 20 7.5 Z" fill="#fff"/><path d="M16 25 a4.2 4.2 0 0 0 3.6 4.1" fill="none" stroke="#00BCD4" stroke-width="1.8" stroke-linecap="round"/></svg>';

const codigoDe = (mes) => `LF-MES-IM-${mes.replace('-', '')}`;

// Observaciones como las del reporte de turno: frases completas, cada una con sus cifras. Salen de las mismas reglas
// que las tareas de la sección 2; aquí se cuenta qué pasó y allá quién tendría que hacer qué. Devuelve texto sin escapar.
function observaciones(r, cerrado = false) {
    const o = [], v = r.producto, P = r.produccion.mes, c = r.cobertura, d = r.decisiones;
    const bloqueado = v.hoy.bloqueado;
    if (bloqueado.lotes) o.push(`${varios(bloqueado.lotes, 'lote', 'lotes')} (${varios(bloqueado.piezas, 'pieza', 'piezas')}) ${bloqueado.lotes === 1 ? 'no tiene visto bueno de Calidad y no se puede vender' : 'no tienen visto bueno de Calidad y no se pueden vender'}.`);
    if (d.espera.sin_decidir) o.push(`${varios(d.espera.sin_decidir, 'retenido del mes sigue', 'retenidos del mes siguen')} sin decisión de Calidad: es inventario detenido.`);
    if (v.vence_pronto.length) o.push(`${varios(v.vence_pronto.length, 'lote disponible vence', 'lotes disponibles vencen')} en ${v.vence_pronto_dias} días o menos: conviene despacharlo${v.vence_pronto.length === 1 ? '' : 's'} primero.`);
    const cortas = r.ordenes.filter((x) => x.cerrada && !x.anulada && x.faltan > 0);
    if (cortas.length) {
        const peor = cortas.reduce((a, b) => (b.faltan > a.faltan ? b : a));
        o.push(`${num(cortas.length)} de ${varios(r.resumen.ordenes_cerradas, 'orden cerrada', 'órdenes cerradas')} no ${cortas.length === 1 ? 'completó su meta' : 'completaron su meta'} en piezas buenas; la mayor diferencia fue la de ${peor.id}: faltaron ${num(peor.faltan)} de ${num(peor.meta)} piezas.`);
    }
    if (v.devoluciones) o.push(`En el mes hubo ${varios(v.devoluciones, 'devolución', 'devoluciones')}.`);
    if (P.paro_s) {
        const equipo = r.equipos[0];
        o.push(`La línea estuvo ${duracion(P.paro_s)} en paro` + (r.causas.sin_anotar_s ? `, de ellos ${duracion(r.causas.sin_anotar_s)} sin causa anotada` : '')
            + (equipo ? `. El equipo con más tiempo en falla fue ${equipo.equipo} (${varios(equipo.paros, 'paro', 'paros')}, ${duracion(equipo.segundos)})` : '') + '.');
    }
    const causas = r.perdidas ? r.perdidas.rechazos.causas : [];
    if (causas.length) {
        const conCausa = causas.reduce((s, x) => s + x.piezas, 0);
        o.push(`La causa principal de rechazo fue «${causas[0].causa}»: ${num(causas[0].piezas)} de ${varios(conCausa, 'pieza rechazada con causa', 'piezas rechazadas con causa')}.`);
    }
    const reponer = r.tareas.filter((x) => x.prioridad === 'alta').map((x) => /^Reponer: (.+)$/.exec(x.tarea)).filter(Boolean).map((x) => x[1]);
    if (reponer.length) o.push(`${varios(reponer.length, 'insumo está por reponer', 'insumos están por reponer')}: ${reponer.join(', ')}.`);
    if (c.largos.length) o.push(`${varios(c.largos.length, 'turno pasó', 'turnos pasaron')} de las ${hasta1(c.turno_max_h)} h.`);
    if (c.esperados !== null && c.cubiertos < c.esperados) o.push(`Llegaron ${num(c.cubiertos)} de ${varios(c.esperados, 'turno esperado', 'turnos esperados')}: ${cerrado ? 'el mes se cerró con las cifras incompletas' : 'con estas cifras todavía no se debe cerrar el mes'}.`);
    return o;
}

/* r = lo que devuelve resumenMes (completo, con las listas) · quien = { nombre, cargo } de la persona que lo pide o lo
   cierra · cierre = null si es un borrador, o { version, observacion, ensayo } si el mes se está cerrando */
function documentoMes(r, quien = {}, emitido = new Date(), cierre = null) {
    const codigo = codigoDe(r.mes);
    const revision = cierre ? String(cierre.version).padStart(2, '0') : null;
    const persona = `${quien.nombre || 'sin dato'}${quien.cargo ? ' · ' + quien.cargo : ''}`;
    const P = r.produccion.mes, c = r.cobertura, R = r.resumen, prod = r.producto, d = r.decisiones, M = r.materiales;
    const incompleto = c.esperados !== null && c.cubiertos < c.esperados;
    const colorTitular = prod.hoy.bloqueado.lotes ? K.alerta : K.acento;
    const titular = `${cierre ? 'Al cerrar había' : 'Hay'} ${hasta1(prod.hoy.disponible.kg)} kg de queso disponibles para vender (${varios(prod.hoy.disponible.lotes, 'lote liberado', 'lotes liberados')})`
        + (prod.hoy.bloqueado.lotes ? ` y ${hasta1(prod.hoy.bloqueado.kg)} kg que no se ${cierre ? 'podían' : 'pueden'} vender: ${varios(prod.hoy.bloqueado.lotes, cierre ? 'lote no tenía' : 'lote no tiene', cierre ? 'lotes no tenían' : 'lotes no tienen')} visto bueno de Calidad.` : cierre ? '; no había nada bloqueado.' : '; no hay nada bloqueado.');
    const textoCobertura = c.esperados === null ? `${varios(c.turnos, 'informe de turno', 'informes de turno')}` : `${num(c.cubiertos)} de ${num(c.esperados)} turnos esperados`;

    const avisos = [];
    if (r.simulado) avisos.push('CIFRAS SIMULADAS · no son datos de planta');
    if (cierre && cierre.ensayo) avisos.push(`CIERRE DE ENSAYO · el mes no había terminado (hasta el ${diaLargo(r.hoy)})`);
    else if (r.en_curso) avisos.push(`MES EN CURSO · hasta el ${diaLargo(r.hoy)}`);
    if (incompleto) avisos.push('DATOS INCOMPLETOS');

    const cabecera = `<table class="cab"><tbody><tr>
<td class="marca" rowspan="2"><table class="mk"><tr><td class="mk-l">${LOGO}</td><td><b>LÁCTEOS FÚQUENE S.A.S.</b><div>QUESERÍA</div></td></tr></table></td>
<td class="tit" rowspan="2"><b>INFORME MENSUAL</b><div>Quesería · ${esc(mayuscula(nombreMes(r.mes)))}</div></td>
<td style="padding:0;width:28%;"><table class="meta"><tr><td>Código</td><td><b>${codigo}</b></td></tr><tr><td>Revisión</td><td>${revision || 'Borrador'}</td></tr></table></td></tr>
<tr><td style="padding:0;"><table class="meta"><tr><td>Emitido</td><td>${esc(fechaHora(emitido))}</td></tr><tr><td>Origen</td><td>MES de la quesería</td></tr></table></td></tr></tbody></table>
<table class="cab ficha"><colgroup><col style="width:13%"><col style="width:26%"><col style="width:11%"><col style="width:21%"><col style="width:13%"><col style="width:16%"></colgroup><tbody>
<tr><td class="l">Periodo</td><td>${esc(mayuscula(nombreMes(r.mes)))}${r.en_curso ? ' · en curso' : ''}</td><td class="l">Informes</td><td>${esc(textoCobertura)}</td><td class="l">Con informe</td><td>${num(r.produccion.dias.length)}${hay(c.dias_habiles) ? ' de ' + num(c.dias_habiles) + ' hábiles' : ' con informe'}</td></tr>
<tr><td class="l">Aprobados</td><td>${num(d.turnos.aprobados)} de ${num(d.turnos.total)} turnos</td><td class="l">Pesos</td><td colspan="3">${r.perdidas ? 'estimados ' + esc(r.perdidas.como_precios) : 'no se incluyen cifras en pesos'}</td></tr>
<tr><td class="l">Estado</td><td>${cierre ? 'Mes cerrado en el MES' : 'Borrador: mes sin cerrar'}</td><td class="l">${cierre ? 'Cerrado por' : 'Emitido por'}</td><td colspan="3">${esc(persona)}</td></tr>
</tbody></table>
${avisos.length ? `<div class="aviso">${avisos.map(esc).join(' &nbsp;|&nbsp; ')}</div>` : ''}`;

    // 1 · resumen y observaciones, como en el reporte de turno
    const bloqueado = prod.hoy.bloqueado;
    const indicadores = [
        ['<b>OEE</b>', `<b>${pct(P.oee)}</b>`, 'disponibilidad × rendimiento × calidad', 'Disponible para vender', `${hasta1(R.disponible.kg)} kg · ${varios(R.disponible.lotes, 'lote', 'lotes')}`],
        ['Disponibilidad', pct(P.disponibilidad), 'en marcha ÷ tiempo programado', 'Sin visto bueno de Calidad',
            bloqueado.lotes ? `<span class="alta">${hasta1(bloqueado.kg)} kg · ${varios(bloqueado.lotes, 'lote', 'lotes')}</span>` : 'nada'],
        ['Rendimiento', pct(P.rendimiento), 'ritmo frente al ciclo ideal', 'Órdenes completas en piezas buenas',
            R.ordenes_cerradas ? `${num(R.ordenes_cumplidas)} de ${varios(R.ordenes_cerradas, 'cerrada', 'cerradas')}` : 'sin dato'],
        ['Calidad', pct(P.calidad), 'buenas ÷ procesadas', 'Piezas buenas · rechazadas',
            `${num(P.buenas)} · ${num(P.rechazadas)}${hay(P.rechazo_pct) ? ` (${num(P.rechazo_pct, 1)} %)` : ''}`],
        ['Tiempo en paro', esc(duracion(P.paro_s)), 'suma de los turnos del mes',
            ...(r.perdidas ? ['Pérdida estimada', `${millones(R.perdida.minimo)} a ${millones(R.perdida.maximo)}`] : ['Turnos aprobados', `${num(d.turnos.aprobados)} de ${num(d.turnos.total)}`])]
    ];
    const vistas = observaciones(r, !!cierre);
    const s1 = `<div class="titular">${esc(titular)}</div>
${tabla([{ t: 'Indicador', ancho: '14%' }, { t: 'Resultado', n: true, ancho: '11%' }, { t: 'Referencia', ancho: '28%' }, { t: 'Producto y negocio', ancho: '25%' }, { t: 'Resultado', n: true }], indicadores)}
${nota('El mes suma sus días y cada día suma sus turnos: nunca se promedian porcentajes.' + (P.turnos_sin_base ? ` ${varios(P.turnos_sin_base, 'turno no entra', 'turnos no entran')} en el OEE por falta de datos.` : ''))}
<div class="junto">${subtitulo('Observaciones', 'generadas por el MES, a validar por quien dirige')}
${vistas.length ? `<ul class="obs">${vistas.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>` : nota('Con las cifras del mes no sale ninguna observación.')}</div>`;

    // 2 · tareas para el negocio
    const s2 = tabla([{ t: 'Área', ancho: '15%' }, { t: 'Qué habría que hacer', ancho: '40%' }, { t: 'Con qué datos' }, { t: 'Prioridad', ancho: '10%' }],
        r.tareas.map((t) => [`<b>${esc(t.area)}</b>`, esc(t.tarea), esc(t.datos), t.prioridad === 'alta' ? '<span class="alta">Alta</span>' : 'Media']), { vacio: 'Con los datos del mes no sale ninguna tarea.' })
        + nota('Es lo que tendría que hacer el sistema de gestión (ERP). <b>El MES no ejecuta ninguna:</b> no compra, no vende ni lleva la contabilidad.');

    // 3 · producto
    const delMes = GRUPOS.map(([id, nombre, color]) => ({ id, nombre, color, ...prod.del_mes[id] }));
    const s3 = `${subtitulo(cierre ? 'Lo empacado en el mes, como estaba al cerrar' : 'Lo empacado en el mes, como está hoy', 'piezas')}
${barraRepartida(delMes.map((g) => ({ nombre: g.nombre, valor: g.piezas || 0, color: g.color })), 'las piezas empacadas en el mes')}
${tabla([{ t: 'Situación' }, { t: 'Lotes', n: true }, { t: 'Piezas', n: true }, { t: 'Kilos', n: true }],
        delMes.map((g) => [esc(g.nombre), num(g.lotes), num(g.piezas), hasta1(g.kg)]).concat([['<b>Total del mes</b>', `<b>${num(prod.del_mes.total.lotes)}</b>`, `<b>${num(prod.del_mes.total.piezas)}</b>`, `<b>${hasta1(prod.del_mes.total.kg)}</b>`]]))}
${nota(esc(prod.despachos.n ? `En el mes salieron ${varios(prod.despachos.piezas, 'pieza', 'piezas')} en ${varios(prod.despachos.n, 'despacho', 'despachos')} a ${varios(prod.despachos.clientes, 'cliente', 'clientes')}.` : 'No hay despachos anotados este mes.') + (prod.devoluciones ? ' ' + esc(varios(prod.devoluciones, 'devolución.', 'devoluciones.')) : ''))}
<div class="junto">${subtitulo('Despachar primero', `lo disponible que vence en ${prod.vence_pronto_dias} días o menos`)}
${tabla([{ t: 'Lote' }, { t: 'Producto' }, { t: 'Vence' }, { t: 'Quedan', n: true }, { t: 'Cámara' }], prod.vence_pronto.slice(0, 12).map((x) => [esc(x.id), esc(x.producto), esc(diaLargo(x.vence)), num(x.quedan), esc(x.camara || 'sin anotar')]), { vacio: 'Nada de lo disponible vence en ese plazo.' })}
${prod.vence_pronto.length > 12 ? nota(`Se listan 12 de ${prod.vence_pronto.length}.`) : ''}</div>`;

    // 4 · órdenes: primero las que no cumplieron
    const peso = (o) => (o.cerrada && !o.anulada && o.faltan > 0 ? 0 : !o.cerrada ? 1 : o.anulada ? 3 : 2);
    const ordenes = [...r.ordenes].sort((a, b) => peso(a) - peso(b) || String(a.id).localeCompare(String(b.id)));
    const incompletas = r.ordenes.filter((o) => o.cerrada && !o.anulada && o.faltan > 0).length;
    const abiertas = r.ordenes.filter((o) => !o.cerrada).length, anuladas = r.ordenes.filter((o) => o.anulada).length;
    const s4 = `${nota(esc(`${varios(r.ordenes.length, 'orden', 'órdenes')} en el mes: ${varios(R.ordenes_cumplidas, 'completa', 'completas')} de ${varios(R.ordenes_cerradas, 'cerrada', 'cerradas')}, ${num(incompletas)} con faltantes, ${varios(abiertas, 'abierta', 'abiertas')} y ${varios(anuladas, 'retirada o reemplazada', 'retiradas o reemplazadas')}.`))}
${tabla([{ t: 'Orden', ancho: '26%' }, { t: 'Producto' }, { t: 'Meta', n: true }, { t: 'Buenas', n: true }, { t: 'Faltaron', n: true }, { t: 'A tiempo' }, { t: 'Cómo quedó' }],
        ordenes.slice(0, MAX_ORDENES).map((o) => [esc(o.id), esc(o.producto || 'sin dato'), num(o.meta), num(o.buenas), o.cerrada && !o.anulada ? (o.faltan > 0 ? `<span class="alta">${num(o.faltan)}</span>` : num(o.faltan)) : '—',
            o.a_tiempo === true ? 'Sí' : o.a_tiempo === false ? 'No' : 'sin dato', esc(ESTADO_ORDEN[o.estado] || o.estado || 'sin dato')]), { vacio: 'Los informes del mes no traen órdenes.' })}
${nota((r.ordenes.length > MAX_ORDENES ? `Se listan ${MAX_ORDENES} de ${r.ordenes.length}, primero las que no cumplieron; todas van en el archivo de órdenes para el ERP. ` : '') + 'El cumplimiento se mide con las piezas <b>buenas</b>, que son las que sirven al cliente. En los registros del SCADA anteriores al 28 de noviembre de 2026, una orden podía darse por completa contando también las rechazadas.')}`;

    // 5 · plata
    let s5;
    if (!r.perdidas) s5 = nota('Las cifras en pesos no se incluyen: el cargo de quien emitió este documento no las ve.');
    else {
        const q = r.perdidas, sp = q.sobrepeso;
        const partes = [
            { nombre: 'Piezas rechazadas', valor: q.rechazos.valor, texto: pesos(q.rechazos.valor), color: K.alerta },
            { nombre: 'Sobrepeso regalado', valor: sp ? sp.minimo : 0, hasta: sp ? sp.maximo : null, texto: sp ? `${millones(sp.minimo)} a ${millones(sp.maximo)}` : 'sin dato', color: K.acento },
            { nombre: 'Destruido u otro destino', valor: q.desviado.valor, texto: pesos(q.desviado.valor), color: K.sec },
            { nombre: 'Leche rechazada', valor: q.leche_rechazada, texto: pesos(q.leche_rechazada), color: K.gris }
        ];
        const causas = q.rechazos.causas, totalCausas = causas.reduce((s, x) => s + x.piezas, 0);
        s5 = `${barras(partes, 'Pérdida estimada por concepto, en pesos')}
${tabla([{ t: 'Concepto' }, { t: 'Detalle' }, { t: 'Mínimo', n: true }, { t: 'Máximo', n: true }], [
            ['Piezas rechazadas', esc(varios(q.rechazos.piezas, 'pieza', 'piezas') + (q.rechazos.piezas_sin_precio ? ` · ${num(q.rechazos.piezas_sin_precio)} sin producto conocido, sin valorar` : '')), pesos(q.rechazos.valor), pesos(q.rechazos.valor)],
            ['Queso regalado por sobrepeso', sp ? 'es un rango: no hay peso pieza por pieza' : 'sin datos de peso suficientes', sp ? pesos(sp.minimo) : 'sin dato', sp ? pesos(sp.maximo) : 'sin dato'],
            ['Lotes destruidos o a otro destino', esc(varios(q.desviado.lotes, 'lote', 'lotes')), pesos(q.desviado.valor), pesos(q.desviado.valor)],
            ['Leche rechazada al recibirla', '—', pesos(q.leche_rechazada), pesos(q.leche_rechazada)],
            ['Menos lo recuperado', q.recuperado.sin_dato ? esc(varios(q.recuperado.sin_dato, 'destino no dice cuánto', 'destinos no dicen cuánto')) : '—', '− ' + pesos(q.recuperado.valor), '− ' + pesos(q.recuperado.valor)],
            ['<b>Total estimado</b>', q.total.sin_sobrepeso ? 'sin el sobrepeso' : '', `<b>${pesos(q.total.minimo)}</b>`, `<b>${pesos(q.total.maximo)}</b>`]])}
<div class="junto">${tabla([{ t: 'Causa de rechazo' }, { t: 'Piezas', n: true }, { t: '%', n: true }], causas.map((x) => [esc(x.causa), num(x.piezas), num(100 * x.piezas / totalCausas) + ' %']), { vacio: 'Sin rechazos con causa.', clase: 'angosta' })}</div>
${nota(`Estimación de gestión <b>${esc(q.como_precios)}</b>, los que regían cuando pasó cada cosa. El costo contable lo lleva el ERP. Los ${esc(duracion(P.paro_s))} de paro no se valoran en pesos: solo cuestan si había quien comprara lo que no se hizo.`)}`;
    }

    // 6 · operación
    const dt = r.produccion.dia_tipico;
    const totalCausasParo = r.causas.primeras.length ? Math.max(...r.causas.primeras.map((x) => x.segundos)) : 0;
    const s6 = `<div class="junto">${subtitulo('Producción por día')}${graficaDias(r.produccion.dias)}
${dt ? nota(esc(`Un día típico (promedio de ${dt.dias} días con informe): ${num(Math.round(dt.buenas || 0))} piezas buenas, ${num(Math.round(dt.rechazadas || 0))} rechazadas y ${duracion(dt.paro_s)} de paro.` + (r.produccion.mejor ? ` Mejor día: ${diaCorto(r.produccion.mejor.dia)} (OEE ${pct(r.produccion.mejor.oee)}); el más flojo: ${diaCorto(r.produccion.peor.dia)} (${pct(r.produccion.peor.oee)}).` : ''))) : ''}</div>
<div class="junto">${subtitulo('Causas de paro anotadas', 'las tres que más tiempo quitaron')}
${totalCausasParo ? barras(r.causas.primeras.map((x) => ({ nombre: x.causa, valor: x.segundos, texto: duracion(x.segundos), color: K.sec })), 'Tiempo de paro por causa') : nota('Nadie ha anotado causas de paro este mes.')}
${r.causas.sin_anotar_s ? nota(`<span class="alta">Sin causa anotada: ${esc(duracion(r.causas.sin_anotar_s))}.</span>`) : ''}</div>
<div class="junto">${tabla([{ t: 'Equipo con fallas' }, { t: 'Paros por falla', n: true }, { t: 'Tiempo', n: true }], r.equipos.slice(0, 5).map((e) => [esc(e.equipo), num(e.paros), esc(duracion(e.segundos))]), { vacio: 'Ningún paro por falla en el mes.', clase: 'angosta' })}</div>`;

    // 7 · materia prima
    const L = M.leche;
    const s7 = `${tabla([{ t: 'Leche' }, { t: 'Cantidad', n: true }, { t: 'Suero' }, { t: 'Cantidad', n: true }], [
        ['Recibida', hay(L.litros) ? num(L.litros) + ' L' : 'sin anotar en el MES', 'Grasa que se fue en el suero', hay(M.suero.grasa_kg) ? hasta1(M.suero.grasa_kg) + ' kg' : 'sin dato'],
        ['Rechazada al recibirla', num(L.litros_rechazados) + ' L', 'Proteína que se fue en el suero', hay(M.suero.proteina_kg) ? hasta1(M.suero.proteina_kg) + ' kg' : 'sin dato'],
        ['Usada en lotes de tina', hay(L.usados_en_tina) ? num(L.usados_en_tina) + ' L' : 'sin dato', r.perdidas ? 'Valor estimado de la leche recibida' : '', r.perdidas ? pesos(r.perdidas.leche_recibida_valor) : '']])}
<div class="junto">${subtitulo('Rendimiento por queso', 'solo las tinas que tienen sus dos datos')}
${tabla([{ t: 'Queso' }, { t: 'Tinas', n: true }, { t: 'Leche (L)', n: true }, { t: 'Queso (kg)', n: true }, { t: 'kg por 100 L', n: true }], M.rendimiento.map((x) => [esc(x.nombre) + (x.sin_dato ? ` <span class="nota">(${x.sin_dato} sin kilos)</span>` : ''), num(x.tinas), num(x.litros), hasta1(x.kg), hasta1(x.por_100_l)]), { vacio: 'No hay lotes de tina anotados este mes.' })}</div>
<div class="junto">${subtitulo('Insumos: para cuántos días de producción alcanzan', 'al ritmo del mes')}
${tabla([{ t: 'Insumo' }, { t: 'Consumido', n: true }, { t: 'Queda hoy', n: true }, { t: 'Alcanza para', n: true }], M.insumos.map((x) => [esc(x.nombre), x.consumido === null ? 'sin dato' : `${hasta1(x.consumido)} ${esc(x.medida)}`, `${hasta1(x.queda)} ${esc(x.medida)}`, x.alcanza_dias === null ? 'sin dato' : x.queda > 0 ? hasta1(x.alcanza_dias) + ' días' : 'no queda anotado']), { vacio: 'No hay consumos de insumos anotados este mes.' })}</div>`;

    // 8 · decisiones
    const ra = d.retenciones_automaticas;
    const s8 = `${tabla([{ t: 'Por qué retuvo el MES' }, { t: 'Lotes o partidas', n: true }], ra.reglas.map((x) => [esc(x.nombre), num(x.lotes)]), { vacio: 'El MES no retuvo nada este mes.', clase: 'angosta' })}
${tabla([{ t: 'Seguimiento' }, { t: 'Resultado' }], [
        ['Retenciones automáticas', esc(`${num(ra.decisiones)}${ra.unidades ? ` (en ${varios(ra.unidades, 'lote o partida', 'lotes o partidas')})` : ''}`)],
        ['Decisiones de Calidad', esc(d.calidad.length ? d.calidad.map((x) => `${x.nombre}: ${x.n}`).join(' · ') : 'ninguna este mes')],
        ['Retenidos del mes', esc(`${d.espera.retenidos}; con decisión ${d.espera.decididos}, sin decidir ${d.espera.sin_decidir}` + (d.espera.horas_mediana !== null ? ` · la mitad esperó ${horas(d.espera.horas_mediana)} o menos (el que más, ${horas(d.espera.horas_maxima)})` : ''))],
        ['Turnos aprobados', esc(`${d.turnos.aprobados} de ${d.turnos.total}` + (d.turnos.horas_mediana !== null ? ` · la mitad, en ${horas(d.turnos.horas_mediana)} o menos desde el cierre` : ''))],
        [esc(`Paros de más de ${hasta1(d.paros.minimo_min)} min con causa`), esc(`${d.paros.con_causa} de ${d.paros.largos}`)],
        ['Acciones de la reunión', esc(`${d.acciones.creadas} creadas, ${d.acciones.hechas} hechas, ${d.acciones.vencidas} vencidas`)],
        ['Avisos atendidos', esc(`${d.avisos.atendidos} de ${d.avisos.enviados}`)],
        ['Datos corregidos', num(d.correcciones)],
        ['Lotes lentos con explicación anotada', num(d.explicaciones)]])}`;

    // 9 · qué tan completo está
    const limites = [`Informes de turno: ${textoCobertura}${hay(c.dias_sin_informe) && c.dias_sin_informe ? `; ${varios(c.dias_sin_informe, 'día hábil sin ningún informe', 'días hábiles sin ningún informe')}` : ''}.`,
        c.provisionales ? `${varios(c.provisionales, 'cierre provisional', 'cierres provisionales')} (falta el responsable o los trabajadores).` : null,
        c.sin_aprobar ? `${varios(c.sin_aprobar, 'turno sin aprobar', 'turnos sin aprobar')} por el jefe de quesería.` : null,
        c.largos.length ? `${varios(c.largos.length, 'turno pasó', 'turnos pasaron')} de las ${hasta1(c.turno_max_h)} h.` : null,
        c.ensayo ? `${varios(c.ensayo, 'informe de ensayo no entra', 'informes de ensayo no entran')} en ninguna cifra.` : null,
        cierre ? '«Como está hoy» quiere decir al momento del cierre: este documento quedó guardado y no cambia, aunque después cambie la operación.'
            : '«Como está hoy» quiere decir al momento de emitir este documento: una decisión posterior de Calidad cambia esas cifras.',
        'No se incluyen costos de mano de obra ni de energía, y el MES no tiene el sistema de gestión (ERP) conectado.'].filter(Boolean);
    const s9 = `<ul class="obs">${limites.map((x) => `<li>${esc(x)}</li>`).join('')}</ul>`;

    const delCierre = !cierre ? '' : `<ul class="obs"><li>Cerrado en el MES por ${esc(persona)} el ${esc(fechaHora(emitido))}.</li>
<li>${cierre.observacion ? `Observación del cierre: «${esc(cierre.observacion)}»` : 'Se cerró sin observaciones.'}</li>
${cierre.version > 1 ? `<li>Reemplaza a la revisión ${esc(String(cierre.version - 1).padStart(2, '0'))}, que se conserva en el MES.</li>` : ''}</ul>`;
    const s10 = `${delCierre}<div class="obsman">Observaciones de quien revisa:</div>
<table class="firmas"><tr><td>Elaborado por<br><b style="color:${K.tinta};">MES (automático)</b></td><td>Jefe de quesería<br>(nombre y firma)</td><td>Calidad<br>(nombre y firma)</td><td>Gerencia<br>(nombre y firma)</td></tr></table>`;

    return `<!doctype html><html lang="es"><head><meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'; img-src data:">
<title>${codigo} · Informe mensual de operación</title><style>${CSS(`${codigo} · ${revision ? 'Rev. ' + revision : 'BORRADOR'}`, colorTitular)}</style></head><body>
${cabecera}
${seccion(1, 'Resumen y observaciones del mes', s1, { partible: true })}
${seccion(2, 'Lo que el negocio tendría que hacer', s2, { partible: true })}
${seccion(3, 'Producto y disponibilidad para la venta', s3, { partible: true })}
${seccion(4, 'Cumplimiento de órdenes', s4, { partible: true })}
${seccion(5, 'Pérdidas estimadas', s5)}
${seccion(6, 'Producción por día y paros', s6, { partible: true })}
${seccion(7, 'Materia prima y rendimiento', s7, { partible: true })}
${seccion(8, 'Decisiones que se tomaron con los datos', s8)}
${seccion(9, 'Qué tan completo está este informe', s9)}
${seccion(10, 'Validación', s10)}
<div class="pie">Informe generado automáticamente por el MES de la quesería · ${esc(mayuscula(nombreMes(r.mes)))} · cifras calculadas el ${esc(fechaHora(r.generado))}.</div>
</body></html>`;
}

module.exports = { documentoMes, codigoDe };
