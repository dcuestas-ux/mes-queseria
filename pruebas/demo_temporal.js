// La pantalla de calidad sobre una base TEMPORAL, para probarla sin tocar la tuya: lo que decidas aquí se borra al salir.
// La contraseña de prueba se genera al azar y queda en <carpeta temporal>/clave_demo.txt.
//   node pruebas/demo_temporal.js <archivo donde anotar la carpeta temporal>     (apagar creando <carpeta>/apagar)
// «Demostración del MES.cmd» la corre con MES_DEMO_PRESENTAR=1: prepara la historia del guion, muestra la contraseña,
// abre el navegador y manda lo que escribe Node-RED a un archivo, para que la ventana no lo detenga mientras se expone.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawn } = require('child_process');
const { levantar, RAIZ } = require('./pg_temporal');
const { conectar } = require('../src/conexion');
const { crearAlmacenPg } = require('../src/almacen_pg');
const { importar } = require('../src/importador');
const { guardar } = require('../scripts/usuarios');
const { texto, DESTINO } = require('../tools/generar_flujo');

// Para probar el envío de pedidos en el navegador: MES_DEMO_ENVIA=1 con un broker TEMPORAL en MES_MQTT.
// Nunca contra el puerto del broker del SCADA: la base de la demo se borra y sus pedidos serían de mentira.
function puedeEnviarLaDemo(env) {
    if (env.MES_DEMO_ENVIA !== '1') return false;
    const m = String(env.MES_MQTT || '').match(/^(127\.0\.0\.1|localhost):(\d+)$/);
    if (!m || Number(m[2]) === 1883) throw new Error('MES_DEMO_ENVIA solo vale con un broker temporal en este computador (MES_MQTT=127.0.0.1:otro puerto, nunca 1883)');
    return true;
}

// se avisa una sola vez, cuando la página ya responde; después la ventana no vuelve a escribir
async function avisarCuandoAbra(url, clave, registro) {
    const http = require('http');
    const responde = () => new Promise((ok) => http.get(url, { agent: false }, (r) => { r.resume(); ok(r.statusCode === 200); }).on('error', () => ok(false)));
    for (let i = 0; i < 360; i++) {
        if (await responde()) {
            console.log([
                '', 'LISTA. Datos simulados en una base temporal: no toca tu base, no envía nada y no usa el SCADA ni su broker.',
                '', `  Dirección    ${url}`, `  Contraseña   ${clave}      (la misma para los dos; cambia cada vez)`,
                '  Usuarios     ca.prueba  (Calidad)', '               jq.prueba  (jefe de quesería)',
                '', 'El guion está en docs\\manual\\Guion_demostracion_MES.pdf. Para terminar, cierra esta ventana: todo lo anotado se borra.'
            ].join('\n'));
            if (process.env.MES_DEMO_NAVEGADOR !== 'no') spawn('cmd', ['/c', 'start', '', url], { detached: true, stdio: 'ignore' }).unref();
            return;
        }
        await new Promise((ok) => setTimeout(ok, 500));
    }
    console.log(`La demostración no respondió. Mira ${registro}`);
}

async function main() {
    const envia = puedeEnviarLaDemo(process.env);
    const servidor = await levantar();
    let red = null, cerrado = false;
    const cerrar = () => {
        if (cerrado) return;
        cerrado = true;
        if (red) red.kill();
        servidor.borrar();
        process.exit(0);
    };
    for (const s of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(s, cerrar);
    const r = servidor.preparar();
    if (r.status !== 0) { console.error(r.stdout + r.stderr); return cerrar(); }

    const pool = await conectar('pruebas', servidor.config);
    const base = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
    for (const d of fs.readdirSync(base)) {
        for (const f of fs.readdirSync(path.join(base, d))) {
            await importar(crearAlmacenPg(pool), fs.readFileSync(path.join(base, d, f), 'utf8'), { simulado: true });
        }
    }
    const presentar = process.env.MES_DEMO_PRESENTAR === '1';
    if (presentar) {
        console.log('Preparando la demostración (puede tardar un minuto)…');
        await require('../scripts/historia_demostracion').preparar(pool, crearAlmacenPg(pool), () => require('./tina_de_prueba').sinVencer(servidor));
    }
    await pool.end();

    const clave = 'demo-' + crypto.randomBytes(presentar ? 3 : 6).toString('hex');
    const usuarios = path.join(servidor.tmp, 'usuarios.local.json');
    guardar(['jq.prueba', 'op.prueba', 'ca.prueba', 'mt.prueba', 'co.prueba'], clave, usuarios);
    fs.writeFileSync(path.join(servidor.tmp, 'clave_demo.txt'), clave);
    if (process.argv[2]) fs.writeFileSync(process.argv[2], servidor.tmp);

    fs.writeFileSync(DESTINO, texto());
    const redJs = path.join(process.env.APPDATA, 'npm', 'node_modules', 'node-red', 'red.js');
    // al exponer, nada de lo que escribe Node-RED va a la ventana: un clic en ella no puede detenerlo
    const registro = presentar ? fs.openSync(path.join(servidor.tmp, 'node-red.log'), 'a') : null;
    const puerto = process.env.MES_PUERTO || '1899';
    red = spawn(process.execPath, [redJs, '-u', path.join(RAIZ, 'node-red'), '-s', path.join(RAIZ, 'node-red', 'settings.js')], {
        stdio: presentar ? ['ignore', registro, registro] : 'inherit', // la demostración no lee los informes del SCADA, salvo que se le diga otra carpeta.
        // Su bandeja de correos es temporal y no usa la configuración de correo del usuario: no puede enviar nada.
        // No escucha ningún broker salvo que se le diga cuál (MES_MQTT), y entonces con sesión limpia: no deja nada en él
        env: { ...process.env, MES_PUERTO: process.env.MES_PUERTO || '1899', MES_CONFIG: servidor.config, MES_USUARIOS: usuarios,
            MES_SCADA_INFORMES: process.env.MES_SCADA_INFORMES || 'no', MES_SALIDA_CORREO: path.join(servidor.tmp, 'salida_correo'),
            MES_CORREO_CONFIG: path.join(servidor.tmp, 'sin-correo.json'), MES_TABLEROS: path.join(servidor.tmp, 'tableros'), MES_MQTT: process.env.MES_MQTT || 'no', MES_MQTT_CLAVES: 'no', MES_MQTT_TEMPORAL: envia ? '' : '1', MES_MQTT_ID: envia ? 'mes-demo-envio' : '' }
    });
    red.on('exit', cerrar);
    if (presentar) avisarCuandoAbra(`http://127.0.0.1:${puerto}/dashboard/calidad`, clave, path.join(servidor.tmp, 'node-red.log'));
    setInterval(() => { if (fs.existsSync(path.join(servidor.tmp, 'apagar'))) cerrar(); }, 1000);
}

main().catch((e) => { console.error(e); process.exit(1); });
