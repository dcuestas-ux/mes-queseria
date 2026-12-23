// Node-RED del MES: instancia aparte, con su carpeta y su puerto. No comparte nada con el del SCADA (puerto 1881).
// Se arranca con «Iniciar MES.cmd».
'use strict';
const path = require('path');
const { crearPantalla } = require('../src/pantalla');
const { carpetaScada, avisoDelScada } = require('../src/traer_scada');
const { configuracion } = require('../src/escucha_scada');
const clavesBroker = require('../src/claves_broker');

const PUERTO = Number(process.env.MES_PUERTO || 1882);
const RAIZ = path.join(__dirname, '..');
// los avisos se guardan como correos en la bandeja. MES_AVISOS=no los apaga. La demostración y las pruebas usan otra
// carpeta y otra configuración, para no tocar la del usuario ni enviar nada
const correo = process.env.MES_AVISOS === 'no' ? null : {
    carpeta: process.env.MES_SALIDA_CORREO || path.join(RAIZ, 'salida_correo'),
    config: process.env.MES_CORREO_CONFIG || path.join(RAIZ, 'config', 'correo.local.json'),
    url: `http://127.0.0.1:${PUERTO}/dashboard/calidad`
};

// la conexión con el broker del SCADA: MES_MQTT es «no» o «equipo:puerto» (por defecto, 127.0.0.1:1883). Solo publica el
// acuse de recibo; MES_ACUSE=no lo apaga. Órdenes y paros: solo si una persona enciende el envío; MES_ORDENES=no lo quita
const mqtt = configuracion(process.env, process.env.MES_ENTORNO || 'pruebas');
// usuario y clave del broker, si se guardaron con «Clave del broker del MES.cmd»
if (mqtt && !mqtt.mal) mqtt.claves = clavesBroker.leer();
const conQue = !mqtt || mqtt.mal ? '' : mqtt.claves && mqtt.claves.usuario ? ` Entro al broker con el usuario «${mqtt.claves.usuario}».`
    : mqtt.claves ? ` AVISO: config\\mqtt.local.json: ${mqtt.claves.mal}; entro al broker sin usuario.` : '';
console.log(mqtt && !mqtt.mal ? `[MES] Escucho al SCADA en ${mqtt.equipo}:${mqtt.puerto} como «${mqtt.cliente}»${mqtt.temporal ? ' (sesión limpia)' : ''}. ${mqtt.acusar ? 'Por mi cuenta solo publico el acuse de recibo de los informes de turno.' : 'No publico nada por mi cuenta.'}${mqtt.enviar ? ' El envío de órdenes y paros arranca APAGADO.' : ' El envío de órdenes y paros no está disponible.'}${conQue}`
    : mqtt ? '[MES] MES_MQTT está mal escrito (debe ser «no» o «equipo:puerto»): no escucho al SCADA.' : '[MES] La escucha del SCADA está apagada.');

// de esa carpeta leen los tableros de Power BI. Solo se escribe cuando alguien toca «Preparar los datos».
// MES_TABLEROS=no lo quita; la demostración usa una carpeta temporal para no tocar la del usuario
const carpetaTableros = process.env.MES_TABLEROS === 'no' ? null : process.env.MES_TABLEROS || path.join(RAIZ, 'tableros', 'datos');

const delScada = avisoDelScada();          // se dice en la ventana dónde está el SCADA, o que no se encontró
if (delScada) console.log(delScada);

module.exports = {
    flowFile: 'flows.json',
    credentialSecret: false,
    uiPort: PUERTO,
    uiHost: '127.0.0.1',                 // solo este computador. Abrirlo a la red se decide antes de la prueba conjunta
    httpAdminRoot: false,                // sin editor ni API de administración: el flujo sale de tools/generar_flujo.js
    diagnostics: { enabled: false, ui: false },
    runtimeState: { enabled: false, ui: false },
    telemetry: { enabled: false, updateNotification: false },
    functionExternalModules: false,
    externalModules: { palette: { allowInstall: false, allowUpload: false }, modules: { allowInstall: false } },
    logging: { console: { level: 'info', metrics: false, audit: false } },
    exportGlobalContextKeys: false,
    functionGlobalContext: {
        mes: crearPantalla({
            entorno: process.env.MES_ENTORNO || 'pruebas',
            config: process.env.MES_CONFIG || undefined,
            usuarios: process.env.MES_USUARIOS || undefined,
            scada: { carpeta: carpetaScada() },            // de ahí llegan solos los informes (solo se lee)
            correo,
            mqtt,
            carpetaTableros
        })
    }
};
