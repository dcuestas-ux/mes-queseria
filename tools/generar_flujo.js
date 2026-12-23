// Arma node-red/flows.json a partir de tools/plantillas y tools/funciones. El flujo NO se edita a mano:
//   node tools/generar_flujo.js
'use strict';
const fs = require('fs');
const path = require('path');

const leer = (...p) => fs.readFileSync(path.join(__dirname, ...p), 'utf8').replace(/\r\n/g, '\n');

function construir() {
    const nodos = [];
    const add = (n) => { nodos.push(n); return n.id; };
    const PESTANA = 'mes.tab.calidad';
    add({ id: PESTANA, type: 'tab', label: '10 · Calidad', info: 'Generado con tools/generar_flujo.js: no editar aquí.' });
    // acceptsClientConfig DEBE incluir ui-template: sin eso el panel manda cada respuesta a TODOS los navegadores
    // y además la guarda para el siguiente que abra la página (comprobado en el código del panel 1.30.2).
    add({ id: 'mes.ui.base', type: 'ui-base', name: 'Lácteos Fúquene · MES', path: '/dashboard', appIcon: '',
        includeClientData: true, acceptsClientConfig: ['ui-notification', 'ui-control', 'ui-template'],
        showPathInSidebar: false, headerContent: 'page', navigationStyle: 'temporary', titleBarStyle: 'hidden',
        showReconnectNotification: true, notificationDisplayTime: 1, showDisconnectNotification: true, allowInstall: false });
    add({ id: 'mes.ui.tema', type: 'ui-theme', name: 'Lácteos Fúquene · claro',
        colors: { surface: '#FFFFFF', primary: '#00597D', bgPage: '#D9DFE6', groupBg: '#D9DFE6', groupOutline: '#D9DFE6' },
        sizes: { density: 'compact', pagePadding: '8px', groupGap: '8px', groupBorderRadius: '0px', widgetGap: '6px' } });
    add({ id: 'mes.ui.calidad', type: 'ui-page', name: 'Lácteos Fúquene · Calidad', ui: 'mes.ui.base', path: '/calidad',
        icon: 'scale-balance', layout: 'grid', theme: 'mes.ui.tema',
        breakpoints: [{ name: 'Default', px: 0, cols: 3 }, { name: 'Tablet', px: 576, cols: 6 },
            { name: 'Small Desktop', px: 768, cols: 9 }, { name: 'Desktop', px: 1024, cols: 12 }],
        order: 1, className: '', visible: 'true', disabled: 'false' });
    add({ id: 'mes.g.calidad', type: 'ui-group', name: 'Calidad de lotes', page: 'mes.ui.calidad', width: 12, height: 1,
        order: 1, showTitle: false, className: '', visible: 'true', disabled: 'false', groupType: 'default' });
    add({ id: 'mes.calidad.pantalla', type: 'ui-template', z: PESTANA, group: 'mes.g.calidad', page: '', ui: '',
        name: 'Pantalla de calidad', order: 1, width: 12, height: 1, head: '', format: leer('plantillas', 'calidad.vue'),
        storeOutMessages: false, passthru: false, resendOnRefresh: false, templateScope: 'local', className: '',
        x: 220, y: 120, wires: [['mes.calidad.atender']] });
    add({ id: 'mes.calidad.atender', type: 'function', z: PESTANA, name: 'Atender pantalla de calidad',
        func: leer('funciones', 'atender_calidad.js'), outputs: 1, timeout: 0, noerr: 0, initialize: '', finalize: '', libs: [],
        x: 520, y: 120, wires: [['mes.calidad.pantalla']] });

    // ── Conexión con el SCADA ──
    // El MES escucha, acusa recibo y manda los pedidos que una persona envía. Cada nodo que publica tiene su tópico
    // FIJO (manda sobre el del mensaje) y nunca retiene. Sin mensajes de nacimiento, despedida o testamento. No se
    // conecta solo: la dirección, el nombre y el tipo de sesión los manda el MES al arrancar (node-red/settings.js).
    const ENLACE = 'mes.tab.scada';
    add({ id: ENLACE, type: 'tab', label: '20 · Conexión con el SCADA', info: 'El MES escucha, acusa recibo de los turnos y manda los pedidos que una persona envía.' });
    add({ id: 'mes.mqtt.broker', type: 'mqtt-broker', name: 'Broker del SCADA', broker: '127.0.0.1', port: '1883', clientid: '',
        autoConnect: false, usetls: false, protocolVersion: '4', keepalive: '30', cleansession: true, autoUnsubscribe: false,
        birthTopic: '', birthQos: '0', birthRetain: 'false', birthPayload: '', birthMsg: {},
        closeTopic: '', closeQos: '0', closeRetain: 'false', closePayload: '', closeMsg: {},
        willTopic: '', willQos: '0', willRetain: 'false', willPayload: '', willMsg: {}, userProps: '', sessionExpiry: '' });
    add({ id: 'mes.scada.arrancar', type: 'inject', z: ENLACE, name: 'Al arrancar', props: [{ p: 'payload' }], repeat: '', crontab: '',
        once: true, onceDelay: 1, topic: '', payload: '', payloadType: 'date', x: 130, y: 100, wires: [['mes.scada.conectar']] });
    add({ id: 'mes.scada.conectar', type: 'function', z: ENLACE, name: 'Conectar si está activado',
        func: leer('funciones', 'conectar_scada.js'), outputs: 1, timeout: 0, noerr: 0, initialize: '', finalize: '', libs: [],
        x: 360, y: 100, wires: [['mes.scada.recibir']] });
    add({ id: 'mes.scada.recibir', type: 'mqtt in', z: ENLACE, name: 'Lo que publica el SCADA', topic: '', qos: '1', datatype: 'utf8',
        broker: 'mes.mqtt.broker', nl: false, rap: true, rh: 0, inputs: 1, x: 610, y: 100, wires: [['mes.scada.entregar']] });
    add({ id: 'mes.scada.entregar', type: 'function', z: ENLACE, name: 'Entregar al MES',
        func: leer('funciones', 'recibir_scada.js'), outputs: 0, timeout: 0, noerr: 0, initialize: '', finalize: '', libs: [],
        x: 850, y: 100, wires: [] });
    add({ id: 'mes.scada.estado', type: 'status', z: ENLACE, name: 'Hay broker', scope: ['mes.scada.recibir'], x: 610, y: 180,
        wires: [['mes.scada.anotar']] });
    add({ id: 'mes.scada.anotar', type: 'function', z: ENLACE, name: 'Anotar si hay broker',
        func: leer('funciones', 'estado_broker.js'), outputs: 0, timeout: 0, noerr: 0, initialize: '', finalize: '', libs: [],
        x: 850, y: 180, wires: [] });
    add({ id: 'mes.scada.cada', type: 'inject', z: ENLACE, name: 'Cada 2 s', props: [{ p: 'payload' }], repeat: '2', crontab: '',
        once: false, onceDelay: 0.1, topic: '', payload: '', payloadType: 'date', x: 130, y: 280, wires: [['mes.scada.porenviar']] });
    add({ id: 'mes.scada.porenviar', type: 'function', z: ENLACE, name: 'Acuses por enviar',
        func: leer('funciones', 'acuses_por_enviar.js'), outputs: 1, timeout: 0, noerr: 0, initialize: '', finalize: '', libs: [],
        x: 360, y: 280, wires: [['mes.scada.acusar']] });
    add({ id: 'mes.scada.acusar', type: 'mqtt out', z: ENLACE, name: 'Acuse de recibo', topic: 'apm/mes/turno/ack', qos: '1', retain: 'false',
        respTopic: '', contentType: '', userProps: '', correl: '', expiry: '', broker: 'mes.mqtt.broker', x: 610, y: 280, wires: [] });
    add({ id: 'mes.scada.publicado', type: 'complete', z: ENLACE, name: 'El broker lo recibió', scope: ['mes.scada.acusar'], uncaught: false,
        x: 610, y: 360, wires: [['mes.scada.confirmar']] });
    add({ id: 'mes.scada.confirmar', type: 'function', z: ENLACE, name: 'Anotar el acuse enviado',
        func: leer('funciones', 'acuse_recibido_por_broker.js'), outputs: 0, timeout: 0, noerr: 0, initialize: '', finalize: '', libs: [],
        x: 850, y: 360, wires: [] });
    // pedidos: órdenes, paros programados y solicitudes. Una salida por tópico, en el orden de src/pedidos.js
    const PEDIDOS = [['mes.scada.orden', 'apm/mes/orden', 'Orden de producción'], ['mes.scada.paro', 'apm/mes/paro', 'Paro programado'],
        ['mes.scada.solicitud', 'apm/mes/solicitud', 'Solicitud al operador']];
    add({ id: 'mes.scada.cadapedido', type: 'inject', z: ENLACE, name: 'Cada 1 s', props: [{ p: 'payload' }], repeat: '1', crontab: '',
        once: false, onceDelay: 0.1, topic: '', payload: '', payloadType: 'date', x: 130, y: 460, wires: [['mes.scada.pedidos']] });
    add({ id: 'mes.scada.pedidos', type: 'function', z: ENLACE, name: 'Pedidos que envió una persona',
        func: leer('funciones', 'pedidos_por_enviar.js'), outputs: 3, timeout: 0, noerr: 0, initialize: '', finalize: '', libs: [],
        x: 380, y: 460, wires: PEDIDOS.map((x) => [x[0]]) });
    PEDIDOS.forEach(([id, topico, nombre], i) => add({ id, type: 'mqtt out', z: ENLACE, name: nombre, topic: topico, qos: '1', retain: 'false',
        respTopic: '', contentType: '', userProps: '', correl: '', expiry: '', broker: 'mes.mqtt.broker', x: 640, y: 440 + 60 * i, wires: [] }));
    add({ id: 'mes.scada.pedidopublicado', type: 'complete', z: ENLACE, name: 'El broker recibió el pedido', scope: PEDIDOS.map((x) => x[0]), uncaught: false,
        x: 640, y: 640, wires: [['mes.scada.confirmarpedido']] });
    add({ id: 'mes.scada.confirmarpedido', type: 'function', z: ENLACE, name: 'Anotar el pedido enviado',
        func: leer('funciones', 'pedido_recibido_por_broker.js'), outputs: 0, timeout: 0, noerr: 0, initialize: '', finalize: '', libs: [],
        x: 880, y: 640, wires: [] });
    return nodos;
}

const DESTINO = path.join(__dirname, '..', 'node-red', 'flows.json');
const texto = () => JSON.stringify(construir(), null, 2) + '\n';
if (require.main === module) {
    fs.writeFileSync(DESTINO, texto());
    console.log('flujo escrito en', DESTINO);
}
module.exports = { construir, texto, DESTINO };
