// La pantalla de calidad sin navegador: los mismos mensajes que manda el panel, contra un PostgreSQL temporal.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');
const { conTina, sinReglaDelDetector } = require('./tina_de_prueba');

const CLAVE = 'p' + crypto.randomBytes(12).toString('hex');       // contraseña de prueba, de usar y tirar
const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const ROLES = ['jq', 'op', 'ca', 'mt', 'co'];
let servidor, pantalla, usuarios, hora = Date.parse('2026-11-25T12:00:00Z'), errores = [];

const pedir = (conexion, accion, datos = {}) => pantalla.atender(conexion, { accion, ...datos });
const entrar = (conexion, rol, clave = CLAVE) => pedir(conexion, 'entrar', { usuario: rol + '.prueba', clave });
const ver = async (conexion, unidad) => pedir(conexion, 'ver', { unidad });
const decidir = async (conexion, unidad, estado, motivo = 'revisión de prueba', visto) => pedir(conexion, 'decidir',
    { unidad, estado, motivo, visto: visto === undefined ? (await ver(conexion, unidad)).detalle.visto : visto });

test.before(async () => {
    if (SALTAR) return;
    const { crearPantalla } = require('../src/pantalla');
    const { crear } = require('../src/acceso');
    const { importar } = require('../src/importador');
    const { crearAlmacenPg } = require('../src/almacen_pg');
    const { conectar } = require('../src/conexion');
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    await sinReglaDelDetector(servidor);          // aquí se prueban otras reglas (ver tina_de_prueba.js)
    const pool = await conectar('pruebas', servidor.config);
    for (const d of ['tres_turnos', 'dia_tipico']) {
        for (const f of fs.readdirSync(path.join(BASE, d))) {
            await importar(crearAlmacenPg(pool), fs.readFileSync(path.join(BASE, d, f), 'utf8'), { simulado: true });
        }
    }
    await pool.end();
    usuarios = path.join(servidor.tmp, 'usuarios.local.json');
    fs.writeFileSync(usuarios, JSON.stringify({ usuarios: ROLES.map((x) => ({ usuario: x + '.prueba', ...crear(CLAVE) })) }));
    pantalla = crearPantalla({ config: servidor.config, usuarios, reloj: () => hora, registrar: (t) => errores.push(t) });
});

test.after(async () => {
    if (pantalla) await pantalla.cerrar();
    if (servidor) servidor.borrar();
});

test('sin sesión no se entrega ningún dato ni se guarda nada', { skip: SALTAR }, async () => {
    for (const accion of ['cargar', 'ver', 'decidir', 'disponer']) {
        const v = await pedir('anonimo', accion, { unidad: 'B-Q1-0231', estado: 'LIBERADO', motivo: 'sin sesión', visto: 1 });
        assert.deepEqual([v.sesion, v.lotes, v.detalle, v.acciones, v.destinos], [null, [], null, [], {}], accion);
    }
});

test('contraseña equivocada no entra; tras cinco intentos se bloquea un rato', { skip: SALTAR }, async () => {
    for (let i = 0; i < 5; i++) assert.equal((await entrar('intruso', 'mt', 'equivocada')).aviso.texto, 'Usuario o contraseña incorrectos');
    assert.match((await entrar('intruso', 'mt')).aviso.texto, /Demasiados intentos/);
    hora += 61000;
    assert.ok((await entrar('intruso', 'mt')).sesion);
    assert.equal((await entrar('x', 'nadie')).sesion, null);
});

test('al entrar aparecen los lotes terminados pendientes y el retenido por las reglas, sin repetirse', { skip: SALTAR }, async () => {
    const v = await entrar('op', 'op');
    assert.deepEqual(v.sesion.roles, ['OP']);
    // del empacado más reciente al más viejo
    assert.deepEqual(v.lotes.map((l) => l.id), ['B-Q2-0112', 'B-Q1-0241', 'B-Q1-0237', 'B-Q1-0235', 'B-Q1-0233', 'B-Q1-0231']);
    assert.ok(v.lotes.every((l) => !l.despacho.puede));
    assert.deepEqual(v.lotes.filter((l) => l.estado !== 'PENDIENTE').map((l) => [l.id, l.estado, l.en_proceso]), [['B-Q1-0237', 'RETENIDO', true]]);
    const otra = await pedir('op', 'cargar');
    assert.equal(otra.lotes.length, 6);
    assert.equal((await ver('op', 'B-Q1-0231')).detalle.historia.length, 1);
    const q2 = v.lotes.find((l) => l.id === 'B-Q2-0112');
    assert.deepEqual([q2.producto, q2.buenas, q2.rechazadas], ['Queso doble crema 500 g', 787, 32]);
});

