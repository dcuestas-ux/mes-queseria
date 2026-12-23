// Toma las capturas del manual operativo a partir de una DEMOSTRACIÓN (datos simulados, base temporal), nunca del MES
// de uso. Usa el Edge del equipo sin ventana, por su protocolo de depuración; no instala nada.
//   node pruebas/demo_temporal.js <archivo>      (en otra ventana; escribe en <archivo> su carpeta temporal)
//   node tools/capturar_manual.js <archivo> [carpeta de salida]
// La contraseña de la demostración se lee de su carpeta y no se muestra.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { spawn } = require('child_process');

const EDGE = process.env.MES_EDGE || 'C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe';
const ANCHO = 1366, ALTO_MAXIMO = 1000;          // más alto, en la hoja se vería demasiado pequeño
const pausa = (ms) => new Promise((ok) => setTimeout(ok, ms));

async function abrirNavegador() {
    const perfil = fs.mkdtempSync(path.join(os.tmpdir(), 'mes-capturas-'));
    const edge = spawn(EDGE, ['--headless=new', '--remote-debugging-port=0', '--user-data-dir=' + perfil, '--no-first-run', '--disable-extensions',
        '--hide-scrollbars', '--force-color-profile=srgb', 'about:blank'], { stdio: 'ignore' });
    const archivoPuerto = path.join(perfil, 'DevToolsActivePort');
    for (let i = 0; i < 100 && !fs.existsSync(archivoPuerto); i++) await pausa(100);
    await pausa(300);
    const puerto = fs.readFileSync(archivoPuerto, 'utf8').split('\n')[0].trim();
    const paginas = await (await fetch(`http://127.0.0.1:${puerto}/json/list`)).json();
    const ws = new WebSocket(paginas.find((p) => p.type === 'page').webSocketDebuggerUrl);
    await new Promise((ok, no) => { ws.onopen = ok; ws.onerror = () => no(new Error('no pude hablar con Edge')); });
    let n = 0;
    const esperando = new Map();
    ws.onmessage = (m) => {
        const d = JSON.parse(m.data);
        if (d.id && esperando.has(d.id)) { const { ok, no } = esperando.get(d.id); esperando.delete(d.id); d.error ? no(new Error(d.error.message)) : ok(d.result); }
    };
    const pedir = (method, params = {}) => new Promise((ok, no) => { const id = ++n; esperando.set(id, { ok, no }); ws.send(JSON.stringify({ id, method, params })); });
    const cerrar = async () => {
        try { await pedir('Browser.close'); } catch { edge.kill(); }
        await pausa(800);
        fs.rmSync(perfil, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 });
    };
    return { pedir, cerrar };
}

