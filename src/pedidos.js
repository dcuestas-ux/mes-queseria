// Lo que el MES le PIDE al SCADA: órdenes de producción, paros programados y solicitudes de PARO. El MES pide; quien
// decide qué pone en movimiento un equipo es el operador. El SCADA actual no arranca órdenes solo; la práctica con
// simulador y los flujos anteriores al cambio sí tienen un modo automático, y el MES no puede saber cuál está corriendo.
// Reglas de seguridad:
//   · nada sale solo: cada pedido sale por un clic de una persona, UNA sola vez, y no se reenvía por su cuenta;
//   · el envío está APAGADO cada vez que se abre el MES; lo enciende el jefe, y se apaga si se pierde el broker o el SCADA;
//   · un pedido que no sale en 30 s queda como «No salió» y no se publica después;
//   · las órdenes van siempre en cola (nunca reemplazan la vigente) y nada se deja retenido en el broker;
//   · si el SCADA perdió un pedido (se reinició), el MES no puede saberlo: una persona que lo revisó allá lo vuelve a
//     enviar o lo cierra en el MES con su motivo. Cerrarlo no publica nada. Si el SCADA después habla de él, manda el SCADA;
//   · nunca se manda el mensaje vacío, que le retira al SCADA la orden vigente, sea cual sea.
'use strict';
const { enTransaccion, Rechazo, texto, horaEscrita, vacio, diaDePlanta, horaDePlanta } = require('./comun');

const ESPERA_SALIDA_MS = 30000;              // si no sale en este tiempo, ya no sale
const ESPERA_RESPUESTA_MS = 15000;           // sin respuesta del SCADA: se dice
// una solicitud de PARO es distinta: el SCADA no avisa que la recibió, contesta cuando el operador decide o cuando
// vence a los 5 min (lo revisa cada 10 s)
const ESPERA_SOLICITUD_MS = 5 * 60000 + 30000;
const TOPICOS_PEDIDO = ['apm/mes/orden', 'apm/mes/paro', 'apm/mes/solicitud'];       // el orden es el de las salidas del flujo
const PRODUCTOS_E16 = ['Q1', 'Q2'];          // la mozzarella no pasa por la E16
const MAX_LOTES = 10;
const MAX_PIEZAS_PRUEBA = 200;
const PIEZAS_JORNADA_SIMULADA = 24;          // 90_sim_jornada marca este tamaño como «no es de prueba»: no le pone aviso
const CICLO_S = 6;
const TIPOS_PARO = { CIP: 'Lavado CIP', CAMBIO: 'Cambio de formato o producto', MANTENIMIENTO: 'Mantenimiento preventivo',
    DESCANSO: 'Descanso o alimentación', REUNION: 'Reunión de turno', OTRO: 'Otro paro planeado' };
const FINALES = ['COMPLETADA', 'CERRADA_INCOMPLETA', 'RETIRADA', 'REEMPLAZADA'];
const AVANCE = { PLANEADA: 0, LIBERADA: 1, EN_CURSO: 2, CUMPLIDA: 3, COMPLETADA: 4, CERRADA_INCOMPLETA: 4, RETIRADA: 4, REEMPLAZADA: 4 };
// estados en los que el MES todavía espera algo de la orden
const ABIERTAS = ['LIBERADA', 'EN_CURSO', 'CUMPLIDA'];
const NO_SE_REENVIA = {
    CUMPLIDA: 'El SCADA ya contó la meta completa: no se vuelve a enviar. Si la perdió, ciérrala en el MES',
    PLANEADA: 'El SCADA la rechazó: corrige lo que dijo y envía una orden nueva',
    PERDIDA: 'Esa orden ya está cerrada en el MES: si todavía se necesita, envía una orden nueva'
};
// un mensaje que el broker tenía guardado y es anterior a lo último que se hizo con el pedido no se toma como respuesta
const MARGEN_GUARDADO_MS = 10000;

const esObjeto = (x) => !!x && typeof x === 'object' && !Array.isArray(x);
const RAROS = /[\p{Cc}\p{Zl}\p{Zp}<>]/gu;
const corto = (x, n = 60) => (typeof x === 'string' || typeof x === 'number' ? String(x).replace(RAROS, ' ').trim().slice(0, n) : '');
const entero = (x, min, max, mensaje) => {
    const n = Number(x);
    if (vacio(x) || !Number.isInteger(n) || n < min || n > max) throw new Rechazo(mensaje);
    return n;
};
const puede = (sesion, roles, que) => { if (!sesion.roles.some((r) => roles.includes(r))) throw new Rechazo(que); };
const QUIEN = { orden: ['JQ'], paro: ['JQ'], solicitud: ['JQ', 'CA'], encender: ['JQ'] };

// una hora de «ahora o después»: vacía es ahora; un poco pasada (mientras se llenaba el formulario) cuenta como ahora
function horaDesdeAhora(x, ahora, que) {
    if (vacio(x)) return null;
    const d = horaEscrita(x);
    if (d.getTime() < ahora.getTime() - 2 * 60000) throw new Rechazo(`${que} ya pasó: el SCADA no cuenta nada hacia atrás`);
    if (d.getTime() > ahora.getTime() + 7 * 86400000) throw new Rechazo(`${que} está a más de una semana`);
    return d.getTime() > ahora.getTime() ? d : null;
}