test('el detalle cuenta lo que pasó en los turnos del lote', { skip: SALTAR }, async () => {
    const d = (await ver('op', 'B-Q1-0235')).detalle;
    const textos = d.avisos.map((a) => a.texto).join(' | ');
    assert.match(textos, /detección\(es\) de metal/);
    assert.match(textos, /205 piezas aceptadas/);
});

test('un operador puede retener, pero no liberar ni asignar destinos', { skip: SALTAR }, async () => {
    const antes = await ver('op', 'B-Q1-0233');
    assert.deepEqual(antes.acciones, ['RETENIDO']);
    assert.deepEqual(antes.destinos, {});
    assert.match((await decidir('op', 'B-Q1-0233', 'LIBERADO')).aviso.texto, /Solo Calidad/);
    const v = await decidir('op', 'B-Q1-0233', 'RETENIDO', 'empaque con mal vacío');
    assert.equal(v.aviso.texto, 'Decisión guardada');
    assert.equal(v.detalle.estado, 'RETENIDO');
    const x = await pedir('op', 'disponer', { unidad: 'B-Q1-0233', causa: 'BAJO_PESO', destino: 'REPROCESO', piezas: 3, motivo: 'intento sin rol' });
    assert.match(x.aviso.texto, /Solo Calidad/);
});

test('sin motivo no se guarda', { skip: SALTAR }, async () => {
    await entrar('ca', 'ca');
    assert.match((await decidir('ca', 'B-Q1-0231', 'LIBERADO', '  ok ')).aviso.texto, /Escribe el motivo/);
    assert.equal((await ver('ca', 'B-Q1-0231')).detalle.estado, 'PENDIENTE');
});

test('Calidad libera y queda quién, cuándo y por qué; lo que mande el navegador sobre quién es no cuenta', { skip: SALTAR }, async () => {
    await conTina(servidor, 'B-Q1-0231');
    const visto = (await ver('ca', 'B-Q1-0231')).detalle.visto;
    const v = await pedir('ca', 'decidir', { unidad: 'B-Q1-0231', estado: 'LIBERADO', motivo: 'muestra conforme', visto,
        persona: 1, usuario: 'jq.prueba', roles: ['GE'] });
    assert.equal(v.detalle.estado, 'LIBERADO');
    assert.deepEqual([v.detalle.historia[0].persona, v.detalle.historia[0].motivo], ['Calidad de prueba', 'muestra conforme']);
    assert.deepEqual(v.detalle.despacho, { puede: true, porque: '' });
});

test('si el lote cambió mientras se miraba, la decisión no se guarda', { skip: SALTAR }, async () => {
    const vistoPorCalidad = (await ver('ca', 'B-Q1-0241')).detalle.visto;
    await decidir('op', 'B-Q1-0241', 'RETENIDO', 'cuerpo extraño en la banda');
    const v = await decidir('ca', 'B-Q1-0241', 'LIBERADO', 'todo bien', vistoPorCalidad);
    assert.match(v.aviso.texto, /cambió mientras lo veías/);
    assert.equal(v.detalle.estado, 'RETENIDO');
});

