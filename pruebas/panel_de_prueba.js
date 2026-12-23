// Un navegador mínimo para las pruebas: habla con el panel del MES como lo hace la página (socket.io por consultas
// HTTP, que es lo que el panel admite para empezar). Sin librerías nuevas. Solo sirve para pruebas en este computador.
'use strict';

const PANTALLA = 'mes.calidad.pantalla';
const SEPARADOR = '\x1e';

async function abrirPanel(puerto) {
    const base = `http://127.0.0.1:${puerto}/dashboard/socket.io/?EIO=4&transport=polling`;
    const inicio = await (await fetch(base)).text();
    if (!inicio.startsWith('0')) throw new Error('el panel no contestó: ' + inicio.slice(0, 100));
    const url = `${base}&sid=${JSON.parse(inicio.slice(1)).sid}`;
    const enviar = async (paquete) => {
        const r = await fetch(url, { method: 'POST', body: paquete, headers: { 'content-type': 'text/plain;charset=UTF-8' } });
        if (!r.ok) throw new Error('el panel no aceptó el mensaje: ' + r.status);
        await r.text();
    };
    const llegadas = [];
    let abierto = true, avisar = () => { };
    const escuchar = (async () => {
        while (abierto) {
            const r = await fetch(url).catch(() => null);
            if (!r || !r.ok) break;
            for (const p of (await r.text()).split(SEPARADOR)) {
                if (p === '2') await enviar('3');                       // latido
                else if (p === '1') abierto = false;
                else if (p.startsWith('42')) {
                    const [evento, ...datos] = JSON.parse(p.slice(2));
                    if (evento === `msg-input:${PANTALLA}`) { llegadas.push(datos[0].payload); avisar(); }
                }
            }
        }
    })().catch(() => { });
    await enviar('40');

    return {
        // manda lo que mandaría un clic y espera la respuesta a esa acción
        async pedir(payload, segundos = 20) {
            const desde = llegadas.length;
            await enviar('42' + JSON.stringify(['widget-send', PANTALLA, { payload }]));
            for (const fin = Date.now() + segundos * 1000; Date.now() < fin;) {
                const r = llegadas.slice(desde).find((x) => x && x.accion === payload.accion);
                if (r) return r;
                await new Promise((ok) => { avisar = ok; setTimeout(ok, 200); });
            }
            throw new Error('el panel no respondió a «' + payload.accion + '»');
        },
        async cerrar() { abierto = false; try { await enviar('41'); await enviar('1'); } catch { /* ya cerrado */ } await Promise.race([escuchar, new Promise((ok) => setTimeout(ok, 1000))]); }
    };
}

module.exports = { abrirPanel };
