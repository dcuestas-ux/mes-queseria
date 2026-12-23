// Órdenes, paros y solicitudes: qué deja enviar el MES, que el SCADA DE VERDAD (sus funciones) lo entienda como se
// espera, y las reglas de seguridad: apagado al abrir, una sola vez, nada atrasado y nunca el mensaje vacío.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { scadaDeMentira, SIN_SCADA } = require('./scada_de_mentira');
const { armarOrden, armarParo, armarSolicitud, interpretar, siguienteEstado, crearPedidos, TOPICOS_PEDIDO } = require('../src/pedidos');
const { configuracion, crearEscucha } = require('../src/escucha_scada');

const AHORA = new Date('2026-11-30T13:00:00Z');
const CTX = { ahora: AHORA, producto: { id: 'Q1', nombre: 'Queso campesino 500 g', tina: 'TQ-301' }, receta: { id: 'RM-Q1', version: 4, piezas_esperadas: 1098 }, pesoMinimo: 495, cicloS: 6, vigente: null };
const orden = (extra = {}, ctx = {}) => armarOrden({ producto: 'Q1', lotes: 1, ...extra }, { ...CTX, ...ctx });
const mensaje = (id, cuerpo) => JSON.stringify({ id, ...cuerpo, lotes: ['B-Q1-M261130-1'], emisor: 'mes-fuquene-pruebas' });
const local = (d) => new Date(d.getTime() - 5 * 3600000).toISOString().slice(0, 16);      // como lo manda un campo de fecha y hora

test('solo se arma una orden que se puede cumplir', () => {
    const a = orden({ lotes: '2' });
    assert.deepEqual([a.cuerpo.linea, a.cuerpo.producto_id, a.cuerpo.receta, a.cuerpo.piezas_por_lote, a.cuerpo.peso_minimo_g, a.cuerpo.cola, a.meta],
        ['E16', 'Q1', 'RM-Q1-v4', 1098, 495, true, 2196]);
    assert.equal(a.cuerpo.inicio, AHORA.toISOString());
    assert.ok(a.avisos.some((x) => /modo automático/.test(x)) && a.avisos.some((x) => /peso mínimo \(495 g\)/.test(x)));
    assert.throws(() => orden({ producto: 'Q3' }, { producto: { id: 'Q3', nombre: 'Mozzarella' } }), /solo empaca/);
    assert.throws(() => orden({}, { receta: null }), /no ha aprobado la receta/);
    for (const lotes of [0, 11, 1.5, '', 'dos', -1]) assert.throws(() => orden({ lotes }), /Los lotes/, String(lotes));
    assert.throws(() => orden({ inicio: local(new Date(AHORA - 3600000)) }), /ya pasó/);
    assert.equal(orden({ inicio: local(AHORA) }).cuerpo.inicio, AHORA.toISOString());
    assert.throws(() => orden({ inicio: local(new Date(+AHORA + 3600000)), fin: local(new Date(+AHORA + 1800000)) }), /posterior/);
    assert.ok(orden({ fin: local(new Date(+AHORA + 600000)) }).avisos.some((x) => /ventana no alcanza/.test(x)));
    assert.equal(orden({ urgente: true }).cuerpo.prioridad, 1);
    assert.deepEqual([orden({ prueba: true, piezas: 20 }).meta, orden({ prueba: 'si', piezas: 20 }).meta], [20, 1098], 'solo es de prueba si se marcó');
    assert.throws(() => orden({ prueba: true, piezas: 24 }), /jornada simulada/);
    assert.throws(() => orden({ prueba: true, piezas: 500 }), /de 1 a 200/);
    assert.equal(orden({ nota: 'a<b>\n\u0007' }).cuerpo.nota, 'a b');
});

test('los paros y la solicitud dicen lo que NO hacen', () => {
    const p = armarParo({ tipo: 'CIP', duracion_min: '30', motivo: 'Lavado entre lotes' }, { ahora: AHORA });
    assert.deepEqual(p.cuerpo, { tipo: 'CIP', duracion_min: 30, motivo: 'Lavado entre lotes' });
    assert.ok(p.avisos.some((x) => /NO detiene ningún equipo/.test(x)));
    for (const mal of [{ tipo: 'X' }, { duracion_min: 0 }, { duracion_min: 481 }, { motivo: 'ya' }, { inicio: local(new Date(AHORA - 3600000)) }]) {
        assert.throws(() => armarParo({ tipo: 'CIP', duracion_min: 30, motivo: 'Lavado entre lotes', ...mal }, { ahora: AHORA }));
    }
    const s = armarSolicitud({ motivo: 'Materia prima en revisión de calidad' });
    assert.deepEqual([s.cuerpo.accion, s.cuerpo.origen], ['PARO', 'MES']);
    assert.ok(s.avisos.some((x) => /NO detiene la línea/.test(x)));
    assert.throws(() => armarSolicitud({ motivo: 'parar' }), /por qué/);
});