test('los destinos dependen de la causa, y forzar uno no permitido falla', { skip: SALTAR }, async () => {
    const v = await ver('ca', 'B-Q2-0112');
    assert.equal(v.metal_separado, false);
    assert.deepEqual(v.destinos.METAL, ['DESTRUCCION']);
    assert.deepEqual(v.destinos.BAJO_PESO, ['DESTRUCCION']);                  // un solo actuador
    assert.ok(!v.destinos.DEVUELTO.includes('REPROCESO') && !v.destinos.PEDIDO_OPERADOR);
    const forzado = await pedir('ca', 'disponer', { unidad: 'B-Q2-0112', causa: 'DEVUELTO', destino: 'REPROCESO', piezas: 1, motivo: 'forzado a mano' });
    assert.match(forzado.aviso.texto, /no está permitido/);
    const revuelto = await pedir('ca', 'disponer', { unidad: 'B-Q2-0112', causa: 'BAJO_PESO', destino: 'REPROCESO', piezas: 3, motivo: 'forzado a mano' });
    assert.match(revuelto.aviso.texto, /mismo lado que las de metal/);
    assert.match((await pedir('ca', 'disponer', { unidad: 'B-Q2-0112', causa: 'BAJO_PESO', destino: 'DESTRUCCION', motivo: 'sin cantidad' })).aviso.texto, /piezas o cuántos kilos/);
    assert.match((await pedir('ca', 'disponer', { unidad: 'B-Q2-0112', causa: 'BAJO_PESO', destino: 'DESTRUCCION', piezas: -4, motivo: 'negativo' })).aviso.texto, /no es un número válido/);
    const bien = await pedir('ca', 'disponer', { unidad: 'B-Q2-0112', causa: 'BAJO_PESO', destino: 'DESTRUCCION', piezas: 32, kg: 15.7, motivo: 'van revueltas con las de metal' });
    assert.equal(bien.aviso.texto, 'Destino registrado');
    assert.deepEqual([bien.detalle.disposiciones.length, bien.detalle.disposiciones[0].valor_recuperado], [1, null]);
    // cuánto se recuperó en pesos no viaja a los cargos que no ven la plata, ni escondido
    for (const rol of ['op', 'mt']) {
        await entrar('plata-' + rol, rol);
        const suyo = (await ver('plata-' + rol, 'B-Q2-0112')).detalle.disposiciones[0];
        assert.deepEqual([suyo.destino, 'valor_recuperado' in suyo], ['DESTRUCCION', false], rol);
    }
    for (const rol of ['co', 'jq']) {
        await entrar('plata-' + rol, rol);
        assert.ok('valor_recuperado' in (await ver('plata-' + rol, 'B-Q2-0112')).detalle.disposiciones[0], rol);
    }
});

test('destruir es definitivo, y la pantalla ya no ofrece devolver nada a alimento', { skip: SALTAR }, async () => {
    await decidir('ca', 'B-Q1-0235', 'DESTRUIDO', 'metal sin fuente encontrada');
    const v = await ver('ca', 'B-Q1-0235');
    assert.deepEqual(v.acciones, []);
    assert.equal(v.detalle.solo_descarte, true);
    assert.ok(Object.values(v.destinos).flat().every((x) => x === 'DESTRUCCION' || x === 'NO_ALIMENTO'), JSON.stringify(v.destinos));
    const forzado = await pedir('ca', 'disponer', { unidad: 'B-Q1-0235', causa: 'BAJO_PESO', destino: 'REPROCESO', piezas: 5, motivo: 'forzado a mano' });
    assert.match(forzado.aviso.texto, /nada suyo puede volver a ser alimento/);
    assert.match((await decidir('ca', 'B-Q1-0235', 'LIBERADO')).aviso.texto, /ya está destruido/);
});

test('otra conexión no hereda la sesión; salir y la inactividad la cierran', { skip: SALTAR }, async () => {
    assert.equal((await pedir('otro-navegador', 'cargar')).sesion, null);
    await pedir('ca', 'salir');
    assert.equal((await pedir('ca', 'cargar')).sesion, null);
    await entrar('ca', 'ca');
    hora += 29 * 60000;
    assert.ok((await pedir('ca', 'cargar')).sesion);
    hora += 31 * 60000;
    assert.equal((await pedir('ca', 'cargar')).sesion, null);
});

