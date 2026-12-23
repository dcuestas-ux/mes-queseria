// Abre las pantallas del MES (base de PRUEBAS). Se queda abierto mientras se usa; al cerrar la ventana, se apaga.
//   node scripts/iniciar.js            [--sin-navegador]
'use strict';
const fs = require('fs');
const net = require('net');
const path = require('path');
const readline = require('readline');
const { spawn } = require('child_process');
const { leerUsuarios, RUTA } = require('../src/acceso');
const { conectar } = require('../src/conexion');
const { huellaDelCodigo, leerMarca, escribirMarca, borrarMarca, queEscucha, identificar } = require('./instancia');

const RAIZ = path.join(__dirname, '..');
const PUERTO = Number(process.env.MES_PUERTO || 1882);
const URL = `http://127.0.0.1:${PUERTO}/dashboard/calidad`;

const ocupado = (puerto) => new Promise((ok) => {
    const s = net.connect({ host: '127.0.0.1', port: puerto });
    s.once('connect', () => { s.destroy(); ok(true); });
    s.once('error', () => ok(false));
});
const abrir = () => spawn('cmd.exe', ['/c', 'start', '', URL], { detached: true, stdio: 'ignore' }).unref();
// el puerto contesta antes de que la pantalla esté lista: solo sirve que la página responda
const paginaLista = async () => {
    try { return (await fetch(URL, { signal: AbortSignal.timeout(2000) })).status === 200; } catch { return false; }
};
const preguntar = (texto) => new Promise((ok) => {
    const r = readline.createInterface({ input: process.stdin, output: process.stdout });
    r.question(texto, (x) => { r.close(); ok(x); });
});
const MARCAS = process.env.MES_MARCAS || path.join(RAIZ, 'node-red');

/* Ya hay un MES en el puerto. Si es el de ahora, se abre el navegador. Si es uno ANTERIOR, se dice y se ofrece
   cerrarlo (solo con un sí). Devuelve true si hay que seguir y abrir el nuevo. */
async function resolverAbierto(huella, config, sinNavegador) {
    const quien = queEscucha(PUERTO);
    const que = identificar(quien, leerMarca(MARCAS, PUERTO), huella, RAIZ);
    if (que === 'al-dia') {
        console.log(`Ya está abierto, y al día, en ${URL}`);
        if (!sinNavegador) abrir();
        return false;
    }
    if (que === 'otro') throw new Error(`el puerto ${PUERTO} lo está usando otro programa. No lo toco.`);
    const desde = new Date(quien.desde).toLocaleString('es-CO', { day: 'numeric', month: 'long', hour: '2-digit', minute: '2-digit' });
    console.log(`\n>>> ATENCIÓN: hay abierto un MES ANTERIOR a los últimos cambios (abierto desde el ${desde}).`);
    console.log('    Por eso la pantalla se vería como antes. Para ver lo nuevo hay que cerrarlo y volver a abrirlo.\n');
    // primero se comprueba la base: no se cierra nada si el nuevo no va a poder abrir
    await (await conectar('pruebas', config)).end();
    if (!process.stdin.isTTY) throw new Error('cierra la ventana donde quedó abierto el anterior y vuelve a abrir «Iniciar MES.cmd»');
    if (!/^\s*s/i.test(await preguntar('¿Lo cierro y abro el nuevo? Escribe S y presiona Enter: '))) {
        throw new Error('no cerré nada: sigue abierto el anterior');
    }
    process.kill(quien.pid);
    for (let i = 0; i < 40; i++) {
        if (!(await ocupado(PUERTO))) return true;
        await new Promise((ok) => setTimeout(ok, 250));
    }
    throw new Error('el MES anterior no se cerró: cierra su ventana y vuelve a intentarlo');
}

async function main() {
    const sinNavegador = process.argv.includes('--sin-navegador');
    const config = process.env.MES_CONFIG || undefined;           // solo las pruebas usan otras rutas
    const usuarios = process.env.MES_USUARIOS || RUTA;
    const huella = huellaDelCodigo(RAIZ);                         // la del código que se va a cargar
    if (await ocupado(PUERTO) && !(await resolverAbierto(huella, config, sinNavegador))) return;
    await (await conectar('pruebas', config)).end();             // si la base no está, se dice ahora y no en la pantalla
    if (!leerUsuarios(usuarios).length) await require('./usuarios').pedirYGuardar();

    const redJs = path.join(process.env.APPDATA || '', 'npm', 'node_modules', 'node-red', 'red.js');
    if (!fs.existsSync(redJs)) throw new Error('no encuentro Node-RED instalado en ' + redJs);
    if (!fs.existsSync(path.join(RAIZ, 'node-red', 'node_modules', '@flowfuse', 'node-red-dashboard'))) {
        throw new Error('falta el panel: en la carpeta node-red ejecuta  npm ci --ignore-scripts');
    }
    const { texto, DESTINO } = require('../tools/generar_flujo');
    fs.writeFileSync(DESTINO, texto());

    const red = spawn(process.execPath, [redJs, '-u', path.join(RAIZ, 'node-red'), '-s', path.join(RAIZ, 'node-red', 'settings.js')], { stdio: 'inherit' });
    red.on('exit', (codigo) => { borrarMarca(MARCAS, PUERTO, red.pid); process.exit(codigo === null ? 1 : codigo); });
    for (const senal of ['SIGINT', 'SIGTERM', 'SIGHUP']) process.on(senal, () => red.kill());
    for (const hasta = Date.now() + 120000; Date.now() < hasta;) {
        await new Promise((ok) => setTimeout(ok, 500));
        if (await paginaLista()) {
            escribirMarca(MARCAS, PUERTO, { pid: red.pid, huella, desde: new Date().toISOString() });
            console.log(`\n>>> MES abierto en ${URL}  (base de PRUEBAS). Para apagarlo, cierra esta ventana.\n`);
            if (!sinNavegador) abrir();
            return;
        }
    }
    red.removeAllListeners('exit');
    red.kill();                                                   // que no quede un MES escondido a medio abrir
    throw new Error('la pantalla no respondió en 2 minutos: mira los mensajes de arriba');
}

main().catch((e) => { console.error('No se completó:', e.message); process.exit(1); });