test('las respuestas se entienden y el estado de una orden nunca va hacia atrás', () => {
    const r = interpretar('apm/mes/solicitud/resp', { id: 'S1', accion: 'PARO', respuesta: 'ACEPTADA' });
    assert.match(r.detalle, /lo dice el equipo/);
    assert.equal(interpretar('apm/mes/solicitud/resp', { id: 'S1', estado: 'ACEPTADA' }), null);
    assert.equal(interpretar('apm/mes/orden/estado', { id: 'X', estado: 'INVENTADO' }), null);
    assert.equal(interpretar('apm/mes/orden/estado', 'texto'), null);
    assert.equal(siguienteEstado('LIBERADA', 'EN_CURSO'), 'EN_CURSO');
    assert.equal(siguienteEstado('CUMPLIDA', 'EN_CURSO'), null);
    assert.equal(siguienteEstado('COMPLETADA', 'CUMPLIDA'), null);
    assert.equal(siguienteEstado('LIBERADA', 'PLANEADA'), 'PLANEADA');
    assert.equal(siguienteEstado('EN_CURSO', 'PLANEADA'), null);
});

test('el envío no existe en una sesión temporal ni si se quita', () => {
    assert.equal(configuracion({}, 'pruebas').enviar, true);
    for (const env of [{ MES_ORDENES: 'no' }, { MES_MQTT_TEMPORAL: '1' }]) assert.equal(configuracion(env, 'pruebas').enviar, false);
    assert.deepEqual(TOPICOS_PEDIDO, ['apm/mes/orden', 'apm/mes/paro', 'apm/mes/solicitud']);
});

// ───────── con las funciones de verdad del SCADA ─────────
const estadoDe = (r, topico = 'apm/mes/orden/estado') => r.respuestas.filter((m) => m.topic === topico).map((m) => m.payload.estado);

test('el SCADA de verdad acepta lo que arma el MES, lo pone en cola y deja sacarlo de la cola', { skip: SIN_SCADA }, () => {
    const s = scadaDeMentira({ inicio: +AHORA });
    const a = s.recibir('apm/mes/orden', mensaje('OP-20261130-M01', orden().cuerpo));
    assert.deepEqual(estadoDe(a), ['ACEPTADA']);
    assert.equal(a.comandos.length, 0, 'recibir una orden no manda nada a los equipos');
    assert.equal(s.scada().orden.id, 'OP-20261130-M01');
    assert.equal(s.scada().orden.meta, 1098);
    const b = s.recibir('apm/mes/orden', mensaje('OP-20261130-M02', orden().cuerpo));
    assert.deepEqual(estadoDe(b), ['EN_COLA']);
    assert.equal(s.scada().orden.id, 'OP-20261130-M01', 'no reemplaza a la que está en curso');
    const c = s.recibir('apm/mes/orden', JSON.stringify({ id: 'OP-20261130-M02', retirar: true, emisor: 'mes-fuquene-pruebas' }));
    assert.deepEqual(estadoDe(c), ['RETIRADA_DE_COLA']);
    // pedir retirar la que está en curso no la toca: por eso el MES no lo ofrece
    const d = s.recibir('apm/mes/orden', JSON.stringify({ id: 'OP-20261130-M01', retirar: true }));
    assert.deepEqual(estadoDe(d), ['RECHAZADA']);
    assert.equal(s.scada().orden.id, 'OP-20261130-M01');
    for (const x of [a, b, c]) for (const m of x.respuestas.filter((y) => y.topic === 'apm/mes/orden/estado')) assert.ok(interpretar(m.topic, m.payload), JSON.stringify(m.payload));
});

test('por qué el MES nunca manda el mensaje vacío: retira la orden en curso, sea cual sea', { skip: SIN_SCADA }, () => {
    const s = scadaDeMentira({ inicio: +AHORA });
    s.recibir('apm/mes/orden', mensaje('OP-DE-OTRO', orden().cuerpo));
    s.recibir('apm/mes/orden', '');
    assert.equal(s.scada().orden, null);
});

test('lo que el SCADA avisa cuando otro le retira la orden sin haber producido, el MES lo entiende y lo guarda', { skip: SIN_SCADA }, async () => {
    const s = scadaDeMentira({ inicio: +AHORA });
    s.recibir('apm/mes/orden', mensaje('OP-20261130-M01', orden().cuerpo));
    const r = s.recibir('apm/mes/orden', '');
    const cierre = r.respuestas.find((m) => m.topic === 'apm/mes/orden/cierre');
    const aviso = r.respuestas.find((m) => m.topic === 'apm/mes/orden/estado');
    // una versión anterior del SCADA no avisaba nada: entonces no hay nada que comprobar
    if (!cierre) return;
    assert.deepEqual(interpretar(aviso.topic, aviso.payload).orden, 'RETIRADA');
    const { crearAlmacen } = require('../src/almacen_memoria');
    const { importar } = require('../src/importador');
    const hecho = await importar(crearAlmacen(), JSON.stringify(cierre.payload), { simulado: true });
    assert.deepEqual([hecho.estado, hecho.tipo], ['nuevo', 'registro_orden'], JSON.stringify(hecho.motivos));
});

