// Los avisos por correo: uno por cosa, nada de la historia vieja, atendidos según lo que de verdad pasó, y que
// NUNCA se envíe nada si no está encendido. Ninguna prueba usa un servidor de correo ni la configuración del usuario.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { levantar, SALTAR, RAIZ } = require('./pg_temporal');

const BASE = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
const archivos = ['tres_turnos', 'dia_tipico'].flatMap((d) => fs.readdirSync(path.join(BASE, d)).map((f) => path.join(BASE, d, f)));
const turnos = archivos.filter((f) => path.basename(f).startsWith('TURNO-')).map((f) => JSON.parse(fs.readFileSync(f, 'utf8')));
const URL = 'http://127.0.0.1:1882/dashboard/calidad';
const CLAVE = 'abcd efgh ijkl mnop';
const CONFIG = { enviar: true, servidor: 'smtp.correo.invalid', puerto: 465, seguro: true, usuario: 'mes@planta.invalid', contrasena: CLAVE, para: { JQ: 'jefe@planta.invalid', CA: 'calidad@planta.invalid' } };
// una hora después del último cierre: ahí «ayer y hoy» son recientes
const AHORA = new Date(Math.max(...turnos.map((t) => Date.parse(t.fin))) + 3600000);
const RECIENTES = turnos.filter((t) => Date.parse(t.fin) > AHORA.getTime() - 24 * 3600000 && t.datos_de_ensayo !== true).map((t) => t.id).sort();
let servidor, pool, almacen, avisos, aprobacion, calidad, carpeta;

const sesion = async (usuario) => {
    const r = await pool.query('SELECT x.id, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id WHERE x.usuario = $1 GROUP BY x.id', [usuario + '.prueba']);
    return { persona: r.rows[0].id, roles: r.rows[0].roles };
};
const filas = async (sql, args) => (await pool.query(sql, args)).rows;
const revisar = (ahora = AHORA) => avisos.revisarAvisos(pool, { ahora, simulado: true, url: URL });
const falso = () => { const enviados = []; return { enviados, crear: () => ({ sendMail: async (m) => { enviados.push(m); } }) }; };
const minutos = (a, n) => new Date(new Date(a.en).getTime() + n * 60000);
const deTurno = async (id) => {
    const [ref] = await filas(`SELECT aviso::int AS num FROM mes.aviso_ref WHERE tipo = 'TURNO' AND ref = $1`, [id]);
    return (await avisos.porEntregar(pool)).find((a) => a.num === ref.num);
};

test.before(async () => {
    if (SALTAR) return;
    servidor = await levantar();
    const r = servidor.preparar();
    assert.equal(r.status, 0, r.stdout + r.stderr);
    pool = await require('../src/conexion').conectar('pruebas', servidor.config);
    almacen = require('../src/almacen_pg').crearAlmacenPg(pool);
    avisos = require('../src/avisos'); aprobacion = require('../src/aprobacion'); calidad = require('../src/calidad');
    const { importar } = require('../src/importador');
    for (const f of archivos) await importar(almacen, fs.readFileSync(f, 'utf8'), { simulado: true });
    await calidad.sincronizarLotes(pool, almacen);
    carpeta = path.join(servidor.tmp, 'bandeja');
});
test.after(async () => { if (pool) await pool.end(); if (servidor) servidor.borrar(); });

test('sin dirección o sin encender no se puede enviar', () => {
    const { puedeEnviar, destinoDe, leerCorreo } = require('../src/avisos');
    assert.equal(puedeEnviar(CONFIG), true);
    for (const mal of [null, { ...CONFIG, enviar: false }, { ...CONFIG, enviar: 'si' }, { ...CONFIG, contrasena: '' },
        { ...CONFIG, contrasena: 'contraseña de aplicación de 16 letras' }, { ...CONFIG, usuario: 'tu.correo@gmail.com' }]) assert.equal(puedeEnviar(mal), false);
    const ejemplo = JSON.parse(fs.readFileSync(path.join(RAIZ, 'config', 'correo.ejemplo.json'), 'utf8'));
    assert.equal(puedeEnviar({ ...ejemplo, enviar: true }), false, 'el ejemplo sin llenar no envía');
    assert.equal(destinoDe(ejemplo, 'JQ'), null);
    assert.equal(destinoDe({ para: { defecto: 'x@planta.invalid' } }, 'CA'), 'x@planta.invalid');
    assert.deepEqual(leerCorreo(path.join(RAIZ, 'no-existe.json')), { config: null, mal: false });
});

