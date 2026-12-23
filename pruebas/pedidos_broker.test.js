// De punta a punta: el MES de verdad (Node-RED), un Mosquitto TEMPORAL en otro puerto y un SCADA de mentira que
// ejecuta las funciones reales del SCADA. La prueba hace los clics en la pantalla como un navegador. Nunca usa el
// broker ni el SCADA abierto. El registro del broker dice todo lo que publicó el MES.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const net = require('net');
const os = require('os');
const path = require('path');
const { spawn, spawnSync } = require('child_process');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { scadaDeMentira, SIN_SCADA } = require('./scada_de_mentira');
const { abrirPanel } = require('./panel_de_prueba');

const MOSQUITTO = process.env.MES_MOSQUITTO || path.join(process.env.ProgramFiles || 'C:\\Program Files', 'mosquitto');
const RED = path.join(process.env.APPDATA || '', 'npm', 'node_modules', 'node-red', 'red.js');
const saltar = SALTAR || SIN_SCADA || (!fs.existsSync(path.join(MOSQUITTO, 'mosquitto.exe')) ? 'falta Mosquitto'
    : !fs.existsSync(RED) || !fs.existsSync(path.join(RAIZ, 'node-red', 'node_modules', '@flowfuse', 'node-red-dashboard')) ? 'falta Node-RED o el panel' : false);

const puertoLibre = () => new Promise((ok) => { const s = net.createServer().listen(0, '127.0.0.1', () => { const p = s.address().port; s.close(() => ok(p)); }); });
const pausa = (ms) => new Promise((ok) => setTimeout(ok, ms));
async function hasta(condicion, que, segundos = 40, detalle = () => '') {
    for (const fin = Date.now() + segundos * 1000; Date.now() < fin;) {
        const r = await condicion();
        if (r) return r;
        await pausa(400);
    }
    assert.fail('no pasó: ' + que + '\n' + String(detalle()).slice(-3000));
}
const terminar = (p) => new Promise((ok) => { if (!p || p.exitCode !== null || p.signalCode) return ok(); p.once('exit', ok); p.kill(); });