test('modo automático: una orden limpia arranca sola; una futura espera su hora; un lote de prueba no arranca', { skip: SIN_SCADA }, () => {
    const correr = (cuerpo, segundos) => {
        const s = scadaDeMentira({ inicio: +AHORA });
        s.activarAutomatico();
        s.recibir('apm/mes/orden', mensaje('OP-20261130-M01', cuerpo));
        return (n) => { const c = []; for (let i = 0; i < n; i++) c.push(...s.segundo('DETENIDO').comandos); return c; };
    };
    // esto es lo que advierte la pantalla antes de enviar
    assert.ok(correr(orden().cuerpo)(45).includes('START nx'));
    const futura = correr(orden({ inicio: local(new Date(+AHORA + 600000)) }).cuerpo);
    assert.deepEqual(futura(590), []);
    assert.ok(futura(60).includes('START nx'), 'llegada su hora sí arranca: si no, la prueba no serviría');
    assert.deepEqual(correr(orden({ prueba: true, piezas: 20 }).cuerpo)(120), []);
});

test('el paro del MES no manda nada a los equipos, y la solicitud solo actúa si el operador acepta', { skip: SIN_SCADA }, () => {
    const s = scadaDeMentira({ inicio: +AHORA });
    s.equipos('EN_MARCHA');
    const p = s.recibir('apm/mes/paro', JSON.stringify({ id: 'PP-20261130-M01', ...armarParo({ tipo: 'CIP', duracion_min: 30, motivo: 'Lavado entre lotes' }, { ahora: AHORA }).cuerpo }));
    assert.ok(estadoDe(p, 'apm/mes/paro/estado').includes('INICIADO'));
    assert.deepEqual(p.comandos, []);
    const r = s.recibir('apm/mes/paro', JSON.stringify({ id: 'PP-20261130-M01', retirar: true }));
    assert.ok(r.respuestas.every((m) => interpretar(m.topic, m.payload)));
    assert.equal(s.scada().paroProg, null);

    const pedir = (id) => s.recibir('apm/mes/solicitud', JSON.stringify({ id, ...armarSolicitud({ motivo: 'Materia prima en revisión de calidad' }).cuerpo }));
    assert.deepEqual(pedir('SOL-20261130-M01').comandos, [], 'pedir no detiene nada');
    const no = s.operador('SOL-20261130-M01', 'rechazar');
    assert.deepEqual([no.comandos, no.respuestas[0].payload.respuesta], [[], 'RECHAZADA']);
    pedir('SOL-20261130-M02');
    const si = s.operador('SOL-20261130-M02', 'aceptar');
    assert.deepEqual([si.comandos.sort(), si.respuestas[0].payload.respuesta], [['STOP abb', 'STOP nx'], 'ACEPTADA']);
});

// ───────── el servicio, con la base ─────────
let servidor, pool, reloj, enlace;
const DESTINO = { equipo: '127.0.0.1', puerto: 1883, cliente: 'mes-fuquene-pruebas', temporal: false, acusar: true, enviar: true };
const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, x.nombre, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id, x.nombre', [usuario + '.prueba']);
    return { persona: r.rows[0].id, nombre: r.rows[0].nombre, roles: r.rows[0].roles };
};
const nuevo = (extra = {}) => crearPedidos({ base: async () => pool, destino: DESTINO, enlace: () => enlace, registrar: () => { }, ahora: () => new Date(reloj), ...extra });
const estadoOrden = async (id) => (await pool.query('SELECT estado FROM mes.orden WHERE id::text = $1', [id])).rows[0].estado;
const resultados = async (envio) => (await pool.query('SELECT estado, fuente, detalle FROM mes.envio_resultado WHERE envio::text = $1 ORDER BY num', [envio])).rows;
const conectado = () => ({ broker: 'conectado', scada: 'conectado', cola: null });
const encendido = async (extra) => { const p = nuevo(extra); await p.encender(await sesion('jq'), { confirmo: true }); return p; };
const sacar = async (p) => { const l = await p.porEnviar(); return l.map((x) => ({ ...x, cuerpo: JSON.parse(x.payload) })); };