test('una configuración mal escrita se dice sin mostrar su contenido', () => {
    const { leerCorreo } = require('../src/avisos');
    const os = require('os');
    const ruta = path.join(fs.mkdtempSync(path.join(os.tmpdir(), 'mes-correo-')), 'c.json');
    fs.writeFileSync(ruta, `{ "contrasena": "${CLAVE}", }`);
    assert.deepEqual(leerCorreo(ruta), { config: null, mal: true });
    fs.rmSync(path.dirname(ruta), { recursive: true, force: true });
});

test('lo de hace más de un día no se avisa: la primera vez no sale una avalancha', { skip: SALTAR }, async () => {
    assert.equal(await revisar(new Date(Date.now() + 10 * 86400000)), 0);
});

test('un aviso por turno reciente y uno que junta los retenidos, sin repetirlos', { skip: SALTAR }, async () => {
    const retenidos = await filas(`SELECT unidad::text AS unidad FROM mes.estado_calidad WHERE estado = 'RETENIDO'`);
    assert.ok(retenidos.length > 0 && RECIENTES.length > 0);
    assert.equal(await revisar(), RECIENTES.length + 1);
    assert.equal(await revisar(), 0);
    const lista = await avisos.listaAvisos(pool);
    assert.deepEqual(lista.filter((a) => a.tipo === 'APROBAR_TURNO').map((a) => a.turno).sort(), RECIENTES);
    assert.ok(lista.filter((a) => a.tipo === 'APROBAR_TURNO').every((a) => a.para === 'Jefe de quesería' && !a.atendido));
    const r = lista.find((a) => a.tipo === 'DECIDIR_RETENIDOS');
    assert.equal(r.para, 'Calidad');
    const [razon] = await filas(`SELECT z.texto FROM mes.retencion_motivo z JOIN mes.estado_calidad e ON e.unidad = z.unidad WHERE e.estado = 'RETENIDO' ORDER BY z.num DESC LIMIT 1`);
    assert.ok(r.texto.includes(razon.texto.slice(0, 60)), 'lleva la razón concreta, no «ver el MES»');
    for (const x of retenidos) assert.ok(r.texto.includes(x.unidad), x.unidad);
    assert.deepEqual([r.atendido, r.faltan > 0, r.faltan === r.total], [null, true, true]);
    assert.ok(lista.every((a) => a.simulado && /SIMULADOS/.test(a.texto) && a.texto.includes(URL)));
});

test('el correo del turno espera el PDF un momento; guarda la copia y no envía nada si no está encendido', { skip: SALTAR }, async () => {
    const id = RECIENTES.find((x) => turnos.find((t) => t.id === x).datos_turno_completos === true) || RECIENTES[0];
    const a = await deTurno(id);
    const t = falso();
    assert.equal(await avisos.entregar(pool, a, { carpeta, config: null, nombreRol: a.rol, transporte: t.crear, ahora: minutos(a, 0.5) }), false);
    assert.equal(fs.existsSync(carpeta), false);
    const pdf = Buffer.concat([Buffer.from('%PDF-1.4\n'), Buffer.alloc(200, 32), Buffer.from('\n%%EOF\n')]);
    await pool.query('INSERT INTO mes.informe_pdf (turno, huella, contenido, fuente, simulado) VALUES ($1, $2, $3, $4, true)', [id, 'b'.repeat(64), pdf, id + '.pdf']);
    // sin configuración, y con ella pero apagada: nunca se llama al transporte
    assert.equal(await avisos.entregar(pool, a, { carpeta, config: { ...CONFIG, enviar: false }, nombreRol: a.rol, transporte: t.crear, ahora: minutos(a, 0.5) }), true);
    assert.equal(t.enviados.length, 0);
    const [archivo] = fs.readdirSync(carpeta);
    assert.match(archivo, /^\d{4}-\d{4}-\d+-aprobar_turno\.eml$/);
    const eml = fs.readFileSync(path.join(carpeta, archivo), 'utf8');
    assert.match(eml, /^Subject: \[SIMULADO\]/m);
    assert.match(eml, /^To: jefe@planta\.invalid/m);
    assert.match(eml, /Content-Type: application\/pdf/);
    assert.ok(eml.includes(id + '.pdf'));
    assert.ok(!eml.includes(CLAVE));
    assert.deepEqual(await filas('SELECT canal, resultado FROM mes.aviso_salida WHERE aviso = $1', [a.num]), [{ canal: 'BANDEJA', resultado: 'GUARDADO' }]);
    assert.ok(!(await avisos.porEntregar(pool)).some((x) => x.num === a.num));
});