test('de la pantalla del MES al SCADA y de vuelta, sin que nada salga solo', { skip: saltar, timeout: 300000 }, async () => {
    const carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'mes-pedidos-'));
    const servidor = await levantar();
    let broker = null, red = null, oyente = null, reloj = null, pool = null, panel = null, delBroker = '', delMes = '', pendiente = '';
    try {
        assert.equal(servidor.preparar().status, 0);
        pool = await require('../src/conexion').conectar('pruebas', servidor.config);
        const ca = (await pool.query(`SELECT id FROM mes.persona WHERE usuario = 'ca.prueba'`)).rows[0].id;
        await pool.query(`UPDATE mes.receta SET estado = 'aprobada', aprobada_por = $1, aprobada_en = now() WHERE (id, version) IN
            (SELECT id, max(version) FROM mes.receta WHERE producto = 'Q1' GROUP BY id)`, [ca]);
        const usuarios = path.join(carpeta, 'usuarios.local.json');
        const clave = 'prueba-' + require('crypto').randomBytes(6).toString('hex');
        require('../scripts/usuarios').guardar(['jq.prueba'], clave, usuarios);

        const puerto = await puertoLibre();
        const conf = path.join(carpeta, 'mosquitto.conf');
        fs.writeFileSync(conf, `listener ${puerto} 127.0.0.1\nallow_anonymous true\npersistence false\n`);
        broker = spawn(path.join(MOSQUITTO, 'mosquitto.exe'), ['-c', conf, '-v'], { windowsHide: true });
        for (const t of [broker.stdout, broker.stderr]) t.on('data', (d) => { delBroker += d; });
        await hasta(() => new Promise((ok) => { const c = net.connect(puerto, '127.0.0.1', () => { c.end(); ok(true); }); c.on('error', () => ok(false)); }), 'abre el broker', 15, () => delBroker);

        const publicar = (topico, carga, retener = false) => {
            const r = spawnSync(path.join(MOSQUITTO, 'mosquitto_pub.exe'), ['-h', '127.0.0.1', '-p', String(puerto), '-i', 'hace-de-scada', '-q', '1', ...(retener ? ['-r'] : []), '-t', topico, '-s'],
                { input: typeof carga === 'string' ? carga : JSON.stringify(carga), encoding: 'utf8', timeout: 20000 });
            assert.equal(r.status, 0, r.stderr);
        };
        const contestar = (mensajes) => { for (const m of mensajes) publicar(m.topic, m.payload, m.retain === true); };

        // el SCADA de mentira: oye lo que le manda el MES, lo pasa por las funciones reales y contesta
        const scada = scadaDeMentira({ relojReal: true });
        const recibido = [];
        oyente = spawn(path.join(MOSQUITTO, 'mosquitto_sub.exe'), ['-h', '127.0.0.1', '-p', String(puerto), '-i', 'oye-como-scada', '-q', '1',
            '-t', 'apm/mes/orden', '-t', 'apm/mes/paro', '-t', 'apm/mes/solicitud', '-F', '%t %p'], { windowsHide: true });
        oyente.stdout.setEncoding('utf8');
        oyente.stdout.on('data', (d) => {
            pendiente += d;
            const lineas = pendiente.split('\n');
            pendiente = lineas.pop();
            for (const l of lineas.map((x) => x.replace(/\r$/, '')).filter(Boolean)) {
                const corte = l.indexOf(' ');
                const topico = l.slice(0, corte), carga = l.slice(corte + 1);
                recibido.push({ topico, carga });
                setImmediate(() => contestar(scada.recibir(topico, carga).respuestas));
            }
        });
        reloj = setInterval(() => contestar(scada.segundo('DETENIDO').respuestas), 1000);

        const web = await puertoLibre();
        const abrirMes = async () => {
            const env = { ...process.env, MES_PUERTO: String(web), MES_CONFIG: servidor.config, MES_USUARIOS: usuarios, MES_SCADA_INFORMES: 'no', MES_AVISOS: 'no',
                MES_MQTT: `127.0.0.1:${puerto}`, MES_MQTT_TEMPORAL: '', MES_MQTT_ID: '', MES_ACUSE: '', MES_ORDENES: '', MES_MQTT_CLAVES: 'no' };
            red = spawn(process.execPath, [RED, '-u', path.join(RAIZ, 'node-red'), '-s', path.join(RAIZ, 'node-red', 'settings.js')], { env });
            for (const t of [red.stdout, red.stderr]) t.on('data', (d) => { delMes += d; });
            await hasta(async () => { try { return (await fetch(`http://127.0.0.1:${web}/dashboard/calidad`)).status === 200; } catch { return false; } }, 'abre el MES', 90, () => delMes);
            panel = await abrirPanel(web);
            const entro = await panel.pedir({ accion: 'entrar', usuario: 'jq.prueba', clave });
            assert.ok(entro.sesion, JSON.stringify(entro.aviso) + delMes.slice(-1500));
        };
        const ver = async () => (await panel.pedir({ accion: 'pedidos', vista: 'pedidos' })).pedidos;
        const hacer = (accion, datos) => panel.pedir({ accion, datos, vista: 'pedidos' });
        // «Revisar» sale del método de la propia pantalla y «Enviar» devuelve lo que vino en la vista previa: así la
        // prueba manda exactamente lo que manda el navegador
        const linea = fs.readFileSync(path.join(RAIZ, 'tools', 'plantillas', 'calidad.vue'), 'utf8').match(/^ +(revisarPedido \(.*\}),?\r?$/m)[1];
        const revisarPedido = new Function(`return function ${linea}`)();
        const revisar = async (que, formulario) => {
            let mensaje;
            revisarPedido.call({ pedir: (accion, extra) => { mensaje = { accion, ...extra }; } }, que, formulario);
            const r = await panel.pedir(mensaje);
            assert.ok(r.previa, que + ': ' + JSON.stringify(r.aviso));
            return r.previa;
        };
        const enviarRevisado = async (que, formulario) => { const x = await revisar(que, formulario); return hacer('pedido_' + x.tipo, x.datos); };
        const publicadosPorElMes = () => delBroker.split('\n').filter((l) => /Received PUBLISH from mes-/.test(l));
        const hastaVer = (que, condicion) => hasta(async () => { const v = await ver(); return condicion(v) ? v : null; }, que, 40, () => delMes + delBroker);

        publicar('apm/scada/online', '1', true);
        await abrirMes();
        let v = await hastaVer('el MES ve al SCADA', (x) => x.disponible.puede);
        assert.equal(v.interruptor.encendido, false, 'al abrir, el envío está apagado');
        assert.match(delMes, /El envío de órdenes y paros arranca APAGADO/);

        // apagado no sale nada
        const no = await hacer('pedido_orden', { producto: 'Q1', lotes: 1 });
        assert.deepEqual([no.aviso.bien, /apagado/.test(no.aviso.texto)], [false, true]);
        await pausa(3000);
        assert.deepEqual([recibido.length, publicadosPorElMes().length], [0, 0]);

        const si = await hacer('envio_encender', { confirmo: true });
        assert.equal(si.aviso.bien, true, si.aviso.texto);
        const previa = await revisar('orden', { producto: 'Q1', lotes: 1, prueba: false, piezas: 20, inicio: '', fin: '', urgente: false, nota: '' });
        assert.ok(previa.avisos.some((x) => /modo automático/.test(x)));
        await pausa(2500);
        assert.equal(recibido.length, 0, 'revisar no envía');

        // una orden: llega, el SCADA la acepta y el MES lo muestra
        const primera = await hacer('pedido_orden', { producto: 'Q1', lotes: 1 });
        const id1 = primera.aviso.texto.match(/OP-\d{8}-M\d+/)[0];
        v = await hastaVer('la primera queda en curso', (x) => x.ordenes[0] && x.ordenes[0].estado_orden === 'EN_CURSO');
        assert.match(v.ordenes[0].estado, /Aceptada/);
        assert.equal(scada.scada().orden.id, id1);

        // la segunda espera en la cola y se puede sacar de ella
        const segunda = await hacer('pedido_orden', { producto: 'Q1', lotes: 1 });
        const id2 = segunda.aviso.texto.match(/OP-\d{8}-M\d+/)[0];
        v = await hastaVer('la segunda queda en cola', (x) => x.ordenes.some((o) => o.id === id2 && o.en_cola));
        assert.equal(scada.scada().orden.id, id1);
        assert.equal((await hacer('pedido_retirar_orden', { orden: id1 })).aviso.bien, false, 'la que está en curso no se retira desde el MES');
        assert.equal((await hacer('pedido_retirar_orden', { orden: id2 })).aviso.bien, true);
        await hastaVer('la segunda sale de la cola', (x) => x.ordenes.some((o) => o.id === id2 && o.estado_orden === 'RETIRADA'));

        // un paro y una solicitud, que el operador rechaza
        const paro = await enviarRevisado('paro', { tipo: 'CIP', duracion_min: '1', inicio: '', motivo: 'Lavado entre lotes' });
        assert.equal(paro.aviso.bien, true, paro.aviso.texto);
        await hastaVer('el paro queda en curso en el SCADA', (x) => x.paros[0] && x.paros[0].contestado);
        const pedida = await enviarRevisado('solicitud', { motivo: 'Materia prima en revisión de calidad' });
        const sol = pedida.aviso.texto.match(/SOL-\d{8}-M\d+/)[0];
        await hasta(() => scada.scada().solicitud && scada.scada().solicitud.id === sol, 'la solicitud le llega al operador', 30, () => delMes);
        contestar(scada.operador(sol, 'rechazar').respuestas);
        await hastaVer('el MES se entera del rechazo', (x) => x.solicitudes[0] && /Rechazada/.test(x.solicitudes[0].estado));

        // si el SCADA se desconecta, el envío se apaga solo y no vuelve a encenderse solo
        publicar('apm/scada/online', '0', true);
        await hastaVer('se apaga el envío', (x) => !x.interruptor.encendido && /apagó solo/.test((x.interruptor.apagado || {}).porque || ''));
        publicar('apm/scada/online', '1', true);
        v = await hastaVer('vuelve el SCADA', (x) => x.disponible.puede);
        assert.equal(v.interruptor.encendido, false);

        // al cerrar y abrir el MES: apagado, y no repite nada de lo que ya envió
        const antes = recibido.length;
        await panel.cerrar();
        await terminar(red);
        await abrirMes();
        v = await hastaVer('reabre y ve al SCADA', (x) => x.disponible.puede);
        assert.equal(v.interruptor.encendido, false);
        await pausa(6000);
        assert.equal(recibido.length, antes);

        // todo lo que publicó el MES: dos órdenes, un retiro, un paro y una solicitud, sin retener nada
        const lineas = publicadosPorElMes();
        for (const l of lineas) assert.match(l, /from mes-fuquene-pruebas \(d0, q1, r0, m\d+, 'apm\/mes\/(orden|paro|solicitud|turno\/ack)', \.\.\. \([1-9]\d* bytes\)\)/);
        const cuantos = (t) => lineas.filter((l) => l.includes(`'apm/mes/${t}'`)).length;
        assert.deepEqual([cuantos('orden'), cuantos('paro'), cuantos('solicitud'), cuantos('turno/ack')], [3, 1, 1, 0], lineas.join('\n'));
        assert.ok(recibido.every((m) => m.carga.length > 2), 'nunca un mensaje vacío');
        assert.doesNotMatch(delBroker, /Will message specified/);
    } finally {
        clearInterval(reloj);
        if (panel) await panel.cerrar();
        await terminar(red);
        await terminar(oyente);
        await terminar(broker);
        if (pool) await pool.end();
        servidor.borrar();
        fs.rmSync(carpeta, { recursive: true, force: true });
    }
});