// ───────── armar cada pedido (funciones puras: lo que se muestra antes de enviar es lo que se envía) ─────────
function armarOrden(d, ctx) {
    const { ahora, producto, receta, pesoMinimo } = ctx;
    if (!producto || !PRODUCTOS_E16.includes(producto.id)) throw new Rechazo('Escoge el queso: la E16 solo empaca campesino y doble crema');
    if (!receta || !receta.piezas_esperadas) throw new Rechazo(`Calidad todavía no ha aprobado la receta de ${producto.nombre}: sin receta aprobada no se envía la orden`);
    if (!pesoMinimo) throw new Rechazo('Ese queso no tiene especificación de peso');
    const lotes = entero(d.lotes, 1, MAX_LOTES, `Los lotes son un número entero de 1 a ${MAX_LOTES}`);
    const prueba = d.prueba === true;
    const piezas = prueba ? entero(d.piezas, 1, MAX_PIEZAS_PRUEBA, `El lote de prueba tiene de 1 a ${MAX_PIEZAS_PRUEBA} piezas`) : receta.piezas_esperadas;
    if (prueba && piezas === PIEZAS_JORNADA_SIMULADA) {
        throw new Rechazo(`No uses ${PIEZAS_JORNADA_SIMULADA} piezas: es el tamaño de la jornada simulada del SCADA, que no le pone el aviso de lote de prueba`);
    }
    const inicio = horaDesdeAhora(d.inicio, ahora, 'La hora en que el queso estará listo') || ahora;
    let fin = null;
    if (!vacio(d.fin)) {
        fin = horaEscrita(d.fin);
        if (fin <= inicio) throw new Rechazo('La hora de entrega debe ser posterior a la hora en que el queso estará listo');
    }
    const nota = corto(d.nota, 140);
    const meta = lotes * piezas;
    const cuerpo = {
        linea: 'E16', producto_id: producto.id, producto: producto.nombre, receta: `${receta.id}-v${receta.version}`,
        ...(producto.tina ? { tina: producto.tina } : {}), piezas_por_lote: piezas, peso_minimo_g: pesoMinimo,
        inicio: inicio.toISOString(), ...(fin ? { fin: fin.toISOString() } : {}), ...(nota ? { nota } : {}),
        cola: true, prioridad: d.urgente === true ? 1 : 5
    };
    const avisos = [
        'El SCADA actual no arranca órdenes solo: la línea la arranca el operador. La práctica con simulador y los flujos antiguos tienen un modo automático que puede arrancarla 30 s después de su hora, si llega sin avisos. El MES no puede saber cuál está corriendo.',
        `Al quedar en curso, el SCADA le envía a la línea y al robot el producto y el lote, y a la línea el peso mínimo (${pesoMinimo} g).`
    ];
    if (inicio > ahora) avisos.push(`Es para el ${horaDePlanta(inicio)}: avisa al operador que no la arranque antes.`);
    if (prueba) avisos.push('Lote de prueba: lo normal es que el SCADA lo acepte con aviso. Sigue siendo una orden real: el operador puede arrancarla.');
    const necesita = meta * (ctx.cicloS || CICLO_S);
    if (fin && (fin - inicio) / 1000 < necesita) {
        avisos.push(`La ventana no alcanza: ${meta.toLocaleString('es-CO')} piezas necesitan al menos ${Math.ceil(necesita / 60)} min sin ninguna pérdida.`);
    }
    if (ctx.vigente) avisos.push(`El SCADA dijo que tiene en curso ${ctx.vigente}: esta espera en la cola y no la reemplaza.`);
    else if (ctx.aceptada) {
        avisos.push(`El SCADA aceptó ${ctx.aceptada} como orden en curso y no ha avisado que se cerrara: si la sigue teniendo, esta espera en la cola y no la reemplaza. Si el SCADA se reinició, ya no la tiene y esta quedaría en curso al llegar.`);
    } else avisos.push('El SCADA no ha dicho que tenga una orden en curso: si no la tiene, esta queda en curso al llegar.');
    return { cuerpo, avisos, lotes, piezas, meta, inicio, fin };
}

function armarParo(d, ctx) {
    const tipo = String(d.tipo || '');
    if (!Object.hasOwn(TIPOS_PARO, tipo)) throw new Rechazo('Escoge el tipo de paro');
    const duracion = entero(d.duracion_min, 1, 480, 'La duración va de 1 a 480 minutos');
    const motivo = texto(d.motivo, 'el motivo', 140).replace(RAROS, ' ');
    if (motivo.length < 5) throw new Rechazo('Escribe el motivo del paro (al menos 5 letras)');
    const inicio = horaDesdeAhora(d.inicio, ctx.ahora, 'La hora del paro');
    const cuerpo = { tipo, ...(inicio ? { inicio: inicio.toISOString() } : {}), duracion_min: duracion, motivo };
    const avisos = [
        'El SCADA NO detiene ningún equipo: solo deja de contar contra el OEE el tiempo que la línea esté parada en ese rato.',
        inicio ? `Empieza el ${horaDePlanta(inicio)} y dura ${duracion} min.` : `Empieza apenas llegue al SCADA y dura ${duracion} min.`,
        'Lo que se pase de lo previsto vuelve a contar como paro.'
    ];
    return { cuerpo, avisos };
}

function armarSolicitud(d) {
    const motivo = corto(d.motivo, 140);
    if (motivo.length < 10) throw new Rechazo('Escribe por qué hay que parar (al menos 10 letras): el operador lo leerá');
    return {
        cuerpo: { accion: 'PARO', motivo, origen: 'MES' },
        avisos: ['Esto NO detiene la línea: le aparece al operador en el SCADA, que la acepta o la rechaza. Si no responde, vence a los 5 minutos.',
            'Si es urgente por seguridad de las personas, no esperes esto: se usa el paro de emergencia de la celda.']
    };
}

