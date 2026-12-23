// ¿Qué pasa DE VERDAD con cada orden que el MES le manda al SCADA?
// Carga las funciones del SCADA (solo lectura) y las ejecuta con un Node-RED simulado: no usa el broker,
// no toca el SCADA abierto y no escribe en su carpeta. Sirve de evidencia y para repetirlo cuando el SCADA cambie.
//   node pruebas/verificar_ordenes_scada.js
//   SCADA_DIR=ruta\al\P3_SCADA  si no la encuentra solo (ver src/donde_scada.js)
'use strict';
const fs = require('fs');
const path = require('path');

const { carpeta: SCADA, encontrada, porque } = require('../src/donde_scada').dondeEstaElScada();
if (!encontrada) { console.error('No encuentro el SCADA: ' + porque); process.exit(1); }
const leer = (f) => fs.readFileSync(path.join(SCADA, 'tools', 'funciones', f + '.js'), 'utf8');

function banco() {
    let T = Date.parse('2026-11-30T13:00:00Z');
    class Reloj extends Date {
        constructor(...a) { if (a.length) super(...a); else super(T); }
        static now() { return T; }
    }
    const mem = new Map();
    const global = { get: (k) => mem.get(k), set: (k, v) => { mem.set(k, v); } };
    const node = { status() {}, warn() {}, error() {} };
    const correr = (f, msg) => new Function('msg', 'global', 'node', 'Date', leer(f))(msg, global, node, Reloj);
    correr('00_inicializar_init', {});
    const scada = () => global.get('scada');
    const equipos = (estado) => {
        for (const s of ['nx', 'abb']) Object.assign(scada()[s], { estado, online: true, ultimo: T });
    };
    equipos('DETENIDO');
    return { correr, scada, global, equipos, ahora: () => T, avanzar: (s) => { T += s * 1000; }, iso: (s = 0) => new Date(T + s * 1000).toISOString() };
}

// Todos los mensajes que salen de una función, aplanados
const aplanar = (x) => Array.isArray(x) ? x.flatMap(aplanar) : (x ? [x] : []);
const comandos = (salida) => aplanar(salida).filter(m => m.payload && m.payload.sis && m.payload.cmd).map(m => `${m.payload.cmd} ${m.payload.sis}`);
const topicos = (salida) => aplanar(salida).filter(m => m.topic).map(m => m.topic);

const orden = (b, extra) => Object.assign({ id: 'OP-PRUEBA-1', linea: 'E16', lotes: ['B-Q1-901'], producto_id: 'Q1' }, extra);
const activarAuto = (b) => b.correr('60_modo_automatico', { topic: 'auto', payload: { de: 'auto', decision: 'activar' } });
const tictac = (b, segundos, estado = 'DETENIDO') => {
    const salidas = [];
    for (let i = 0; i < segundos; i++) { b.avanzar(1); b.equipos(estado); salidas.push(...comandos(b.correr('60_modo_automatico', { topic: 'tick' }))); }
    return salidas;
};

const resultados = [];
function caso(id, titulo, f) {
    const b = banco();
    const r = f(b);
    resultados.push({ id, titulo, confirmado: !!r.confirmado, observado: r.observado });
}

caso('H1', 'El modo automático arranca sin esperar la hora de inicio de la orden', (b) => {
    activarAuto(b);
    b.correr('60_recibir_orden', { payload: orden(b, { inicio: b.iso(120), fin: b.iso(8 * 3600) }) });
    const antes = tictac(b, 110);            // todavía no es la hora
    const despues = tictac(b, 60);           // pasó la hora y la cuenta de 30 s: DEBE arrancar, si no la prueba no vale
    if (!antes.includes('START nx') && !despues.includes('START nx')) throw new Error('H1: no arranca ni a su hora; la prueba no sirve');
    return { confirmado: antes.includes('START nx'), observado: `antes de la hora: ${antes.join(', ') || 'nada'} · llegada la hora: ${despues.join(', ') || 'nada'}` };
});

caso('H2', 'Retirar la orden desde el MES no detiene la línea', (b) => {
    b.correr('60_recibir_orden', { payload: orden(b) });
    b.equipos('EN_MARCHA');
    const s = b.correr('60_recibir_orden', { payload: '' });
    return { confirmado: b.scada().orden === null && comandos(s).length === 0, observado: `orden vigente: ${b.scada().orden}; comandos a equipos: ${comandos(s).length}` };
});

caso('H3', 'Un paro programado del MES no detiene equipos', (b) => {
    b.equipos('EN_MARCHA');
    const s = b.correr('60_paros_programados', { topic: 'apm/mes/paro', payload: { id: 'PP-1', tipo: 'CIP', duracion_min: 30 } });
    return { confirmado: !!b.scada().paroProg && comandos(s).length === 0, observado: `paro en curso: ${!!b.scada().paroProg}; comandos a equipos: ${comandos(s).length}; responde en ${topicos(s).join(', ')}` };
});