test.before(async () => {
    if (SALTAR) return;
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    pool = await require('../src/conexion').conectar('pruebas', servidor.config);
    reloj = Date.now();
    enlace = conectado();
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

test('arranca apagado, solo lo enciende el jefe confirmando, y sin SCADA no se enciende', { skip: SALTAR }, async () => {
    const jq = await sesion('jq'), op = await sesion('op'), ca = await sesion('ca');
    const p = nuevo();
    assert.equal(p.interruptor().encendido, false);
    await assert.rejects(p.enviarOrden(pool, jq, { producto: 'Q1', lotes: 1 }), /está apagado/);
    for (const quien of [op, ca]) await assert.rejects(p.encender(quien, { confirmo: true }), /jefe de quesería/);
    for (const d of [{}, { confirmo: 'si' }, null]) await assert.rejects(p.encender(jq, d), /Marca que sabes/);
    for (const mal of [{ broker: 'sin_broker', scada: null }, { broker: 'conectado', scada: 'apagado' }, { broker: 'conectado', scada: null }]) {
        enlace = { ...mal, cola: null };
        await assert.rejects(p.encender(jq, { confirmo: true }), /broker|SCADA/);
    }
    enlace = conectado();
    for (const destino of [{ ...DESTINO, temporal: true }, { ...DESTINO, enviar: false }, null]) {
        await assert.rejects(nuevo({ destino }).encender(jq, { confirmo: true }), /no puede enviar/);
    }
    await p.encender(jq, { confirmo: true });
    assert.equal(p.interruptor().encendido, true);
    assert.equal(nuevo().interruptor().encendido, false, 'otro arranque del MES vuelve a empezar apagado');
});

test('sin receta aprobada no sale; aprobada, sale una sola vez y en cola', { skip: SALTAR }, async () => {
    const jq = await sesion('jq'), ca = await sesion('ca');
    const p = await encendido();
    await assert.rejects(p.enviarOrden(pool, jq, { producto: 'Q1', lotes: 1 }), /no ha aprobado la receta/);
    await pool.query(`UPDATE mes.receta SET estado = 'aprobada', aprobada_por = $1, aprobada_en = now() WHERE (id, version) IN
        (SELECT id, max(version) FROM mes.receta WHERE producto IN ('Q1', 'Q2') GROUP BY id)`, [ca.persona]);
    await assert.rejects(p.enviarOrden(pool, ca, { producto: 'Q1', lotes: 1 }), /jefe de quesería/);
    const previa = await p.previa(pool, jq, 'orden', { producto: 'Q1', lotes: 2 });
    assert.match(previa.resumen.join(' '), /2 lotes de 1\.098 piezas = 2\.196/);
    assert.equal((await pool.query('SELECT count(*)::int AS n FROM mes.orden')).rows[0].n, 0, 'revisar no guarda ni envía');
    const id = await p.enviarOrden(pool, jq, { producto: 'Q1', lotes: 2 });
    assert.match(id, /^OP-\d{8}-M01$/);
    const [m, ...otros] = await sacar(p);
    assert.deepEqual([otros.length, m.salida, m.cuerpo.id, m.cuerpo.cola, m.cuerpo.emisor, m.cuerpo.lotes.length], [0, 0, id, true, 'mes-fuquene-pruebas', 2]);
    assert.match(m.cuerpo.lotes[0], /^B-Q1-M\d{6}-1$/);
    assert.ok(!('retirar' in m.cuerpo) && m.payload.length > 2);
    assert.deepEqual(await sacar(p), [], 'se entrega una sola vez');
    await p.confirmado(m.envio);
    assert.deepEqual((await resultados(m.envio)).map((x) => x.estado), ['ENVIADO']);
    assert.equal(await estadoOrden(id), 'LIBERADA');
    let x = (await p.panel(pool, jq)).ordenes[0];
    assert.deepEqual([x.id, x.estado, x.sin_respuesta], [id, 'Enviado: esperando al SCADA', false]);
    // la hora de «salió» la pone la base: los 16 s se cuentan desde ahora, no desde que empezaron las pruebas
    reloj = Date.now() + 16000;
    x = (await p.panel(pool, jq)).ordenes[0];
    assert.deepEqual([x.estado, x.sin_respuesta, x.puede_reenviar], ['Sin respuesta del SCADA', true, true]);

    // reenviar es decisión de una persona que lo comprobó
    await assert.rejects(p.reenviar(pool, jq, { orden: id }), /Confirma que revisaste/);
    await p.reenviar(pool, jq, { orden: id, confirmo: true });
    const [otra] = await sacar(p);
    assert.deepEqual([otra.envio, otra.cuerpo.id, otra.cuerpo.lotes], [`ORD-${id}-2`, id, m.cuerpo.lotes]);
    await p.confirmado(otra.envio);

    // las respuestas mueven el estado, sin repetirse ni ir hacia atrás
    const decir = (estado, extra = {}) => p.respuesta('apm/mes/orden/estado', { id, estado, ...extra });
    await decir('EN_COLA', { posicion: 1 });
    await decir('EN_COLA', { posicion: 1 });
    assert.equal((await resultados(otra.envio)).filter((r) => r.fuente === 'SCADA').length, 1);
    await decir('ACTIVADA');
    assert.equal(await estadoOrden(id), 'EN_CURSO');
    await decir('CUMPLIDA');
    await decir('ACTIVADA');
    assert.equal(await estadoOrden(id), 'CUMPLIDA');
    await p.cierreDeOrden(id, 'COMPLETADA');
    await decir('CUMPLIDA');
    assert.equal(await estadoOrden(id), 'COMPLETADA');
    await assert.rejects(p.reenviar(pool, jq, { orden: id, confirmo: true, perdida: true }), /ya terminó/);
    await assert.rejects(p.cerrarPerdido(pool, jq, { tipo: 'orden', pedido: id, motivo: 'no hay nada que cerrar', confirmo: true }), /ya no está abierta/);
    assert.ok((await resultados(otra.envio)).every((r) => r.estado !== 'HECHO'), 'nada queda «hecho» porque lo diga el SCADA');
    await p.respuesta('apm/mes/orden/estado', { id: 'OP-DEL-SIMULADOR', estado: 'ACEPTADA' });
});

test('rechazada vuelve a planeada; sacar de la cola solo lo que el SCADA tiene en cola', { skip: SALTAR }, async () => {
    const jq = await sesion('jq');
    const p = await encendido();
    const mala = await p.enviarOrden(pool, jq, { producto: 'Q2', lotes: 1 });
    await p.confirmado((await sacar(p))[0].envio);
    await p.respuesta('apm/mes/orden/estado', { id: mala, estado: 'RECHAZADA', motivos: ['la meta no es un número entero de lotes'] });
    assert.equal(await estadoOrden(mala), 'PLANEADA');
    assert.match((await p.panel(pool, jq)).ordenes.find((o) => o.id === mala).estado, /Rechazada: la meta/);

    const id = await p.enviarOrden(pool, jq, { producto: 'Q1', lotes: 1, prueba: true, piezas: 20 });
    await p.confirmado((await sacar(p))[0].envio);
    await assert.rejects(p.retirarDeCola(pool, jq, { orden: id }), /en la cola/);
    enlace = { ...conectado(), cola: { en: new Date(), vigente: id, en_espera: [] } };
    await assert.rejects(p.retirarDeCola(pool, jq, { orden: id }), /en curso se maneja en el SCADA/);
    enlace = { ...conectado(), cola: { en: new Date(), vigente: 'OP-OTRA', en_espera: [{ id }, { id: 'OP-AJENA' }] } };
    await assert.rejects(p.retirarDeCola(pool, jq, { orden: 'OP-AJENA' }), /que él envió/);
    await p.retirarDeCola(pool, jq, { orden: id });
    const [r] = await sacar(p);
    assert.deepEqual([r.salida, r.cuerpo], [0, { id, retirar: true, emisor: 'mes-fuquene-pruebas' }]);
    await p.confirmado(r.envio);
    await p.respuesta('apm/mes/orden/estado', { id, estado: 'RETIRADA_DE_COLA' });
    assert.equal(await estadoOrden(id), 'RETIRADA');
    assert.match((await p.panel(pool, jq)).ordenes.find((o) => o.id === id).retiro.estado, /Sacada de la cola/);
    enlace = conectado();
});

test('antes de enviar dice qué orden puede tener en curso el SCADA, aunque su mensaje de la cola no lo diga', { skip: SALTAR }, async () => {
    const jq = await sesion('jq');
    const p = await encendido();
    const mirar = async () => (await p.previa(pool, jq, 'orden', { producto: 'Q1', lotes: 1 })).avisos.join(' ');
    assert.match(await mirar(), /no ha dicho que tenga una orden en curso/);

    // la que entra directo en curso solo se sabe por su respuesta: la cola no cambia
    const id = await p.enviarOrden(pool, jq, { producto: 'Q1', lotes: 1 });
    await p.confirmado((await sacar(p))[0].envio);
    await p.respuesta('apm/mes/orden/estado', { id, estado: 'ACEPTADA' });
    assert.match(await mirar(), new RegExp(`aceptó ${id} como orden en curso.*Si el SCADA se reinició`));

    // cerrada la orden, un mensaje de cola viejo que todavía la señala ya no cuenta
    await p.respuesta('apm/mes/orden/estado', { id, estado: 'COMPLETADA' });
    enlace = { ...conectado(), cola: { en: new Date(), vigente: id, en_espera: [] } };
    assert.match(await mirar(), /no ha dicho que tenga una orden en curso/);
    enlace = { ...conectado(), cola: { en: new Date(), vigente: 'OP-DEL-SIMULADOR', en_espera: [] } };
    assert.match(await mirar(), /dijo que tiene en curso OP-DEL-SIMULADOR/);
    enlace = conectado();
});

test('paros y solicitudes salen por su tópico; Calidad puede pedir parar pero no programar', { skip: SALTAR }, async () => {
    const jq = await sesion('jq'), ca = await sesion('ca');
    const p = await encendido();
    await assert.rejects(p.enviarParo(pool, ca, { tipo: 'CIP', duracion_min: 30, motivo: 'Lavado entre lotes' }), /jefe de quesería/);
    const paro = await p.enviarParo(pool, jq, { tipo: 'CIP', duracion_min: 30, motivo: 'Lavado entre lotes' });
    const sol = await p.pedirParo(pool, ca, { motivo: 'Materia prima en revisión de calidad' });
    const salen = await sacar(p);
    assert.deepEqual(salen.map((x) => x.salida).sort(), [1, 2]);
    for (const x of salen) await p.confirmado(x.envio);
    // a los 15 s, un paro sin contestar ya es raro; una solicitud no: el SCADA calla hasta que el operador decide
    reloj += 16000;
    let espera = await p.panel(pool, ca);
    assert.equal(espera.paros[0].estado, 'Sin respuesta del SCADA');
    assert.match(espera.solicitudes[0].estado, /decide el operador/);
    reloj += 6 * 60000;
    espera = await p.panel(pool, ca);
    assert.equal(espera.solicitudes[0].estado, 'Sin respuesta del SCADA');
    await p.respuesta('apm/mes/paro/estado', { id: paro, estado: 'INICIADO' });
    await p.respuesta('apm/mes/solicitud/resp', { id: sol, accion: 'PARO', respuesta: 'VENCIDA' });
    const v = await p.panel(pool, ca);
    assert.deepEqual([v.paros[0].estado, v.paros[0].terminado, v.solicitudes[0].estado], ['En curso', false, 'Venció: el operador no respondió en 5 min']);
    await p.retirarParo(pool, jq, { paro });
    const [r] = await sacar(p);
    assert.deepEqual([r.salida, r.cuerpo.retirar], [1, true]);
    await p.confirmado(r.envio);
    await p.respuesta('apm/mes/paro/estado', { id: paro, estado: 'TERMINADO', por: 'MES' });
    assert.equal((await p.panel(pool, jq)).paros[0].terminado, true);
});

test('si el SCADA perdió una orden que ya había contestado, el jefe la vuelve a enviar o la cierra en el MES', { skip: SALTAR }, async () => {
    const jq = await sesion('jq'), ca = await sesion('ca');
    enlace = conectado();
    reloj = Date.now();                                   // las pruebas anteriores lo adelantan
    const p = await encendido();
    const id = await p.enviarOrden(pool, jq, { producto: 'Q1', lotes: 1 });
    const [uno] = await sacar(p);
    await p.confirmado(uno.envio);
    await p.respuesta('apm/mes/orden/estado', { id, estado: 'ACEPTADA', ts: new Date().toISOString() });
    assert.equal(await estadoOrden(id), 'EN_CURSO');
    const ver = async () => (await p.panel(pool, jq)).ordenes.find((o) => o.id === id);
    let x = await ver();
    assert.deepEqual([x.contestada, x.puede_reenviar, x.puede_cerrar], [true, true, true]);

    // reenviar lo contestado exige decir que se perdió
    await assert.rejects(p.reenviar(pool, jq, { orden: id, confirmo: true }), /ya contestó.*la perdió/);
    await p.reenviar(pool, jq, { orden: id, confirmo: true, perdida: true });
    assert.equal(await estadoOrden(id), 'LIBERADA');
    const [dos] = await sacar(p);
    assert.deepEqual([dos.envio, dos.cuerpo.id, dos.cuerpo.lotes], [`ORD-${id}-2`, id, uno.cuerpo.lotes]);
    await p.confirmado(dos.envio);
    // lo que el broker tenía guardado de antes no contesta el envío nuevo
    const hace = new Date(Date.now() - 3600000).toISOString();
    await p.respuesta('apm/mes/orden/estado', { id, estado: 'ACEPTADA', ts: hace }, true);
    assert.deepEqual([await estadoOrden(id), (await ver()).estado], ['LIBERADA', 'Enviado: esperando al SCADA']);
    await p.respuesta('apm/mes/orden/estado', { id, estado: 'EN_COLA', posicion: 1, ts: new Date().toISOString() });
    x = await ver();
    assert.match(x.estado, /En cola, puesto 1/);
    assert.ok(x.historia.some((h) => /Se volvió a enviar/.test(h.texto)) && x.historia.some((h) => /Aceptada/.test(h.texto)), 'la historia conserva el primer envío');

    // cerrarla: solo el jefe, confirmando y diciendo qué pasó. No necesita el envío encendido y no publica nada
    const apagado = nuevo();
    const cerrar = (quien, d = {}) => apagado.cerrarPerdido(pool, quien, { tipo: 'orden', pedido: id, motivo: 'El SCADA se reinició y ya no la tiene', confirmo: true, ...d });
    await assert.rejects(cerrar(ca), /jefe de quesería/);
    await assert.rejects(cerrar(jq, { confirmo: 'si' }), /Confirma que revisaste/);
    await assert.rejects(cerrar(jq, { motivo: 'perdida' }), /al menos 10/);
    await assert.rejects(cerrar(jq, { tipo: 'solicitud' }), /las órdenes y los paros/);
    await assert.rejects(cerrar(jq, { pedido: 'OP-DE-OTRO' }), /no lo envió/);
    await cerrar(jq);
    assert.deepEqual(await sacar(apagado), []);
    assert.deepEqual(await sacar(p), []);
    assert.equal(await estadoOrden(id), 'PERDIDA');
    x = await ver();
    assert.match(x.estado, /^Cerrado en el MES por .*: El SCADA se reinició y ya no la tiene$/);
    assert.deepEqual([x.cerrado_en_mes, x.puede_reenviar, x.puede_cerrar, x.en_cola], [true, false, false, false]);
    await assert.rejects(cerrar(jq), /ya está cerrada/);
    await assert.rejects(p.reenviar(pool, jq, { orden: id, confirmo: true, perdida: true }), /cerrada en el MES/);
    // ya no se cuenta como la que puede estar en curso, aunque un mensaje de cola viejo la señale
    enlace = { ...conectado(), cola: { en: new Date(), vigente: id, en_espera: [] } };
    assert.ok(!(await p.previa(pool, jq, 'orden', { producto: 'Q1', lotes: 1 })).avisos.join(' ').includes(id));
    enlace = conectado();
    // el estado guardado en el broker, de antes de cerrarla, no la revive
    await p.respuesta('apm/mes/orden/estado', { id, estado: 'ACTIVADA', ts: hace }, true);
    assert.equal(await estadoOrden(id), 'PERDIDA');
    // pero si el SCADA de verdad la tenía, manda lo que él diga, y se dice
    await p.cierreDeOrden(id, 'COMPLETADA');
    assert.equal(await estadoOrden(id), 'COMPLETADA');
    assert.match((await ver()).estado, /el SCADA sí lo tenía/);

    // la que el SCADA contó completa no se vuelve a enviar, pero sí se puede cerrar
    const otra = await p.enviarOrden(pool, jq, { producto: 'Q1', lotes: 1 });
    await p.confirmado((await sacar(p))[0].envio);
    await p.respuesta('apm/mes/orden/estado', { id: otra, estado: 'CUMPLIDA' });
    await assert.rejects(p.reenviar(pool, jq, { orden: otra, confirmo: true, perdida: true }), /meta completa/);
    await p.cerrarPerdido(pool, jq, { tipo: 'orden', pedido: otra, motivo: 'Se reinició antes de cerrarla', confirmo: true });
    assert.equal(await estadoOrden(otra), 'PERDIDA');
});

test('un paro que el SCADA perdió se cierra en el MES; la base solo deja al jefe y con motivo', { skip: SALTAR }, async () => {
    const jq = await sesion('jq'), ca = await sesion('ca');
    enlace = conectado();
    const p = await encendido();
    const paro = await p.enviarParo(pool, jq, { tipo: 'CIP', duracion_min: 30, motivo: 'Lavado entre lotes' });
    await p.confirmado((await sacar(p))[0].envio);
    await p.respuesta('apm/mes/paro/estado', { id: paro, estado: 'PROGRAMADO' });
    const ver = async () => (await p.panel(pool, jq)).paros.find((x) => x.id === paro);
    assert.deepEqual([(await ver()).terminado, (await ver()).puede_cerrar], [false, true]);
    // la regla también está en la base, no solo en el programa
    const meter = (persona, detalle, fuente = 'PERSONA') => pool.query(`INSERT INTO mes.envio_resultado (envio, estado, fuente, persona, detalle) VALUES ($1, 'PERDIDO', $2, $3, $4)`, [`PARO-${paro}-1`, fuente, persona, detalle]);
    await assert.rejects(meter(ca.persona, 'Se reinició el SCADA'), /jefe de quesería/);
    await assert.rejects(meter(jq.persona, 'Se reinició el SCADA', 'MES'), /jefe de quesería/);
    await assert.rejects(meter(jq.persona, 'corto'), /decir por qué/);
    const cerrar = () => p.cerrarPerdido(pool, jq, { tipo: 'paro', pedido: paro, motivo: 'El SCADA se reinició y ya no lo tiene', confirmo: true });
    await cerrar();
    assert.deepEqual([(await ver()).terminado, (await ver()).puede_cerrar, (await ver()).cerrado_en_mes], [true, false, true]);
    await assert.rejects(cerrar(), /ya no está abierto/);
    assert.deepEqual(await sacar(p), []);
});

test('con las funciones del SCADA: volver a enviar una orden que todavía tiene no la repite ni borra lo contado', { skip: SIN_SCADA }, () => {
    const s = scadaDeMentira({ inicio: +AHORA });
    const enCurso = mensaje('OP-20261130-M01', orden().cuerpo), enEspera = mensaje('OP-20261130-M02', orden().cuerpo);
    s.recibir('apm/mes/orden', enCurso);
    s.recibir('apm/mes/orden', enEspera);
    Object.assign(s.scada().orden, { producido: 7, procesadas: 8, rechazadas: 1 });
    s.recibir('apm/mes/orden', enCurso);
    s.recibir('apm/mes/orden', enEspera);
    assert.deepEqual([s.scada().orden.id, s.scada().orden.producido, s.scada().orden.rechazadas, s.scada().cola.map((x) => x.id)],
        ['OP-20261130-M01', 7, 1, ['OP-20261130-M02']]);
});

test('nada sale atrasado: ni tras perder la conexión, ni pasado el tiempo, ni al reabrir el MES', { skip: SALTAR }, async () => {
    const jq = await sesion('jq');
    const paro = { tipo: 'REUNION', duracion_min: 10, motivo: 'Reunión de turno' };
    const ultimo = async () => (await pool.query(`SELECT id::text AS id FROM mes.envio WHERE tipo = 'PARO_PROGRAMADO' ORDER BY en DESC, id DESC LIMIT 1`)).rows[0].id;
    // 1) se cae el SCADA antes de que salga: se apaga solo y no sale ni cuando vuelve
    let p = await encendido();
    await p.enviarParo(pool, jq, paro);
    const uno = await ultimo();
    enlace = { broker: 'conectado', scada: 'apagado', cola: null };
    await p.vigilar();
    assert.deepEqual([p.interruptor().encendido, /apagó solo/.test(p.interruptor().apagado.porque)], [false, true]);
    enlace = conectado();
    assert.deepEqual(await sacar(p), []);
    assert.deepEqual((await resultados(uno)).map((r) => r.estado), ['FALLIDO']);
    assert.equal(p.interruptor().encendido, false, 'no se vuelve a encender solo');
    // 2) nadie lo recoge a tiempo
    p = await encendido();
    await p.enviarParo(pool, jq, paro);
    const dos = await ultimo();
    reloj += 31000;
    assert.deepEqual(await sacar(p), []);
    assert.match((await resultados(dos))[0].detalle, /No salió a tiempo/);
    // 3) se entregó para publicar y nunca se confirmó: no se repite y se pide revisar
    await p.enviarParo(pool, jq, paro);
    const tres = await ultimo();
    assert.equal((await sacar(p)).length, 1);
    reloj += 31000;
    assert.deepEqual(await sacar(p), []);
    assert.match((await resultados(tres))[0].detalle, /revisa en el SCADA/);
    // 4) el MES se cierra con algo a medias: al reabrir no lo manda
    await p.enviarParo(pool, jq, paro);
    const cuatro = await ultimo();
    const otro = await encendido();
    assert.deepEqual(await sacar(otro), []);
    assert.match((await resultados(cuatro))[0].detalle, /se cerró antes de confirmar/);
});

test('la escucha pasa las respuestas, reconoce lo propio y avisa si cambia la conexión', async () => {
    const dichas = [], cierres = [];
    let cambios = 0;
    const x = crearEscucha({ base: async () => { throw new Error('sin base'); }, destino: DESTINO, alResponder: async (t, d) => dichas.push([t, d.id]), alCerrarOrden: async (i) => cierres.push(i), alCambiarConexion: () => { cambios++; } });
    x.broker('green');
    await x.recibir('apm/scada/online', '1');
    await x.recibir('apm/scada/online', '1');
    await x.recibir('apm/scada/online', '0');
    x.broker('red');
    assert.equal(cambios, 4);
    await x.recibir('apm/mes/solicitud/resp', JSON.stringify({ id: 'SOL-1', accion: 'PARO', respuesta: 'RECHAZADA' }));
    assert.match(x.estado().ultimos[0].resumen, /Solicitud SOL-1: rechazada/);
    assert.deepEqual(dichas, [['apm/mes/solicitud/resp', 'SOL-1']]);
    for (const topico of ['apm/mes/orden', 'apm/mes/paro', 'apm/mes/solicitud']) await x.recibir(topico, JSON.stringify({ id: 'OP-1', emisor: 'mes-fuquene-pruebas' }));
    assert.equal(x.estado().otro_mes, null);
    await x.recibir('apm/mes/orden', JSON.stringify({ id: 'OP-SIM' }));
    assert.equal(x.estado().otro_mes.topico, 'apm/mes/orden');
});