// ───────── qué quiere decir cada respuesta del SCADA ─────────
function interpretar(topico, d) {
    if (!esObjeto(d)) return null;
    const id = corto(d.id, 60);
    if (!id) return null;
    const lista = (x) => (Array.isArray(x) ? x.map((y) => corto(y, 200)).filter(Boolean).join(' · ') : '');
    const con = (t, extra) => (extra ? `${t}: ${extra}` : t).slice(0, 500);
    if (topico === 'apm/mes/solicitud/resp') {
        const r = String(d.respuesta || '');
        const textos = {
            // que el operador acepte no prueba que los equipos hayan parado
            ACEPTADA: 'El operador aceptó. Que la línea haya parado lo dice el equipo, no esta respuesta',
            RECHAZADA: con('Rechazada', corto(d.motivo, 200)), VENCIDA: 'Venció: el operador no respondió en 5 min', REEMPLAZADA: 'La reemplazó otra solicitud'
        };
        if (!Object.hasOwn(textos, r)) return null;
        return { id, estado: r, resultado: r === 'ACEPTADA' ? 'ACEPTADO' : r === 'VENCIDA' ? 'SIN_RESPUESTA' : 'RECHAZADO', detalle: textos[r], orden: null };
    }
    const e = String(d.estado || '');
    if (topico === 'apm/mes/paro/estado') {
        const por = { TIEMPO_PREVISTO: 'se cumplió su tiempo', OPERADOR: 'lo terminó el operador', MES: 'lo retiró el MES', NO_APLICADO: 'venció sin aplicarse' }[d.por] || corto(d.por, 40);
        const textos = { PROGRAMADO: con('Programado en el SCADA', lista(d.avisos)), INICIADO: con('En curso', lista(d.avisos)), TERMINADO: con('Terminado', por),
            RETIRADO: 'Retirado', RECHAZADO: con('Rechazado', lista(d.motivos)) };
        if (!Object.hasOwn(textos, e)) return null;
        return { id, estado: e, resultado: e === 'RECHAZADO' ? 'RECHAZADO' : 'ACEPTADO', detalle: textos[e], orden: null };
    }
    if (topico !== 'apm/mes/orden/estado') return null;
    const avisos = lista(d.avisos);
    const mapa = {
        ACEPTADA: ['Aceptada: queda en curso', 'EN_CURSO'], ACEPTADA_CON_AVISO: [con('Aceptada con aviso: queda en curso', avisos), 'EN_CURSO'],
        EN_COLA: [con(`En cola${Number.isInteger(d.posicion) ? ', puesto ' + d.posicion : ''}`, avisos), 'LIBERADA'],
        ACTIVADA: ['Pasó de la cola a estar en curso', 'EN_CURSO'], ACTIVADA_CON_AVISO: [con('Pasó de la cola a estar en curso, con aviso', avisos), 'EN_CURSO'],
        RECHAZADA: [con('Rechazada', lista(d.motivos)), 'PLANEADA'], CUMPLIDA: ['El SCADA contó la meta completa: falta que el operador la cierre', 'CUMPLIDA'],
        COMPLETADA: ['Cerrada y completa según el SCADA', 'COMPLETADA'], CERRADA_INCOMPLETA: ['Cerrada sin completar la meta', 'CERRADA_INCOMPLETA'],
        RETIRADA: ['Retirada', 'RETIRADA'], REEMPLAZADA: ['La reemplazó otra orden', 'REEMPLAZADA'], RETIRADA_DE_COLA: ['Sacada de la cola', 'RETIRADA']
    };
    if (!Object.hasOwn(mapa, e)) return null;
    return { id, estado: e, resultado: e === 'RECHAZADA' ? 'RECHAZADO' : 'ACEPTADO', detalle: mapa[e][0], orden: mapa[e][1] };
}

// el estado de la orden en el MES nunca va hacia atrás: el broker puede repetir un mensaje viejo
function siguienteEstado(actual, nuevo) {
    if (!nuevo || FINALES.includes(actual)) return null;
    // se había cerrado como perdida y el SCADA habla de ella: sí la tenía, y manda lo que él diga
    if (actual === 'PERDIDA') return nuevo === 'PLANEADA' ? null : nuevo;
    if (nuevo === 'PLANEADA') return actual === 'LIBERADA' ? 'PLANEADA' : null;        // rechazada: nunca llegó a la línea
    return AVANCE[nuevo] > AVANCE[actual] ? nuevo : null;
}

// ¿con esto un paro ya no está abierto? Cerrado en el MES, o el SCADA dijo que terminó, que se retiró o que no lo aceptó
const paroCerrado = (r) => r.estado === 'PERDIDO' || (r.fuente === 'SCADA' && /^(Terminado|Retirado|Rechazado)/.test(r.detalle || ''));