test('el peso y los costos los ven Calidad, Costos y la jefatura; el operador no', { skip: SALTAR }, async () => {
    const op = await entrar('op-peso', 'op');
    assert.equal(op.sesion.ve_peso, false);
    const no = await pedir('op-peso', 'peso');
    assert.deepEqual([no.peso, no.aviso.texto], [null, 'Tu rol no ve el análisis de peso y costos']);
    const co = await entrar('co-peso', 'co');
    assert.equal(co.sesion.ve_peso, true);
    const v = await pedir('co-peso', 'peso', { entrada: { recupera_pct: 90, otra_media_g: 523, otra_desviacion_g: 7 } });
    assert.equal(Math.round(v.peso.tu_opcion.frente_a_partida / 1000), -269);
    assert.ok(Math.abs(v.peso.tu_opcion.equilibrio - 0.568) < 0.01);
    assert.deepEqual(v.destinos, {});
    const mal = await pedir('co-peso', 'peso', { entrada: { media_g: '9999' } });
    assert.equal(mal.peso, null);
    assert.match(mal.aviso.texto, /promedio \(g\)» debe estar entre/);
    assert.equal((await pedir('anonimo', 'peso')).peso, null);
});

test('anotar una prueba fallida desde la pantalla retiene en el acto; el operador no puede decir que pasó', { skip: SALTAR }, async () => {
    await entrar('op-prueba', 'op');
    const no = await pedir('op-prueba', 'verificar', { equipo: 'DETECTOR', resultado: 'CONFORME', hecha_en: '2026-11-23T05:00' });
    assert.match(no.aviso.texto, /Solo Calidad/);
    assert.deepEqual(no.verificaciones, []);
    const antes = (await pedir('op-prueba', 'cargar')).lotes.filter((l) => l.estado === 'PENDIENTE').length;
    assert.ok(antes > 0);
    const si = await pedir('op-prueba', 'verificar', { equipo: 'DETECTOR', resultado: 'NO_CONFORME', nota: 'no sonó con el testigo', hecha_en: '2026-11-28T00:00' });
    assert.match(si.aviso.texto, /Prueba anotada\. Lotes retenidos: [1-9]/);
    assert.equal(si.verificaciones.length, 1);
    assert.equal(si.lotes.filter((l) => l.estado === 'PENDIENTE').length, 0);
    const refresco = await pedir('op-prueba', 'refrescar', { vista: 'pruebas' });
    assert.equal(refresco.verificaciones.length, 1);
    assert.equal((await pedir('anonimo', 'verificar', { equipo: 'DETECTOR', resultado: 'NO_CONFORME', nota: 'sin sesión' })).verificaciones, null);
});

test('tiempos: reparto, comparación, causas de paro y explicaciones, con sus roles', { skip: SALTAR }, async () => {
    await entrar('jq-t', 'jq');
    const v = await pedir('jq-t', 'tiempos', { lote: 'B-Q1-0233' });
    assert.deepEqual(v.tiempos.lotes.map((l) => l.id), ['B-Q1-0231', 'B-Q1-0233', 'B-Q1-0241', 'B-Q2-0112']);
    const d = v.tiempos.detalle;
    assert.deepEqual([d.fuera_de_lo_normal, d.comparado_con, d.principal.parte], [true, 'B-Q1-0231', 'paro_no_programado']);
    const suma = Object.values(d.diferencia).reduce((a, b) => a + b, 0);
    assert.ok(Math.abs(suma - d.total_diferencia_s) < 1e-6);
    const antes = v.tiempos.resumen;
    assert.ok(antes.largos >= 5 && antes.sin_clasificar === antes.largos && antes.otra_pct === null);

    const paro = v.tiempos.pendientes.find((x) => x.estado === 'FALLA');
    const datos = { lote: 'B-Q1-0233', turno: paro.turno, equipo: paro.equipo, desde: paro.desde };
    assert.match((await pedir('jq-t', 'clasificar', { ...datos, causa: 'OTRA' })).aviso.texto, /escribe cuál/);
    assert.match((await pedir('jq-t', 'clasificar', { ...datos, causa: 'INVENTADA' })).aviso.texto, /Escoge una causa/);
    assert.match((await pedir('jq-t', 'clasificar', { ...datos, desde: '2026-01-01T00:00:00.000Z', causa: 'LIMPIEZA' })).aviso.texto, /no está en los registros/);
    const una = await pedir('jq-t', 'clasificar', { ...datos, causa: 'OTRA', detalle: 'se cayó la red del robot' });
    assert.equal(una.aviso.texto, 'Causa anotada');
    assert.deepEqual([una.tiempos.resumen.sin_clasificar, una.tiempos.resumen.otra_pct], [antes.largos - 1, 100]);
    const corregida = await pedir('jq-t', 'clasificar', { ...datos, causa: 'FALLA_MECANICA' });
    assert.deepEqual([corregida.tiempos.resumen.sin_clasificar, corregida.tiempos.resumen.otra_pct], [antes.largos - 1, 0]);
    const enLote = corregida.tiempos.detalle.paros.find((x) => x.desde === paro.desde && x.equipo === paro.equipo);
    assert.deepEqual([enLote.clasificacion.causa, enLote.clasificacion.persona], ['FALLA_MECANICA', 'Jefe de quesería de prueba']);

    assert.match((await pedir('jq-t', 'explicar', { lote: 'B-Q1-0233', texto: 'corto' })).aviso.texto, /al menos 10/);
    const nota = await pedir('jq-t', 'explicar', { lote: 'B-Q1-0233', texto: 'falla del robot y cuarentena de materia prima' });
    assert.equal(nota.tiempos.detalle.explicaciones.length, 1);
    assert.equal(nota.tiempos.lotes.find((l) => l.id === 'B-Q1-0233').explicado, true);

    await entrar('co-t', 'co');
    const co = await pedir('co-t', 'tiempos', { lote: 'B-Q1-0233' });
    assert.deepEqual([co.sesion.anota_causa, co.sesion.explica], [false, false]);
    assert.match((await pedir('co-t', 'clasificar', { ...datos, causa: 'LIMPIEZA' })).aviso.texto, /la anotan el jefe/);
    assert.match((await pedir('co-t', 'explicar', { lote: 'B-Q1-0233', texto: 'no debería poder anotar' })).aviso.texto, /no anota explicaciones/);
    assert.equal((await pedir('anonimo', 'tiempos')).tiempos, null);
});