function manejar(nav) {
    const js = async (codigo) => {
        const r = await nav.pedir('Runtime.evaluate', { expression: codigo, awaitPromise: true, returnByValue: true });
        if (r.exceptionDetails) throw new Error(r.exceptionDetails.exception?.description || r.exceptionDetails.text);
        return r.result.value;
    };
    const hasta = async (condicion, que, ms = 20000) => {
        const fin = Date.now() + ms;
        while (Date.now() < fin) { if (await js(`!!(${condicion})`)) return; await pausa(250); }
        throw new Error('no apareció: ' + que);
    };
    const vista = (alto) => nav.pedir('Emulation.setDeviceMetricsOverride', { width: ANCHO, height: alto, deviceScaleFactor: 1.25, mobile: false });
    // toca el primer botón visible cuyo texto empiece así
    const tocar = async (selector, texto) => {
        const hecho = await js(`(() => { const b = [...document.querySelectorAll(${JSON.stringify(selector)})].find((x) => x.offsetParent !== null && x.textContent.trim().startsWith(${JSON.stringify(texto)}) && !x.disabled); if (!b) return false; b.click(); return true })()`);
        if (!hecho) throw new Error(`no encontré «${texto}» en ${selector}`);
        await pausa(700);
    };
    const escribir = async (selector, valor) => {
        await js(`(() => { const e = document.querySelector(${JSON.stringify(selector)}); const p = Object.getPrototypeOf(e); Object.getOwnPropertyDescriptor(p, 'value').set.call(e, ${JSON.stringify(valor)}); e.dispatchEvent(new Event('input', { bubbles: true })); e.dispatchEvent(new Event('change', { bubbles: true })) })()`);
        await pausa(200);
    };
    const quieta = async () => {
        await pausa(1200);
        await hasta(`![...document.querySelectorAll('.mes p')].some((p) => /^(Cargando|Calculando)/.test(p.textContent.trim()) && p.offsetParent !== null)`, 'que termine de cargar');
        await pausa(600);
    };
    const ir = async (seccion, pagina) => {
        await tocar('.mes-secciones button', seccion);
        if (pagina) await tocar('.mes-paginas button', pagina);
        await quieta();
        await js('window.scrollTo(0, 0)');
    };
    // la captura toma desde el elemento pedido (o desde arriba) y como mucho «maximo» de alto
    const foto = async (archivo, desde = null, maximo = ALTO_MAXIMO) => {
        await js("document.querySelectorAll('.mes-aviso button').forEach((b) => b.click())");
        await vista(2600);
        await pausa(500);
        // la caja .mes mide menos que lo que contiene: se mide lo último que se ve dentro de ella
        const caja = await js(`(() => { const abajo = Math.max(...[...document.querySelectorAll('.mes *')].filter((e) => e.getClientRects().length).map((e) => e.getBoundingClientRect().bottom)); const d = ${desde ? `document.querySelector(${JSON.stringify(desde)})` : 'null'};
            const y = d ? d.getBoundingClientRect().top + scrollY - 10 : 0; return { y: Math.max(0, y), fin: abajo + scrollY + 14 } })()`);
        const alto = Math.max(300, Math.min(maximo, Math.ceil(caja.fin - caja.y)));
        const r = await nav.pedir('Page.captureScreenshot', { format: 'png', captureBeyondViewport: true, clip: { x: 0, y: caja.y, width: ANCHO, height: alto, scale: 1 } });
        fs.writeFileSync(archivo, Buffer.from(r.data, 'base64'));
        await vista(900);
        console.log('captura', path.basename(archivo));
    };
    return { js, hasta, vista, tocar, escribir, quieta, ir, foto };
}

async function entrar(p, url, usuario, clave) {
    await p.js(`location.href = ${JSON.stringify(url)}`);
    await pausa(1500);
    await p.hasta("document.querySelector('.mes-ingreso input, .mes-salir')", 'la pantalla del MES', 40000);
    if (await p.js("!!document.querySelector('.mes-salir')")) await p.tocar('.mes-salir', 'Salir');
    await p.hasta("document.querySelector('.mes-ingreso input')", 'el ingreso');
    await p.escribir('.mes-ingreso input[type=text]', usuario);
    await p.escribir('.mes-ingreso input[type=password]', clave);
    await p.tocar('.mes-ingreso button', 'Entrar');
    await p.hasta("document.querySelector('.mes-secciones')", 'la sesión de ' + usuario);
    await p.quieta();
}

module.exports = { abrirNavegador, manejar, entrar, pausa };