test('encendido se envía una sola vez a quien corresponde, y una falla no muestra la contraseña', { skip: SALTAR }, async () => {
    const pendientes = await avisos.porEntregar(pool);
    const retenidos = pendientes.find((a) => a.tipo === 'DECIDIR_RETENIDOS');
    const t = falso();
    await avisos.entregar(pool, retenidos, { carpeta, config: CONFIG, nombreRol: retenidos.rol, transporte: t.crear, ahora: minutos(retenidos, 0) });
    assert.equal(t.enviados.length, 1);
    assert.deepEqual(t.enviados[0].envelope, { from: CONFIG.usuario, to: ['calidad@planta.invalid'] });
    assert.match(t.enviados[0].raw.toString('utf8'), /^Subject: \[SIMULADO\] Decidir/m);
    let n = (await avisos.listaAvisos(pool)).find((a) => a.num === retenidos.num);
    assert.equal(n.correo, 'ENVIADO');
    assert.ok(!(await avisos.porEntregar(pool)).some((x) => x.num === retenidos.num), 'no se vuelve a enviar');

    // otro aviso, y el servidor falla diciendo la contraseña
    const otro = (await avisos.porEntregar(pool))[0];
    assert.ok(otro, 'queda otro aviso sin entregar para probar la falla');
    {
        const malo = () => ({ sendMail: async () => { throw new Error(`535 la clave ${CLAVE} no sirve`); } });
        await avisos.entregar(pool, otro, { carpeta, config: CONFIG, nombreRol: otro.rol, transporte: malo, ahora: minutos(otro, 5) });
        n = (await avisos.listaAvisos(pool)).find((a) => a.num === otro.num);
        assert.deepEqual([n.correo, n.correo_detalle.includes(CLAVE), /535/.test(n.correo_detalle)], ['FALLIDO', false, true]);
        assert.ok(n.bandeja, 'la copia en la bandeja queda aunque el envío falle');
    }
});

test('un aviso queda atendido por lo que pasa en el MES, no porque alguien lo marque', { skip: SALTAR }, async () => {
    const ca = await sesion('ca'), jq = await sesion('jq'), op = await sesion('op');
    let lista = await avisos.listaAvisos(pool);
    const r = lista.find((a) => a.tipo === 'DECIDIR_RETENIDOS');
    const unidades = (await filas(`SELECT DISTINCT d.unidad::text AS u FROM mes.aviso_ref x JOIN mes.decision_calidad d ON d.num::text = x.ref WHERE x.aviso = $1 AND x.tipo = 'RETENCION'`, [r.num])).map((x) => x.u);
    const ultimo = async (u) => (await filas('SELECT max(num)::int AS n FROM mes.decision_calidad WHERE unidad::text = $1', [u]))[0].n;
    // que otra persona vuelva a retener no lo atiende
    await calidad.decidir(pool, op, { unidad: unidades[0], estado: 'RETENIDO', motivo: 'lo sigo viendo mal', visto: await ultimo(unidades[0]) });
    assert.equal((await avisos.listaAvisos(pool)).find((a) => a.num === r.num).faltan, r.faltan);
    for (const [i, u] of unidades.entries()) {
        await calidad.decidir(pool, ca, { unidad: u, estado: 'RETENIDO', motivo: 'se mantiene retenido para análisis', visto: await ultimo(u) });
        const ahora = (await avisos.listaAvisos(pool)).find((a) => a.num === r.num);
        assert.equal(!!ahora.atendido, i === unidades.length - 1);
    }
    const aviso = lista.find((a) => a.tipo === 'APROBAR_TURNO' && turnos.find((t) => t.id === a.turno).datos_turno_completos === true);
    const rev = await aprobacion.revisionTurno(pool, aviso.turno);
    await aprobacion.aprobarTurno(pool, jq, { turno: aviso.turno, huella: rev.huella, observacion: 'revisado en la reunión' });
    assert.ok((await avisos.listaAvisos(pool)).find((a) => a.num === aviso.num).atendido);
});

test('la vigilancia prepara y guarda los avisos pendientes, y la historia no se borra', { skip: SALTAR }, async () => {
    const vigia = avisos.crearVigia({ base: async () => pool, carpeta: path.join(servidor.tmp, 'bandeja-vigia'), rutaCorreo: path.join(servidor.tmp, 'no-hay.json'), url: URL });
    await vigia.ahora(new Date(AHORA.getTime() + 10 * 60000));
    assert.deepEqual(vigia.estado(), { activo: true, envio: 'apagado', problema: false });
    assert.equal((await avisos.porEntregar(pool)).length, 0);
    await vigia.detener();
    assert.equal(avisos.crearVigia({ base: async () => pool, carpeta: null }).estado().activo, false);
    await assert.rejects(pool.query('DELETE FROM mes.aviso'), /permission denied|permiso denegado/);
    await assert.rejects(pool.query('UPDATE mes.aviso_salida SET resultado = $1', ['ENVIADO']), /permission denied|permiso denegado/);
});