// ───────── el servicio ─────────
function crearPedidos({ base, destino = null, enlace, registrar = console.error, ahora = () => new Date() }) {
    const existe = !!destino && !destino.mal && destino.enviar === true && !destino.temporal;
    const llave = { encendido: false, por: null, desde: null, apagado: null };
    const salida = new Map();                       // envío → { salida, cuerpo, creado, entregado }
    let limpiado = null;

    function disponible() {
        if (!existe) return { puede: false, porque: 'En esta ejecución el MES no puede enviar pedidos al SCADA' };
        const e = enlace();
        if (e.broker !== 'conectado') return { puede: false, porque: 'No hay conexión con el broker' };
        if (e.scada !== 'conectado') return { puede: false, porque: 'El SCADA no está conectado: lo que se le mande se perdería' };
        return { puede: true, porque: '' };
    }
    const emisor = () => destino.cliente;

    async function anotar(db, envio, estado, fuente, detalle, persona = null) {
        await db.query('INSERT INTO mes.envio_resultado (envio, estado, fuente, persona, detalle) VALUES ($1, $2, $3, $4, $5)',
            [envio, estado, fuente, persona, detalle ? String(detalle).slice(0, 500) : null]);
    }
    const sinSalir = `NOT EXISTS (SELECT 1 FROM mes.envio_resultado r WHERE r.envio = e.id AND r.estado IN ('ENVIADO', 'FALLIDO'))`;
    async function fallar(envio, porque) {
        salida.delete(envio);
        try {
            await (await base()).query(`INSERT INTO mes.envio_resultado (envio, estado, fuente, detalle)
                SELECT e.id, 'FALLIDO', 'MES', $2 FROM mes.envio e WHERE e.id = $1 AND ${sinSalir}`, [envio, porque]);
        } catch (e) { registrar('[MES] no pude anotar un pedido que no salió: ' + e.message); }
    }
    // lo que quedó a medias de una ejecución anterior no se manda ahora: se dice y se deja
    function limpiarAnteriores() {
        if (!limpiado) {
            limpiado = (async () => {
                await (await base()).query(`INSERT INTO mes.envio_resultado (envio, estado, fuente, detalle)
                    SELECT e.id, 'FALLIDO', 'MES', 'El MES se cerró antes de confirmar que saliera: revisa en el SCADA antes de repetirlo'
                    FROM mes.envio e WHERE e.tipo <> 'ACUSE' AND ${sinSalir} AND NOT (e.id::text = ANY($1))`, [[...salida.keys()]]);
            })().catch((e) => { limpiado = null; throw e; });
        }
        return limpiado;
    }

    // ── el interruptor ──
    async function apagar(porque) {
        if (!llave.encendido) return;
        Object.assign(llave, { encendido: false, por: null, desde: null, apagado: { en: ahora(), porque } });
        // lo que no se había entregado al nodo que publica ya no sale
        for (const [envio, m] of [...salida]) if (!m.entregado) await fallar(envio, `No salió: ${porque}`);
    }
    // se llama cada vez que cambia la conexión: sin broker o sin SCADA, el envío se apaga solo
    async function vigilar() {
        const d = disponible();
        if (llave.encendido && !d.puede) await apagar(`se apagó solo (${d.porque.toLowerCase()})`);
    }
    async function encender(sesion, d) {
        puede(sesion, QUIEN.encender, 'El envío al SCADA lo enciende el jefe de quesería');
        if (!d || d.confirmo !== true) throw new Rechazo('Marca que sabes qué SCADA está corriendo y qué equipos hay conectados');
        const x = disponible();
        if (!x.puede) throw new Rechazo(x.porque);
        await limpiarAnteriores();
        Object.assign(llave, { encendido: true, por: sesion.nombre || 'el jefe de quesería', desde: ahora(), apagado: null });
    }
    async function exigirEnvio() {
        await vigilar();
        if (!llave.encendido) throw new Rechazo('El envío al SCADA está apagado: enciéndelo primero');
        await limpiarAnteriores();
    }

    // ── lo que se necesita para armar una orden ──
    async function contexto(db, productoId) {
        const producto = (await db.query('SELECT id::text AS id, nombre, tina::text AS tina FROM mes.producto WHERE id = $1', [String(productoId || '')])).rows[0] || null;
        const receta = producto ? (await db.query(`SELECT id::text AS id, version, piezas_esperadas FROM mes.receta WHERE producto = $1 AND estado = 'aprobada'
            ORDER BY version DESC LIMIT 1`, [producto.id])).rows[0] || null : null;
        const peso = producto ? (await db.query('SELECT rechazo_linea_g::float8 AS g FROM mes.especificacion_peso WHERE producto = $1 ORDER BY version DESC LIMIT 1', [producto.id])).rows[0] : null;
        const turno = (await db.query(`SELECT contenido ->> 'ciclo_ideal_s' AS c FROM mes.mensaje_vigente WHERE tipo = 'registro_turno'
            ORDER BY contenido ->> 'inicio' DESC LIMIT 1`)).rows[0];
        const ciclo = turno && Number(turno.c) > 0 ? Number(turno.c) : CICLO_S;
        return { ahora: ahora(), producto, receta, pesoMinimo: peso ? peso.g : null, cicloS: ciclo, ...(await enCurso(db)) };
    }
    // Qué orden puede tener en curso el SCADA. Su mensaje de la cola no cambia cuando una orden entra directo en curso
    // ni, a veces, cuando se cierra: por eso se cruza con lo que el MES sabe de las órdenes que él mandó
    async function enCurso(db) {
        const dicha = (enlace().cola || {}).vigente || null;
        const cerrada = dicha && (await db.query('SELECT 1 FROM mes.orden WHERE id::text = $1 AND estado::text = ANY($2)', [dicha, [...FINALES, 'PERDIDA']])).rowCount;
        const mia = (await db.query(`SELECT o.id::text AS id FROM mes.orden o WHERE o.estado::text IN ('EN_CURSO', 'CUMPLIDA')
            AND EXISTS (SELECT 1 FROM mes.envio e WHERE e.tipo = 'ORDEN' AND e.cuerpo ->> 'id' = o.id::text) ORDER BY o.id DESC LIMIT 1`)).rows[0];
        return { vigente: cerrada ? null : dicha, aceptada: mia ? mia.id : null };
    }

    // ── enviar ──
    // el número siguiente del día, con una M para no chocar con los que pone el SCADA
    async function numero(c, prefijo, tipo) {
        const r = await c.query(`SELECT count(DISTINCT e.cuerpo ->> 'id')::int AS n FROM mes.envio e WHERE e.tipo = $1 AND e.cuerpo ->> 'id' LIKE $2`, [tipo, prefijo + '%']);
        return prefijo + String(r.rows[0].n + 1).padStart(2, '0');
    }
    async function guardarEnvio(c, id, tipo, topico, cuerpo, persona) {
        await c.query('INSERT INTO mes.envio (id, tipo, topico, cuerpo, persona) VALUES ($1, $2, $3, $4::jsonb, $5)', [id, tipo, topico, JSON.stringify(cuerpo), persona]);
        return { envio: id, salida: TOPICOS_PEDIDO.indexOf(topico), cuerpo };
    }
    const poner = (p) => salida.set(p.envio, { salida: p.salida, cuerpo: p.cuerpo, creado: ahora().getTime(), entregado: false });
    const hoy = () => diaDePlanta(ahora()).replace(/-/g, '');

    async function enviarOrden(pool, sesion, d) {
        puede(sesion, QUIEN.orden, 'Las órdenes las envía el jefe de quesería');
        await exigirEnvio();
        const pedido = await enTransaccion(pool, async (c) => {
            const a = armarOrden(d, await contexto(c, d.producto));
            const id = await numero(c, `OP-${hoy()}-M`, 'ORDEN');
            const prefijo = `B-${a.cuerpo.producto_id}-M${hoy().slice(2)}-`;
            const ya = (await c.query('SELECT count(*)::int AS n FROM mes.lote_programado WHERE id LIKE $1', [prefijo + '%'])).rows[0].n;
            const lotes = Array.from({ length: a.lotes }, (_, i) => prefijo + (ya + i + 1));
            const receta = a.cuerpo.receta.match(/^(.*)-v(\d+)$/);
            await c.query(`INSERT INTO mes.orden (id, producto, receta, receta_version, estado, inicio_prog, fin_prog, prioridad)
                VALUES ($1, $2, $3, $4, 'LIBERADA', $5, $6, $7)`,
                [id, a.cuerpo.producto_id, receta[1], Number(receta[2]), a.inicio.toISOString(), a.fin ? a.fin.toISOString() : null, a.cuerpo.prioridad]);
            for (const l of lotes) await c.query('INSERT INTO mes.lote_programado (id, orden, piezas) VALUES ($1, $2, $3)', [l, id, a.piezas]);
            return guardarEnvio(c, `ORD-${id}-1`, 'ORDEN', 'apm/mes/orden', { id, ...a.cuerpo, lotes, emisor: emisor() }, sesion.persona);
        });
        poner(pedido);
        return pedido.cuerpo.id;
    }

    async function enviarParo(pool, sesion, d) {
        puede(sesion, QUIEN.paro, 'Los paros programados los envía el jefe de quesería');
        await exigirEnvio();
        const pedido = await enTransaccion(pool, async (c) => {
            const a = armarParo(d, { ahora: ahora() });
            const id = await numero(c, `PP-${hoy()}-M`, 'PARO_PROGRAMADO');
            return guardarEnvio(c, `PARO-${id}-1`, 'PARO_PROGRAMADO', 'apm/mes/paro', { id, ...a.cuerpo, emisor: emisor() }, sesion.persona);
        });
        poner(pedido);
        return pedido.cuerpo.id;
    }

    async function pedirParo(pool, sesion, d) {
        puede(sesion, QUIEN.solicitud, 'Pedir un paro lo hacen la jefatura de quesería o Calidad');
        await exigirEnvio();
        const pedido = await enTransaccion(pool, async (c) => {
            const a = armarSolicitud(d);
            const id = await numero(c, `SOL-${hoy()}-M`, 'SOLICITUD');
            return guardarEnvio(c, `${id}-1`, 'SOLICITUD', 'apm/mes/solicitud', { id, ...a.cuerpo, emisor: emisor() }, sesion.persona);
        });
        poner(pedido);
        return pedido.cuerpo.id;
    }

    // Sacar de la cola, y solo de la cola: la orden en curso se maneja en el SCADA
    async function retirarDeCola(pool, sesion, d) {
        puede(sesion, QUIEN.orden, 'Las órdenes las retira el jefe de quesería');
        await exigirEnvio();
        const id = String(d.orden || '').slice(0, 60);
        const cola = enlace().cola;
        if (!cola || cola.vigente === id || !cola.en_espera.some((x) => x.id === id)) {
            throw new Rechazo('Solo se puede sacar una orden que el SCADA tenga en la cola. La que está en curso se maneja en el SCADA');
        }
        const pedido = await enTransaccion(pool, async (c) => {
            if (!(await c.query('SELECT 1 FROM mes.orden WHERE id::text = $1', [id])).rowCount) throw new Rechazo('El MES solo retira las órdenes que él envió');
            const n = (await c.query(`SELECT count(*)::int AS n FROM mes.envio WHERE tipo = 'RETIRO' AND cuerpo ->> 'id' = $1`, [id])).rows[0].n;
            return guardarEnvio(c, `RET-${id}-${n + 1}`, 'RETIRO', 'apm/mes/orden', { id, retirar: true, emisor: emisor() }, sesion.persona);
        });
        poner(pedido);
    }

    async function retirarParo(pool, sesion, d) {
        puede(sesion, QUIEN.paro, 'Los paros programados los retira el jefe de quesería');
        await exigirEnvio();
        const id = String(d.paro || '').slice(0, 60);
        const pedido = await enTransaccion(pool, async (c) => {
            if (!(await c.query(`SELECT 1 FROM mes.envio WHERE tipo = 'PARO_PROGRAMADO' AND cuerpo ->> 'id' = $1`, [id])).rowCount) throw new Rechazo('Ese paro no lo envió este MES');
            const n = (await c.query(`SELECT count(*)::int AS n FROM mes.envio WHERE tipo = 'RETIRO' AND cuerpo ->> 'id' = $1`, [id])).rows[0].n;
            return guardarEnvio(c, `RET-${id}-${n + 1}`, 'RETIRO', 'apm/mes/paro', { id, retirar: true, emisor: emisor() }, sesion.persona);
        });
        poner(pedido);
    }

    async function enviosDe(c, tipo, id) {
        return (await c.query(`SELECT e.id::text AS id, e.cuerpo,
                EXISTS (SELECT 1 FROM mes.envio_resultado r WHERE r.envio = e.id AND r.fuente = 'SCADA') AS contestado,
                EXISTS (SELECT 1 FROM mes.envio_resultado r WHERE r.envio = e.id AND r.estado IN ('ENVIADO', 'FALLIDO')) AS terminado
            FROM mes.envio e WHERE e.tipo = $1 AND e.cuerpo ->> 'id' = $2 ORDER BY e.en, e.id`, [tipo, id])).rows;
    }
    const estadoDeOrden = async (c, id) => (await c.query('SELECT estado FROM mes.orden WHERE id::text = $1 FOR UPDATE', [id])).rows[0]?.estado || null;

    // Volver a enviar una orden. Lo decide una persona: si el SCADA se reinició, la haría completa otra vez, desde cero.
    // Si el SCADA ya había contestado, además hay que confirmar que la perdió
    async function reenviar(pool, sesion, d) {
        puede(sesion, QUIEN.orden, 'Las órdenes las envía el jefe de quesería');
        await exigirEnvio();
        if (d.confirmo !== true) throw new Rechazo('Confirma que revisaste en el SCADA que no la tiene ni la produjo');
        const id = String(d.orden || '').slice(0, 60);
        const pedido = await enTransaccion(pool, async (c) => {
            const estado = await estadoDeOrden(c, id);
            const envios = await enviosDe(c, 'ORDEN', id);
            if (!envios.length) throw new Rechazo('Esa orden no la envió este MES');
            if (!envios[envios.length - 1].terminado) throw new Rechazo('Todavía está saliendo: espera unos segundos');
            if (!['LIBERADA', 'EN_CURSO'].includes(estado)) throw new Rechazo(NO_SE_REENVIA[estado] || 'Esa orden ya terminó: no se vuelve a enviar');
            if (envios.some((x) => x.contestado)) {
                if (d.perdida !== true) throw new Rechazo('El SCADA ya contestó sobre esa orden: solo se vuelve a enviar si confirmas que la perdió');
                // vuelve a quedar esperando: lo que el SCADA conteste ahora es lo que vale
                if (estado !== 'LIBERADA') await c.query("UPDATE mes.orden SET estado = 'LIBERADA' WHERE id::text = $1", [id]);
            }
            return guardarEnvio(c, `ORD-${id}-${envios.length + 1}`, 'ORDEN', 'apm/mes/orden', { ...envios[envios.length - 1].cuerpo, emisor: emisor() }, sesion.persona);
        });
        poner(pedido);
    }

    // Cerrar en el MES un pedido que el SCADA perdió. No publica nada, así que no necesita el envío encendido
    async function cerrarPerdido(pool, sesion, d) {
        const tipo = d.tipo === 'orden' ? 'ORDEN' : d.tipo === 'paro' ? 'PARO_PROGRAMADO' : null;
        if (!tipo) throw new Rechazo('Solo se cierran así las órdenes y los paros programados');
        puede(sesion, QUIEN[d.tipo], 'Un pedido que el SCADA perdió lo cierra el jefe de quesería');
        if (d.confirmo !== true) throw new Rechazo('Confirma que revisaste en el SCADA que ya no lo tiene');
        const motivo = texto(d.motivo, 'el motivo', 300).replace(RAROS, ' ').trim();
        if (motivo.length < 10) throw new Rechazo('Escribe qué pasó (al menos 10 letras)');
        const id = String(d.pedido || '').slice(0, 60);
        if (existe) await limpiarAnteriores();
        await enTransaccion(pool, async (c) => {
            const estado = tipo === 'ORDEN' ? await estadoDeOrden(c, id) : null;
            const envios = await enviosDe(c, tipo, id);
            if (!envios.length) throw new Rechazo('Ese pedido no lo envió este MES');
            const ultimo = envios[envios.length - 1];
            if (!ultimo.terminado) throw new Rechazo('Todavía está saliendo: espera unos segundos');
            if (tipo === 'ORDEN') {
                if (!ABIERTAS.includes(estado)) throw new Rechazo(estado === 'PERDIDA' ? 'Esa orden ya está cerrada en el MES' : 'Esa orden ya no está abierta: no hay nada que cerrar');
            } else {
                // un paro está cerrado si ya se cerró aquí o si lo último que dijo el SCADA fue que acabó o que no lo aceptó
                const ultima = (await c.query(`SELECT r.estado, r.fuente, r.detalle FROM mes.envio_resultado r JOIN mes.envio e ON e.id = r.envio
                    WHERE e.tipo = 'PARO_PROGRAMADO' AND e.cuerpo ->> 'id' = $1 AND (r.fuente = 'SCADA' OR r.estado = 'PERDIDO') ORDER BY r.num DESC LIMIT 1`, [id])).rows[0];
                if (ultima && paroCerrado(ultima)) throw new Rechazo('Ese paro ya no está abierto: no hay nada que cerrar');
            }
            await c.query(`INSERT INTO mes.envio_resultado (envio, estado, fuente, persona, detalle) VALUES ($1, 'PERDIDO', 'PERSONA', $2, $3)`,
                [ultimo.id, sesion.persona, `Cerrado en el MES por ${sesion.nombre || 'el jefe de quesería'}: ${motivo}`.slice(0, 500)]);
            if (tipo === 'ORDEN') await c.query("UPDATE mes.orden SET estado = 'PERDIDA' WHERE id::text = $1", [id]);
        });
    }

    // ── lo que el flujo publica ──
    async function porEnviar() {
        await vigilar();
        if (!existe) return [];
        await limpiarAnteriores();
        const t = ahora().getTime();
        const lista = [];
        for (const [envio, m] of [...salida]) {
            if (t - m.creado >= ESPERA_SALIDA_MS) {
                await fallar(envio, m.entregado ? 'No se confirmó que saliera: revisa en el SCADA antes de repetirlo' : 'No salió a tiempo');
            } else if (!m.entregado) {
                if (!llave.encendido) await fallar(envio, 'No salió: el envío se apagó');
                else { m.entregado = true; lista.push({ salida: m.salida, envio, payload: JSON.stringify(m.cuerpo) }); }   // se entrega UNA vez
            }
        }
        return lista;
    }
    async function confirmado(envio) {
        if (!salida.has(envio)) return;
        salida.delete(envio);
        await (await base()).query(`INSERT INTO mes.envio_resultado (envio, estado, fuente, detalle)
            SELECT e.id, 'ENVIADO', 'MES', 'El broker lo recibió' FROM mes.envio e WHERE e.id = $1 AND ${sinSalir}`, [envio]);
    }

    // ── lo que contesta el SCADA ──
    async function envioDe(db, tipo, id, topico = null) {
        return (await db.query(`SELECT e.id::text AS id FROM mes.envio e WHERE e.tipo = $1 AND e.cuerpo ->> 'id' = $2 AND ($3::text IS NULL OR e.topico = $3)
            ORDER BY e.en DESC, e.id DESC LIMIT 1`, [tipo, id, topico])).rows[0] || null;
    }
    async function retiroSinContestar(db, id, topico) {
        return (await db.query(`SELECT e.id::text AS id FROM mes.envio e WHERE e.tipo = 'RETIRO' AND e.cuerpo ->> 'id' = $1 AND e.topico = $2
            AND NOT EXISTS (SELECT 1 FROM mes.envio_resultado r WHERE r.envio = e.id AND r.fuente = 'SCADA') ORDER BY e.en DESC, e.id DESC LIMIT 1`, [id, topico])).rows[0] || null;
    }
    async function registrarRespuesta(db, envio, x) {
        // si el SCADA contestó, es que salió, aunque la confirmación del broker no haya llegado todavía
        salida.delete(envio);
        await db.query(`INSERT INTO mes.envio_resultado (envio, estado, fuente, detalle)
            SELECT e.id, 'ENVIADO', 'MES', 'Se sabe porque el SCADA contestó' FROM mes.envio e WHERE e.id = $1 AND NOT EXISTS
                (SELECT 1 FROM mes.envio_resultado r WHERE r.envio = e.id AND r.estado = 'ENVIADO')`, [envio]);
        const ya = await db.query(`SELECT 1 FROM mes.envio_resultado WHERE envio::text = $1 AND fuente = 'SCADA' AND estado = $2 AND detalle IS NOT DISTINCT FROM $3`,
            [envio, x.resultado, x.detalle]);
        if (ya.rowCount) return false;
        await anotar(db, envio, x.resultado, 'SCADA', x.detalle);
        return true;
    }
    async function actualizarOrden(db, id, nuevo) {
        const o = (await db.query('SELECT estado FROM mes.orden WHERE id::text = $1', [id])).rows[0];
        const sigue = o ? siguienteEstado(o.estado, nuevo) : null;
        if (sigue) await db.query('UPDATE mes.orden SET estado = $2 WHERE id = $1', [id, sigue]);
    }
    // El broker guarda el último estado de una orden y lo repite cada vez que el MES se conecta. Si es anterior a lo
    // último que se hizo con el pedido (enviarlo o cerrarlo aquí), habla de antes: no contesta nada
    async function esViejoGuardado(c, envio, d) {
        const dicho = Date.parse(d && d.ts);
        if (!Number.isFinite(dicho)) return false;
        const r = await c.query(`SELECT greatest(e.en, (SELECT max(x.en) FROM mes.envio_resultado x WHERE x.envio = e.id AND x.estado = 'PERDIDO')) AS corte
            FROM mes.envio e WHERE e.id = $1`, [envio]);
        return dicho < r.rows[0].corte.getTime() - MARGEN_GUARDADO_MS;
    }
    // solo se anota lo que contesta sobre pedidos de este MES; lo demás no es nuestro
    async function respuesta(topico, d, retenido = false) {
        const x = interpretar(topico, d);
        if (!x) return;
        const pool = await base();
        await enTransaccion(pool, async (c) => {
            const esOrden = topico === 'apm/mes/orden/estado';
            const salidaTopico = esOrden ? 'apm/mes/orden' : 'apm/mes/paro';
            if (topico === 'apm/mes/solicitud/resp') {
                const e = await envioDe(c, 'SOLICITUD', x.id);
                if (e) await registrarRespuesta(c, e.id, x);
                return;
            }
            if (retenido) {
                const principal = await envioDe(c, esOrden ? 'ORDEN' : 'PARO_PROGRAMADO', x.id);
                if (principal && await esViejoGuardado(c, principal.id, d)) return;
            }
            // «sacada», «retirado» o un «no» cuando hay un retiro esperando: es la respuesta al retiro
            const retiro = ['RETIRADA_DE_COLA', 'RETIRADO', 'RECHAZADA', 'RECHAZADO', 'TERMINADO'].includes(x.estado) ? await retiroSinContestar(c, x.id, salidaTopico) : null;
            if (retiro) {
                await registrarRespuesta(c, retiro.id, x);
                if (x.estado === 'RECHAZADA' || x.estado === 'RECHAZADO') return;          // lo rechazado fue el retiro
            }
            const e = await envioDe(c, esOrden ? 'ORDEN' : 'PARO_PROGRAMADO', x.id);
            if (!e) return;
            await registrarRespuesta(c, e.id, x);
            if (esOrden) await actualizarOrden(c, x.id, x.orden);
        });
    }
    // el registro de cierre de una orden (llega como informe, no como respuesta)
    async function cierreDeOrden(id, estado) {
        if (!FINALES.includes(estado)) return;
        const pool = await base();
        await enTransaccion(pool, async (c) => {
            const e = await envioDe(c, 'ORDEN', id);
            if (!e) return;
            await registrarRespuesta(c, e.id, { resultado: 'ACEPTADO', detalle: `Llegó su registro de cierre: ${estado.toLowerCase().replace(/_/g, ' ')}` });
            await actualizarOrden(c, id, estado);
        });
    }

    // ── lo que se muestra ──
    function resumir(f, t) {
        const delScada = f.resultados.filter((r) => r.fuente === 'SCADA');
        const enviado = f.resultados.find((r) => r.estado === 'ENVIADO');
        const fallo = f.resultados.find((r) => r.estado === 'FALLIDO');
        // lo que decide qué se muestra: la última palabra del SCADA o el cierre en el MES
        const decisivos = f.resultados.filter((r) => r.fuente === 'SCADA' || r.estado === 'PERDIDO');
        const u = decisivos[decisivos.length - 1];
        const perdido = f.resultados.some((r) => r.estado === 'PERDIDO');
        let estado, clase = 'PENDIENTE', sinRespuesta = false;
        if (u) {
            estado = u.estado !== 'PERDIDO' && perdido ? `Se había cerrado en el MES, pero el SCADA sí lo tenía. ${u.detalle}` : u.detalle;
            clase = u.estado === 'ACEPTADO' ? 'LIBERADO' : u.estado === 'RECHAZADO' ? 'RETENIDO' : 'PENDIENTE';
        } else if (fallo) { estado = fallo.detalle || 'No salió'; clase = 'RETENIDO'; }
        else if (!enviado) estado = 'Saliendo…';
        else if (t - Date.parse(enviado.en) > (f.tipo === 'SOLICITUD' ? ESPERA_SOLICITUD_MS : ESPERA_RESPUESTA_MS)) { estado = 'Sin respuesta del SCADA'; sinRespuesta = true; }
        else estado = f.tipo === 'SOLICITUD' ? 'Enviada: decide el operador (vence a los 5 min). El SCADA no avisa que la recibió' : 'Enviado: esperando al SCADA';
        return { estado, clase, sin_respuesta: sinRespuesta, contestado: delScada.length > 0, termino_de_salir: !!(enviado || fallo),
            cerrado_en_mes: !!u && u.estado === 'PERDIDO', ultima: u || null,
            historia: f.resultados.map((r) => ({ en: r.en, de: r.fuente, texto: r.detalle || r.estado })) };
    }
    async function panel(pool, sesion) {
        await vigilar();
        if (existe) await limpiarAnteriores();
        const t = ahora().getTime();
        const envios = (await pool.query(`SELECT e.id::text AS envio, e.tipo, e.topico, e.cuerpo, e.en, x.nombre AS persona,
                coalesce((SELECT jsonb_agg(jsonb_build_object('estado', r.estado, 'fuente', r.fuente, 'detalle', r.detalle, 'en', r.en) ORDER BY r.num)
                    FROM mes.envio_resultado r WHERE r.envio = e.id), '[]'::jsonb) AS resultados
            FROM mes.envio e LEFT JOIN mes.persona x ON x.id = e.persona WHERE e.tipo <> 'ACUSE' ORDER BY e.en DESC, e.id DESC LIMIT 120`)).rows;
        const estados = Object.fromEntries((await pool.query('SELECT id::text AS id, estado FROM mes.orden')).rows.map((o) => [o.id, o.estado]));
        const cola = enlace().cola;
        // de cada pedido se muestra el último envío; los retiros van dentro de lo que retiran
        const juntar = (tipo, topico) => {
            const por = new Map();
            for (const f of envios.filter((x) => x.tipo === tipo)) por.set(f.cuerpo.id, [...(por.get(f.cuerpo.id) || []), f]);
            return [...por.values()].map((todos) => {
                const f = todos[0];                                   // vienen del más reciente al más antiguo
                const r = envios.find((x) => x.tipo === 'RETIRO' && x.cuerpo.id === f.cuerpo.id && x.topico === topico);
                const { ultima, ...resumen } = resumir(f, t);
                // la historia cuenta todos los envíos, no solo el último
                const historia = [...todos].reverse().flatMap((x, i) => [
                    ...(i ? [{ en: x.en, de: 'PERSONA', texto: `Se volvió a enviar (${x.persona || 'sin nombre'})` }] : []), ...resumir(x, t).historia]);
                return { id: f.cuerpo.id, en: f.en, persona: f.persona, cuerpo: f.cuerpo, ...resumen, historia, ultima,
                    contestada: todos.some((x) => x.resultados.some((y) => y.fuente === 'SCADA')), retiro: r ? resumir(r, t) : null };
            }).slice(0, 15);
        };
        const ordenes = juntar('ORDEN', 'apm/mes/orden').map(({ ultima, ...o }) => {
            const estadoOrden = estados[o.id] || null;
            return { ...o, estado_orden: estadoOrden,
                en_cola: estadoOrden !== 'PERDIDA' && !!cola && cola.vigente !== o.id && cola.en_espera.some((x) => x.id === o.id),
                puede_reenviar: o.termino_de_salir && ['LIBERADA', 'EN_CURSO'].includes(estadoOrden),
                puede_cerrar: o.termino_de_salir && ABIERTAS.includes(estadoOrden) };
        });
        const paros = juntar('PARO_PROGRAMADO', 'apm/mes/paro').map(({ ultima, ...p }) => {
            const terminado = !!ultima && paroCerrado(ultima);
            return { ...p, terminado, puede_cerrar: p.termino_de_salir && !terminado };
        });
        const productos = [];
        for (const id of PRODUCTOS_E16) {
            const c = await contexto(pool, id);
            if (c.producto) productos.push({ id, nombre: c.producto.nombre, receta: c.receta ? `${c.receta.id} v${c.receta.version}` : null, piezas: c.receta ? c.receta.piezas_esperadas : null, peso_minimo_g: c.pesoMinimo });
        }
        return {
            disponible: disponible(), interruptor: { ...llave },
            permisos: Object.fromEntries(Object.entries(QUIEN).map(([k, v]) => [k, sesion.roles.some((r) => v.includes(r))])),
            productos, tipos_paro: Object.entries(TIPOS_PARO).map(([id, nombre]) => ({ id, nombre })),
            scada_dice: cola ? { en: cola.en, vigente: cola.vigente, en_espera: cola.en_espera } : null,
            ordenes, paros, solicitudes: juntar('SOLICITUD', 'apm/mes/solicitud').map(({ ultima, ...x }) => x)
        };
    }
    // lo que se va a enviar, para verlo antes de enviarlo. No guarda ni publica nada
    async function previa(pool, sesion, tipo, d) {
        if (tipo === 'orden') {
            puede(sesion, QUIEN.orden, 'Las órdenes las envía el jefe de quesería');
            const a = armarOrden(d, await contexto(pool, d.producto));
            return { tipo, avisos: a.avisos, resumen: [`${a.cuerpo.producto} · receta ${a.cuerpo.receta}`,
                `${a.lotes} ${a.lotes === 1 ? 'lote' : 'lotes'} de ${a.piezas.toLocaleString('es-CO')} piezas = ${a.meta.toLocaleString('es-CO')} piezas${d.prueba === true ? ' (lote de prueba)' : ''}`,
                `Queso listo: ${horaDePlanta(a.inicio)}${a.fin ? ' · entrega: ' + horaDePlanta(a.fin) : ''}${a.cuerpo.prioridad === 1 ? ' · urgente' : ''}`] };
        }
        if (tipo === 'paro') {
            puede(sesion, QUIEN.paro, 'Los paros programados los envía el jefe de quesería');
            const a = armarParo(d, { ahora: ahora() });
            return { tipo, avisos: a.avisos, resumen: [`${TIPOS_PARO[a.cuerpo.tipo]} · ${a.cuerpo.duracion_min} min`, `Motivo: ${a.cuerpo.motivo}`] };
        }
        if (tipo === 'solicitud') {
            puede(sesion, QUIEN.solicitud, 'Pedir un paro lo hacen la jefatura de quesería o Calidad');
            const a = armarSolicitud(d);
            return { tipo, avisos: a.avisos, resumen: ['Pedirle al operador que PARE la línea', `Motivo: ${a.cuerpo.motivo}`] };
        }
        throw new Rechazo('Ese pedido no existe');
    }

    return {
        disponible, interruptor: () => ({ ...llave }),
        encender, apagar: (porque = 'lo apagó una persona') => apagar(porque), vigilar,
        previa, enviarOrden, enviarParo, pedirParo, retirarDeCola, retirarParo, reenviar, cerrarPerdido,
        porEnviar: () => porEnviar().catch((e) => { registrar('[MES] no pude preparar los pedidos: ' + e.message); return []; }),
        confirmado: (envio) => confirmado(String(envio || '')).catch((e) => registrar('[MES] no pude anotar un pedido enviado: ' + e.message)),
        respuesta, cierreDeOrden, panel,
        async detener() { await apagar('el MES se está cerrando'); }
    };
}

module.exports = { crearPedidos, armarOrden, armarParo, armarSolicitud, interpretar, siguienteEstado, TOPICOS_PEDIDO, TIPOS_PARO };