test('mensajes raros no tumban nada y ninguna respuesta lleva contraseñas ni resúmenes', { skip: SALTAR }, async () => {
    await entrar('ca', 'ca');
    const raros = [null, 'texto', 7, [], { accion: 'decidir' }, { accion: 'ver', unidad: "x'; DROP TABLE mes.unidad; --" },
        { accion: 'decidir', unidad: 'B-Q1-0231', estado: 'BORRADO', motivo: 'no existe', visto: 1 }, { accion: 'disponer', unidad: {} }];
    for (const r of raros) await pantalla.atender('ca', r);
    const v = await entrar('ca', 'ca');
    // 8: la falla anotada en la prueba anterior retuvo también los lotes que seguían en proceso
    assert.equal(v.lotes.length, 8);
    const texto = JSON.stringify(v);
    assert.ok(!texto.includes(CLAVE) && !/"(hash|sal|clave|persona_id)"/.test(texto));
});

test('el refresco automático de la pantalla no mantiene abierta una sesión abandonada', { skip: SALTAR }, async () => {
    await entrar('abandonada', 'ca');
    for (let minuto = 1; minuto <= 30; minuto++) {
        hora += 60000;
        assert.ok((await pedir('abandonada', 'refrescar')).sesion, 'minuto ' + minuto);
    }
    hora += 60000;
    const v = await pedir('abandonada', 'refrescar');
    assert.deepEqual([v.sesion, v.lotes], [null, []]);
});

test('con la base caída la pantalla lo dice, no guarda y se recupera', { skip: SALTAR }, async () => {
    await entrar('ca', 'ca');
    const visto = (await ver('ca', 'B-Q1-0233')).detalle.visto;
    servidor.detener();
    let v;
    try {
        v = await pedir('ca', 'decidir', { unidad: 'B-Q1-0233', estado: 'LIBERADO', motivo: 'con la base caída', visto });
    } finally { servidor.arrancar(); }
    assert.match(v.aviso.texto, /Nada se guardó/);
    assert.deepEqual(v.lotes, []);
    let despues;
    for (let i = 0; i < 10; i++) {
        despues = await ver('ca', 'B-Q1-0233');
        if (despues.detalle) break;
        await new Promise((ok) => setTimeout(ok, 500));
    }
    assert.equal(despues.detalle.estado, 'RETENIDO');
});