caso('H4', 'Al aceptar un PARO, el MES recibe ACEPTADA antes de saber si los equipos pararon', (b) => {
    b.equipos('EN_MARCHA');
    b.correr('60_recibir_solicitud', { payload: { id: 'SOL-1', accion: 'PARO', motivo: 'calidad' } });
    const s = b.correr('60_responder_solicitud', { payload: { id: 'SOL-1', decision: 'aceptar' } });
    const resp = aplanar(s).find(m => m.topic === 'apm/mes/solicitud/resp');
    const sigue = b.scada().nx.estado;
    return { confirmado: !!resp && resp.payload.respuesta === 'ACEPTADA' && sigue === 'EN_MARCHA',
             observado: `respuesta ${resp && resp.payload.respuesta} con la línea todavía ${sigue}; órdenes STOP generadas: ${comandos(s).join(', ')}` };
});

caso('H5', 'Un STOP del SCADA sí sale hacia P1 y P2 (lo que ya funciona)', (b) => {
    b.equipos('EN_MARCHA');
    const t = ['nx', 'abb'].flatMap(sis => aplanar(b.correr('30_emitir_comando', { payload: { sis, cmd: 'STOP' } })[0]).map(m => `${m.topic}=${typeof m.payload === 'string' ? m.payload : m.payload.cmd}`));
    return { confirmado: t.includes('integramotion5/linea/cmd=stop') && t.includes('apm/abb/cmd=STOP'), observado: t.join(' · ') };
});

caso('H6', 'No hay retención: después de un paro por calidad, otra orden vuelve a arrancar la línea sola', (b) => {
    activarAuto(b);
    b.equipos('EN_MARCHA');
    b.correr('60_recibir_solicitud', { payload: { id: 'SOL-1', accion: 'PARO', motivo: 'materia prima en revisión de calidad' } });
    b.correr('60_responder_solicitud', { payload: { id: 'SOL-1', decision: 'aceptar' } });
    b.equipos('DETENIDO');
    b.correr('60_recibir_orden', { payload: orden(b, { id: 'OP-PRUEBA-2' }) });
    const c = tictac(b, 35);
    return { confirmado: c.includes('START nx'), observado: `tras el paro por calidad llega otra orden y emite: ${c.join(', ') || 'nada'}` };
});

caso('H7', 'El peso mínimo de la orden no se envía a la inspección de P1', (b) => {
    b.scada().insp.minimoP1 = 495;
    const s = b.correr('60_recibir_orden', { payload: orden(b, { peso_minimo_g: 500 }) });
    const ack = aplanar(s).find(m => m.topic === 'apm/mes/orden/estado');
    const haciaP1 = topicos(s).filter(t => !t.startsWith('apm/mes/'));
    return { confirmado: haciaP1.length === 0 && ack.payload.estado === 'ACEPTADA_CON_AVISO', observado: `acuse ${ack.payload.estado}; mensajes fuera de apm/mes/: ${haciaP1.length}` };
});

caso('H8', 'Una orden (receta, producto, tina, lotes) no genera ningún mensaje hacia P1 ni P2', (b) => {
    const s = b.correr('60_recibir_orden', { payload: orden(b, { producto_id: 'Q2', receta: 'RM-Q2-v3', tina: 'TQ-302' }) });
    const fuera = topicos(s).filter(t => !t.startsWith('apm/mes/'));
    return { confirmado: fuera.length === 0 && comandos(s).length === 0, observado: `mensajes: ${topicos(s).join(', ')}; comandos a equipos: ${comandos(s).length}` };
});

caso('H9', 'Con otra orden en cola de OTRO producto, la línea sigue sin parar', (b) => {
    activarAuto(b);
    b.correr('60_recibir_orden', { payload: orden(b, { id: 'OP-Q1', producto_id: 'Q1' }) });
    b.equipos('EN_MARCHA');
    b.correr('60_recibir_orden', { payload: orden(b, { id: 'OP-Q2', producto_id: 'Q2', lotes: ['B-Q2-901'], cola: true }) });
    Object.assign(b.scada().orden, { tInicioReal: b.ahora(), cumplidaTs: b.ahora() });   // la vigente ya cumplió su meta
    const decisiones = [];
    for (let i = 0; i < 35; i++) {
        b.avanzar(1); b.equipos('EN_MARCHA');
        const s = b.correr('60_modo_automatico', { topic: 'tick' });
        decisiones.push(...aplanar(s && s[3]).map(m => m.payload.decision));
    }
    if (!decisiones.length) throw new Error('H9: no hubo decisión de cierre; la prueba no sirve');
    return { confirmado: !decisiones.includes('cerrar_parar'), observado: `decisión al cumplirse Q1 con Q2 en cola: ${decisiones.join(', ')}` };
});

// H5 describe algo que debe funcionar; los demás, problemas que se espera ver desaparecer
const FUNCIONA = new Set(['H5']);
let pendientes = 0;
for (const r of resultados.sort((a, b) => a.id.localeCompare(b.id))) {
    const bien = FUNCIONA.has(r.id) ? r.confirmado : !r.confirmado;
    if (!bien) pendientes++;
    const marca = FUNCIONA.has(r.id) ? (bien ? 'FUNCIONA ' : 'SE DAÑÓ  ') : (bien ? 'CORREGIDO' : 'PENDIENTE');
    console.log(`${marca}  ${r.id}  ${r.titulo}
             ${r.observado}`);
}
console.log(`
${pendientes} pendiente(s) de ${resultados.length} comprobaciones contra ${SCADA}`);
console.log('Antes de dar algo por CORREGIDO, mirar qué cambió en el SCADA: una prueba también puede dejar de reproducir el problema.');
