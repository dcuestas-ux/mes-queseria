// El MES escucha al SCADA por el broker. Por sí solo publica UNA cosa: el acuse de recibo de cada informe de turno,
// después de guardarlo en la base (regla D-01). Las órdenes y los paros los publica src/pedidos.js, solo cuando una
// persona los envía. En el flujo cada nodo que publica tiene su tópico fijo y sin retener, y no hay mensajes de
// nacimiento ni de despedida. Los informes se guardan sin duplicar; las respuestas se pasan a los pedidos.
// Todo lo que llega es de fuera: no se confía en su forma ni en su texto.
'use strict';
const { importar } = require('./importador');
const { MAX_BYTES } = require('./registros');

const TOPICOS = ['apm/mes/#', 'apm/scada/online'];
const TOPICO_ACUSE = 'apm/mes/turno/ack';
// el SCADA solo entiende acuses de turnos con esta forma de número
const TURNO_CON_ACUSE = /^TURNO-E16-\d{8}-\d{4}$/;
const REENVIAR_MS = 30000;
const GUARDAR = { 'apm/mes/turno': 'registro_turno', 'apm/mes/orden/cierre': 'registro_orden' };
const DE_ESTADO = { 'apm/mes/orden/estado': 'Orden', 'apm/mes/paro/estado': 'Paro programado', 'apm/mes/solicitud/resp': 'Solicitud' };
// esto solo lo publica quien hace de MES: si llega, no fuimos nosotros
const DE_UN_MES = ['apm/mes/turno/ack', 'apm/mes/orden', 'apm/mes/solicitud', 'apm/mes/paro', 'apm/mes/b2mml/programa'];
const MAX_ULTIMOS = 25;
const MAX_PENDIENTES = 20;

const esObjeto = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
// texto de fuera: sin caracteres de control ni saltos de línea, y con un largo máximo
const RAROS = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const corto = (x, n = 60) => (typeof x === 'string' || typeof x === 'number'
    ? String(x).replace(RAROS, ' ').trim().slice(0, n) : '');
const json = (t) => { try { const x = JSON.parse(t); return esObjeto(x) ? x : null; } catch { return null; } };
const estadoLegible = (x) => corto(x, 40).replace(/_/g, ' ').toLowerCase();

/* Con qué se conecta, o null para no conectarse. MES_MQTT: «no» o «equipo:puerto». Solo en la base de pruebas.
   MES_MQTT_TEMPORAL=1: sesión limpia y nombre propio, para comprobaciones que no deben dejar nada en el broker. Una
   sesión temporal NUNCA acusa recibo: su base se borra, y decirle al SCADA «recibido» sería mentira.
   MES_ACUSE=no: escucha sin acusar. MES_ORDENES=no: sin envío de órdenes ni paros (una sesión temporal tampoco envía) */
function configuracion(env, entorno) {
    const valor = (env.MES_MQTT === undefined || env.MES_MQTT === '' ? '127.0.0.1:1883' : env.MES_MQTT).trim();
    if (valor.toLowerCase() === 'no' || entorno !== 'pruebas') return null;
    const m = valor.match(/^([A-Za-z0-9.\-]{1,100}):(\d{1,5})$/);
    if (!m || Number(m[2]) < 1 || Number(m[2]) > 65535) return { mal: true };
    const temporal = env.MES_MQTT_TEMPORAL === '1';
    const cliente = corto(env.MES_MQTT_ID, 23) || (temporal ? 'mes-temp-' + Math.random().toString(36).slice(2, 8) : 'mes-fuquene-pruebas');
    const si = (x) => !temporal && String(x || '').toLowerCase() !== 'no';
    return { equipo: m[1], puerto: Number(m[2]), cliente, temporal, acusar: si(env.MES_ACUSE), enviar: si(env.MES_ORDENES) };
}