async function main() {
    const [archivoDemo, salida = path.join(__dirname, '..', 'docs', 'manual', 'capturas')] = process.argv.slice(2);
    if (!archivoDemo) throw new Error('uso: node tools/capturar_manual.js <archivo de la demostración> [carpeta de salida]');
    const tmp = fs.readFileSync(archivoDemo, 'utf8').trim();
    const clave = fs.readFileSync(path.join(tmp, 'clave_demo.txt'), 'utf8').trim();
    const url = `http://127.0.0.1:${process.env.MES_PUERTO || 1899}/dashboard/calidad`;
    fs.mkdirSync(salida, { recursive: true });
    const donde = (n) => path.join(salida, n + '.png');
    const nav = await abrirNavegador();
    try {
        const p = manejar(nav);
        await nav.pedir('Page.enable');
        await p.vista(900);
        await p.js(`location.href = ${JSON.stringify(url)}`);
        await pausa(2000);
        await p.hasta("document.querySelector('.mes-ingreso input')", 'el ingreso', 60000);
        await pausa(800);
        await p.foto(donde('01-entrar'));

        // Calidad: aprueba una receta e inventa una historia para que las páginas tengan datos de toda la cadena
        await entrar(p, url, 'ca.prueba', clave);
        await p.ir('Producción', 'Leche y tina');
        for (const que of ['Aprobar receta de campesino', 'Aprobar receta de doble crema']) {
            // si ya está aprobada (segunda pasada sobre la misma demostración) no hay botón
            if (!await p.js(`[...document.querySelectorAll('.mes-boton')].some((x) => x.textContent.trim().startsWith(${JSON.stringify(que)}))`)) continue;
            await p.tocar('.mes-boton', que);
            await p.tocar('.mes-confirmar button', 'Sí, aprobar');
            await p.quieta();
        }
        await entrar(p, url, 'jq.prueba', clave);
        await p.ir('Producción', 'Leche y tina');
        for (let i = 0; i < 2; i++) {
            const opcion = await p.js(`(() => { const s = [...document.querySelectorAll('.mes select')].find((x) => [...x.options].some((o) => o.value === 'Q3-NUEVO')); if (!s) return null; const o = [...s.options].find((x) => x.value && x.value !== 'Q3-NUEVO'); return o ? o.value : null })()`);
            if (!opcion) break;
            await p.js(`(() => { const s = [...document.querySelectorAll('.mes select')].find((x) => [...x.options].some((o) => o.value === 'Q3-NUEVO')); s.value = ${JSON.stringify(opcion)}; s.dispatchEvent(new Event('change', { bubbles: true })) })()`);
            await pausa(400);
            await p.tocar('.mes-boton', 'Inventar historia');
            await p.quieta();
        }
        await p.foto(donde('04-leche'));
        await p.ir('Hoy');
        await p.foto(donde('02-hoy'), null, 1220);
        await p.ir('Producción', 'Silos y cámaras');
        await p.foto(donde('05-silos'));
        await p.ir('Producción', 'Tiempos');
        await p.js("document.querySelector('.mes-fila')?.click()");
        await p.quieta();
        await p.foto(donde('06-tiempos'));
        await p.ir('Producción', 'Órdenes y paros');
        await p.foto(donde('07-ordenes'), null, 1220);
        await p.ir('Trazabilidad');
        await p.js(`(() => { const s = document.querySelector('.mes select'); const o = [...s.options].find((x) => /^B-Q/.test(x.value)); if (o) { s.value = o.value; s.dispatchEvent(new Event('change', { bubbles: true })) } })()`);
        await p.quieta();
        await p.foto(donde('08-rastreo'));
        await p.ir('Informes', 'Informes de turno');
        await p.js("document.querySelector('.mes-tabla tbody .mes-enlace')?.click()");
        await p.quieta();
        await p.js('window.scrollTo(0, 0)');
        await p.foto(donde('09-informes'));
        await p.ir('Informes', 'Informe del mes');
        await p.foto(donde('10-mes'));
        await p.ir('Informes', 'Costo por lote');
        await p.js("document.querySelector('.mes-tabla tbody .mes-enlace')?.click()");
        await p.quieta();
        await p.foto(donde('11-costos'));
        await p.ir('Informes', 'Conexión con el SCADA');
        await p.foto(donde('12-conexion'));
        await p.ir('Calidad', 'Lotes');
        await p.js(`(() => { const filas = [...document.querySelectorAll('.mes-lista tbody tr')]; const r = filas.find((f) => /Retenido/.test(f.textContent)) || filas[0]; r?.querySelector('button')?.click() })()`);
        await p.quieta();
        await p.js('window.scrollTo(0, 0)');
        await p.foto(donde('03-lotes'));
    } finally { await nav.cerrar(); }
}

if (require.main === module) main().catch((e) => { console.error('No se completó:', e.message); process.exit(1); });
