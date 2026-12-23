// Un SCADA DE MENTIRA para las pruebas: ejecuta las funciones DE VERDAD del SCADA (solo las lee) con un Node-RED
// simulado. No usa el broker del SCADA, no toca el SCADA abierto y no escribe en su carpeta. Sirve para comprobar que
// lo que arma el MES es lo que el SCADA espera. Su carpeta la busca src/donde_scada.js (o la dice SCADA_DIR).
'use strict';
const fs = require('fs');
const path = require('path');

const SCADA = require('../src/donde_scada').dondeEstaElScada().carpeta;
const HAY_SCADA = fs.existsSync(path.join(SCADA, 'tools', 'funciones', '60_recibir_orden.js'));
const SIN_SCADA = HAY_SCADA ? false : 'no está la carpeta del SCADA (SCADA_DIR)';

const aplanar = (x) => (Array.isArray(x) ? x.flatMap(aplanar) : (x ? [x] : []));
// lo que sale hacia el MES: los mensajes con tópico apm/mes/… de la primera salida de una función
const haciaElMes = (salida) => aplanar(Array.isArray(salida) ? salida[0] : salida).filter((m) => typeof m.topic === 'string' && m.topic.startsWith('apm/mes/'));
const comandos = (salida) => aplanar(salida).filter((m) => m.payload && m.payload.sis && m.payload.cmd).map((m) => `${m.payload.cmd} ${m.payload.sis}`);

function scadaDeMentira({ inicio = Date.now(), relojReal = false } = {}) {
    let T = inicio;
    const ahora = () => (relojReal ? Date.now() : T);
    class Reloj extends Date {
        constructor(...a) { if (a.length) super(...a); else super(ahora()); }
        static now() { return ahora(); }
    }
    const mem = new Map();
    const global = { get: (k) => mem.get(k), set: (k, v) => { mem.set(k, v); } };
    const node = { status() { }, warn() { }, error() { } };
    const compiladas = new Map();
    const correr = (f, msg) => {
        if (!compiladas.has(f)) compiladas.set(f, new Function('msg', 'global', 'node', 'Date', fs.readFileSync(path.join(SCADA, 'tools', 'funciones', f + '.js'), 'utf8')));
        return compiladas.get(f)(msg, global, node, Reloj);
    };
    correr('00_inicializar_init', {});
    const scada = () => global.get('scada');
    const equipos = (estado) => { for (const s of ['nx', 'abb']) Object.assign(scada()[s], { estado, online: true, ultimo: ahora() }); };
    equipos('DETENIDO');

    // como el nodo «mqtt in» del SCADA: un JSON se entrega como objeto; un mensaje vacío, como texto vacío
    const cargaDe = (texto) => { try { return JSON.parse(texto); } catch { return texto; } };
    const entradas = {
        'apm/mes/orden': (p) => correr('60_recibir_orden', { topic: 'apm/mes/orden', payload: p }),
        'apm/mes/paro': (p) => correr('60_paros_programados', { topic: 'apm/mes/paro', payload: p }),
        'apm/mes/solicitud': (p) => correr('60_recibir_solicitud', { topic: 'apm/mes/solicitud', payload: p })
    };
    return {
        correr, scada, equipos, ahora,
        avanzar: (s) => { T += s * 1000; },
        // entrega lo que el MES publicó y devuelve lo que el SCADA le contesta
        recibir(topico, texto) {
            if (!entradas[topico]) return { respuestas: [], comandos: [] };
            const salida = entradas[topico](cargaDe(texto));
            return { respuestas: haciaElMes(salida), comandos: comandos(salida) };
        },
        // la decisión del operador en la franja del panel
        operador(id, decision) {
            const salida = correr('60_responder_solicitud', { payload: { id, decision } });
            return { respuestas: haciaElMes(salida), comandos: comandos(salida && salida[3]) };
        },
        activarAutomatico: () => correr('60_modo_automatico', { topic: 'auto', payload: { de: 'auto', decision: 'activar' } }),
        // lo que el SCADA hace cada segundo
        segundo(estadoEquipos) {
            if (!relojReal) T += 1000;
            if (estadoEquipos) equipos(estadoEquipos);
            const paros = correr('60_paros_programados', { topic: 'tick' });
            const cola = correr('60_cola_ordenes', { topic: 'tick' });
            const vencida = correr('60_vencer_solicitud', { topic: 'tick' });
            const auto = correr('60_modo_automatico', { topic: 'tick' });
            return { respuestas: [...haciaElMes(paros), ...haciaElMes(cola), ...haciaElMes(vencida)], comandos: comandos(auto && auto[0]) };
        }
    };
}

module.exports = { scadaDeMentira, SIN_SCADA, SCADA, comandos };