function crearEscucha({ base, destino = null, alLlegar = async () => { }, alResponder = async () => { }, alCerrarOrden = async () => { }, alCambiarConexion = () => { },
    registrar = console.error, reintentarMs = 10000, ahora = () => new Date() }) {
    const activa = !!destino && !destino.mal;
    // aunque alguien pida acusar en una sesión temporal, no se acusa
    const acusar = activa && destino.acusar === true && !destino.temporal;
    const estado = {
        activa, mal_escrita: !!(destino && destino.mal), acusa: acusar,
        // de las claves del broker la pantalla solo ve el nombre de usuario, nunca la clave
        usuario: (activa && destino.claves && destino.claves.usuario) || null, claves_mal: (activa && destino.claves && destino.claves.mal) || null,
        donde: activa ? `${destino.equipo}:${destino.puerto}` : null, cliente: activa ? destino.cliente : null,
        broker: null, broker_desde: null, scada: null, scada_desde: null,
        recibidos: 0, invalidos: 0, ultimo_invalido: null, ultimo_informe: null, ultimos: [], cola: null, otro_mes: null, por_guardar: 0
    };
    const pendientes = [];
    const enCamino = new Map();                       // acuses entregados al nodo que publica y sin confirmar
    let fila = Promise.resolve(), reloj = null, falloAvisado = false;

    const anotar = (topico, resumen, retenido) => {
        estado.ultimos.unshift({ en: ahora(), topico: corto(topico), resumen: corto(resumen, 200), retenido: !!retenido });
        if (estado.ultimos.length > MAX_ULTIMOS) estado.ultimos.length = MAX_ULTIMOS;
    };
    const invalido = (topico, porque, retenido) => {
        estado.invalidos++;
        estado.ultimo_invalido = { en: ahora(), topico: corto(topico), porque: corto(porque, 200) };
        anotar(topico, 'No se pudo usar: ' + porque, retenido);
    };

    // El acuse queda pedido en la base: sobrevive a cerrar el MES. Uno por turno, aunque el informe llegue muchas veces
    async function encolarAcuse(pool, turno) {
        if (!TURNO_CON_ACUSE.test(turno)) return;
        await pool.query(`INSERT INTO mes.envio (id, tipo, topico, cuerpo) VALUES ($1, 'ACUSE', $2, $3::jsonb) ON CONFLICT (id) DO NOTHING`,
            ['ACUSE-' + turno, TOPICO_ACUSE, JSON.stringify({ id: turno })]);
    }

    const SIN_ENVIAR = `e.tipo = 'ACUSE' AND NOT EXISTS (SELECT 1 FROM mes.envio_resultado r WHERE r.envio = e.id AND r.estado = 'ENVIADO')`;

    // Lo que el flujo debe publicar ahora. Sin broker o con el SCADA apagado no sale nada: el SCADA no guarda lo que se
    // le manda mientras está desconectado
    async function acusesPorEnviar() {
        if (!acusar || estado.broker !== 'conectado' || estado.scada !== 'conectado') return [];
        const t = ahora().getTime();
        const filas = (await (await base()).query(`SELECT e.id::text AS id, e.cuerpo ->> 'id' AS turno FROM mes.envio e WHERE ${SIN_ENVIAR} ORDER BY e.en, e.id LIMIT 20`)).rows;
        return filas.filter((f) => !(t - enCamino.get(f.id) < REENVIAR_MS)).map((f) => {
            enCamino.set(f.id, t);
            return { envio: f.id, payload: JSON.stringify({ id: f.turno, ts: ahora().toISOString(), emisor: destino.cliente }) };
        });
    }

    // El broker confirmó que recibió el acuse
    async function acuseEnviado(envio) {
        if (!acusar || !enCamino.has(envio)) return;
        const r = await (await base()).query(`INSERT INTO mes.envio_resultado (envio, estado, fuente, detalle)
            SELECT e.id, 'ENVIADO', 'MES', 'El broker lo recibió' FROM mes.envio e WHERE e.id = $1 AND ${SIN_ENVIAR} RETURNING envio`, [envio]);
        enCamino.delete(envio);
        if (r.rowCount) anotar(TOPICO_ACUSE, `El MES acusó recibo: ${envio.replace(/^ACUSE-/, '')}`, false);
    }

    // Para la pantalla: los últimos acuses y cuántos esperan
    async function acuses(pool) {
        const f = (await pool.query(`SELECT e.cuerpo ->> 'id' AS turno, e.en AS pedido,
                (SELECT min(r.en) FROM mes.envio_resultado r WHERE r.envio = e.id AND r.estado = 'ENVIADO') AS enviado
            FROM mes.envio e WHERE e.tipo = 'ACUSE' ORDER BY e.en DESC, e.id DESC LIMIT 10`)).rows;
        const faltan = (await pool.query(`SELECT count(*)::int AS n FROM mes.envio e WHERE ${SIN_ENVIAR}`)).rows[0].n;
        return { activo: acusar, pendientes: faltan, ultimos: f.map((x) => ({ turno: corto(x.turno), pedido: x.pedido, enviado: x.enviado })) };
    }

    // Devuelve false si la base falló y hay que volver a intentar
    async function guardar(m) {
        let hecho;
        try {
            const pool = await base();
            const { crearAlmacenPg } = require('./almacen_pg');
            hecho = await importar(crearAlmacenPg(pool), m.texto, { simulado: true, fuente: 'mqtt:' + m.topico });
            if (hecho.estado === 'nuevo' || hecho.estado === 'corregido') await alLlegar(pool);
            if (acusar && m.topico === 'apm/mes/turno' && hecho.tipo === 'registro_turno' && hecho.acuse) await encolarAcuse(pool, hecho.id);
            if (hecho.tipo === 'registro_orden' && ['nuevo', 'corregido', 'repetido'].includes(hecho.estado)) await alCerrarOrden(hecho.id, (json(m.texto) || {}).estado);
        } catch (e) {
            hecho = { estado: 'error', motivos: [e.message] };
        }
        if (hecho.estado === 'error') {
            if (!falloAvisado) { registrar('[MES] no pude guardar lo que llegó del SCADA; lo vuelvo a intentar: ' + (hecho.motivos || []).join('; ')); falloAvisado = true; }
            return false;
        }
        falloAvisado = false;
        if (hecho.estado === 'rechazado') { invalido(m.topico, (hecho.motivos || ['no es un registro válido'])[0], m.retenido); return true; }
        if (hecho.tipo !== GUARDAR[m.topico]) { anotar(m.topico, `Llegó ${hecho.id}, que no es de este tópico; se guardó como ${hecho.tipo}`, m.retenido); return true; }
        const que = hecho.tipo === 'registro_turno' ? 'Informe de turno' : 'Registro de orden';
        const como = { nuevo: 'guardado', repetido: 'ya estaba guardado', corregido: 'guardado: es una versión corregida' }[hecho.estado] || hecho.estado;
        estado.ultimo_informe = { en: ahora(), id: corto(hecho.id), que, como };
        anotar(m.topico, `${que} ${corto(hecho.id)}: ${como}`, m.retenido);
        return true;
    }

    async function reintentar() {
        while (pendientes.length && await guardar(pendientes[0])) pendientes.shift();
        estado.por_guardar = pendientes.length;
        if (!pendientes.length && reloj) { clearInterval(reloj); reloj = null; }
    }
    function dejarPendiente(m) {
        // el mismo mensaje retenido puede llegar otra vez al reconectar: no se acumula
        if (!pendientes.some((p) => p.topico === m.topico && p.texto === m.texto)) pendientes.push(m);
        if (pendientes.length > MAX_PENDIENTES) pendientes.shift();
        estado.por_guardar = pendientes.length;
        if (!reloj) { reloj = setInterval(() => { fila = fila.then(reintentar); }, reintentarMs); reloj.unref(); }
    }

    async function atender(topico, carga, retenido) {
        estado.recibidos++;
        if (estado.broker !== 'conectado') { estado.broker = 'conectado'; estado.broker_desde = ahora(); }
        const texto = Buffer.isBuffer(carga) ? carga.toString('utf8') : (typeof carga === 'string' ? carga : '');
        if (Buffer.byteLength(texto) > MAX_BYTES) return invalido(topico, 'es demasiado grande', retenido);

        if (topico === 'apm/scada/online') {
            const v = texto.trim();
            if (v !== '1' && v !== '0') return invalido(topico, 'se esperaba 1 o 0', retenido);
            const nuevo = v === '1' ? 'conectado' : 'apagado';
            if (estado.scada !== nuevo) { estado.scada = nuevo; estado.scada_desde = ahora(); alCambiarConexion(); }
            return anotar(topico, nuevo === 'conectado' ? 'El SCADA está conectado' : 'El SCADA se desconectó', retenido);
        }
        // un mensaje vacío borra uno retenido: no trae nada que mostrar
        if (!texto.trim()) return anotar(topico, 'Se borró el mensaje que estaba guardado', retenido);

        if (Object.hasOwn(GUARDAR, topico)) {
            const m = { topico, texto, retenido };
            if (pendientes.length || !(await guardar(m))) dejarPendiente(m);
            return null;
        }
        // el mismo desempeño llega como informe de turno: nunca se usan los dos para el mismo dato
        if (topico === 'apm/mes/b2mml/desempeno') return anotar(topico, 'Desempeño en B2MML (no se usa: es el mismo dato del informe de turno)', retenido);

        const d = json(texto);
        if (topico === TOPICO_ACUSE && d && activa && d.emisor === destino.cliente) {
            return anotar(topico, `Volvió el acuse que mandó este MES (${corto(d.id)})`, retenido);
        }
        // lo que publica este MES vuelve por la suscripción: no es de «otro MES»
        if (DE_UN_MES.includes(topico) && d && activa && d.emisor === destino.cliente) {
            return anotar(topico, `Volvió el pedido que mandó este MES (${corto(d.id)})`, retenido);
        }
        if (DE_UN_MES.includes(topico)) {
            estado.otro_mes = { en: ahora(), topico, retenido: !!retenido };
            return anotar(topico, `Mensaje que solo manda un MES${d && corto(d.id) ? ` (${corto(d.id)})` : ''}. Este MES no lo envió`, retenido);
        }
        if (!d) return invalido(topico, 'no es un mensaje que el MES entienda', retenido);
        if (Object.hasOwn(DE_ESTADO, topico)) {
            const motivos = Array.isArray(d.motivos) ? d.motivos : Array.isArray(d.avisos) ? d.avisos : [];
            // la respuesta a una solicitud llega en «respuesta»; las órdenes y los paros, en «estado»
            const dicho = topico === 'apm/mes/solicitud/resp' ? d.respuesta : d.estado;
            anotar(topico, `${DE_ESTADO[topico]} ${corto(d.id) || 'sin número'}: ${estadoLegible(dicho) || 'sin estado'}${motivos.length ? ` (${corto(motivos[0], 100)})` : ''}`, retenido);
            try { await alResponder(topico, d, !!retenido); } catch (e) { registrar('[MES] no pude anotar una respuesta del SCADA: ' + e.message); }
            return null;
        }
        if (topico === 'apm/mes/orden/cola') {
            const lista = (Array.isArray(d.cola) ? d.cola : []).filter(esObjeto).slice(0, 20);
            estado.cola = {
                en: ahora(), vigente: corto(d.vigente) || null,
                en_espera: lista.map((x) => ({ id: corto(x.id) || 'sin número', meta: Number.isFinite(x.meta_piezas) ? x.meta_piezas : null }))
            };
            return anotar(topico, `Órdenes según el SCADA: ${estado.cola.vigente ? 'en curso ' + estado.cola.vigente : 'ninguna en curso'}, ${lista.length} en cola`, retenido);
        }
        return anotar(topico, 'Mensaje que el MES todavía no usa', retenido);
    }

    return {
        // un mensaje a la vez y en orden de llegada. Nunca falla hacia quien llama
        recibir(topico, carga, retenido = false) {
            if (!activa || typeof topico !== 'string') return fila;
            fila = fila.then(() => atender(topico, carga, retenido)).catch((e) => registrar('[MES] no pude atender un mensaje del SCADA: ' + e.message));
            return fila;
        },
        // «estado» es lo que dice el nodo de Node-RED: verde conectado, amarillo conectando, rojo sin broker
        broker(color) {
            if (!activa) return;
            const nuevo = { green: 'conectado', yellow: 'conectando', red: 'sin_broker' }[color];
            if (!nuevo || nuevo === estado.broker) return;
            // «conectando» después de «sin broker» son los reintentos: se sigue mostrando que no hay broker
            if (nuevo === 'conectando' && estado.broker === 'sin_broker') return;
            estado.broker = nuevo; estado.broker_desde = ahora();
            // sin broker no se sabe cómo está el SCADA: no se muestra el último valor como si fuera de ahora
            if (nuevo !== 'conectado') { estado.scada = null; estado.scada_desde = null; }
            alCambiarConexion();
        },
        // Lo que el flujo le manda al nodo MQTT al arrancar. Primero suscribir y después conectar: así lo que el broker
        // tenía guardado para el MES no llega antes de que haya quién lo reciba
        ordenesDeConexion() {
            if (!activa) return [];
            return [
                { action: 'subscribe', topic: TOPICOS.map((topic) => ({ topic, qos: 1 })) },
                { action: 'connect', broker: { broker: destino.equipo, port: String(destino.puerto), clientid: destino.cliente, cleansession: destino.temporal,
                    ...(estado.usuario ? { username: estado.usuario, password: destino.claves.clave } : {}) } }
            ];
        },
        estado: () => ({ ...estado, ultimos: [...estado.ultimos] }),
        // nunca fallan hacia el flujo: si la base no contesta, se intenta en la siguiente vuelta
        acusesPorEnviar: () => acusesPorEnviar().catch((e) => { registrar('[MES] no pude preparar los acuses: ' + e.message); return []; }),
        acuseEnviado: (envio) => acuseEnviado(String(envio || '')).catch((e) => registrar('[MES] no pude anotar un acuse enviado: ' + e.message)),
        acuses,
        reintentar: () => { fila = fila.then(reintentar); return fila; },
        async detener() { if (reloj) { clearInterval(reloj); reloj = null; } await fila; }
    };
}

module.exports = { crearEscucha, configuracion, TOPICOS, TOPICO_ACUSE };
