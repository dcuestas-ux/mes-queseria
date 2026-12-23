// Los avisos del MES: cada uno es un PEDIDO a un rol («aprueba este turno», «decide sobre estos retenidos»). Cada aviso
// se guarda como correo en la bandeja (un archivo .eml) y, solo si alguien lo encendió, se envía. Si se atendió no se
// anota a mano: se calcula de lo que de verdad pasó en el MES.
// La contraseña del correo está en config/correo.local.json: aquí no se muestra ni se escribe en ningún mensaje.
'use strict';
const fs = require('fs');
const path = require('path');
const MailComposer = require('nodemailer/lib/mail-composer');
const { resumen, causasAnotadas } = require('./informes');
const { parosSinCausa } = require('./aprobacion');
const { parametros, enTransaccion, horaDePlanta, coma } = require('./comun');

const RECIENTE_MS = 24 * 3600 * 1000;       // lo más viejo no se avisa: la primera vez no sale una avalancha con la historia
const ESPERA_PDF_MS = 2 * 60 * 1000;        // el PDF del turno suele llegar un momento después que el registro
const RELLENO = /tu\.correo|ejemplo\.com|contraseña de aplicación|destinatario@/i;

const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const pct = (x) => (num(x) === null ? 'sin dato' : coma((Math.round(x * 1000) / 10).toFixed(1)) + ' %');
const cuantos = (x) => (num(x) === null ? 'sin dato' : x.toLocaleString('es-CO'));

// ───────── crear los avisos que falten ─────────
function avisoDeTurno(r, sinCausa, minimo, url, simulado) {
    const x = resumen(r);
    const provisional = x.provisional;
    const asunto = `${provisional ? 'Completar y aprobar' : 'Aprobar'} el turno del ${horaDePlanta(x.inicio)}`;
    const texto = [
        `Se cerró el turno que empezó el ${horaDePlanta(x.inicio)} y terminó el ${horaDePlanta(x.fin)}. Responsable: ${x.responsable || 'sin anotar'}.`,
        '',
        `OEE: ${pct(x.oee)}`,
        `Piezas buenas: ${cuantos(x.buenas)} · rechazadas: ${cuantos(x.rechazadas)}`,
        minimo === undefined ? null : `Paros de más de ${coma(minimo)} min sin causa anotada: ${sinCausa}`,
        '',
        provisional
            ? 'Qué se pide: el cierre es provisional (faltan el responsable o los trabajadores). Complétalo en el SCADA y, cuando llegue la versión completa, apruébalo en el MES.'
            : 'Qué se pide: revisar el informe y aprobarlo en el MES (sección Informes).',
        `MES: ${url} (en el computador donde está abierto)`,
        '',
        'Este aviso queda atendido cuando el turno se aprueba en el MES.',
        simulado ? 'Datos SIMULADOS: no son de planta.' : null
    ].filter((l) => l !== null).join('\n');
    return { tipo: 'APROBAR_TURNO', para: 'JQ', asunto, texto, refs: [['TURNO', x.id]] };
}

function avisoDeRetenidos(filas, url, simulado) {
    const porUnidad = new Map();
    for (const f of filas) porUnidad.set(f.unidad, f);                        // el motivo más reciente de cada uno
    const lista = [...porUnidad.values()];
    const n = lista.length;
    const asunto = n === 1 ? `Decidir sobre ${lista[0].unidad}, retenido` : `Decidir sobre ${n} retenidos`;
    const maximo = 25;
    const texto = [
        n === 1 ? 'Hay un retenido esperando a Calidad:' : `Hay ${n} retenidos esperando a Calidad:`,
        '',
        // si el MES guardó la razón concreta, va esa: «ver el MES» no le sirve a quien lee el correo
        ...lista.slice(0, maximo).map((f) => `- ${f.unidad} (${f.nombre}): ${String(f.razon || f.motivo || 'sin motivo anotado').slice(0, 220)}`),
        n > maximo ? `… y ${n - maximo} más: se ven en el MES.` : null,
        '',
        n === 1 ? 'Qué se pide: decidir sobre él en el MES (sección Calidad). Mientras tanto no se puede usar ni despachar.'
            : 'Qué se pide: decidir sobre cada uno en el MES (sección Calidad). Mientras tanto no se pueden usar ni despachar.',
        `MES: ${url} (en el computador donde está abierto)`,
        '',
        n === 1 ? 'Este aviso queda atendido cuando Calidad anota su decisión.' : 'Este aviso queda atendido cuando Calidad anota una decisión de cada uno.',
        simulado ? 'Datos SIMULADOS: no son de planta.' : null
    ].filter((l) => l !== null).join('\n');
    return { tipo: 'DECIDIR_RETENIDOS', para: 'CA', asunto, texto, refs: filas.map((f) => ['RETENCION', String(f.num)]) };
}

// Una decisión de una persona de Calidad posterior a la retención «d»: es lo que la atiende
const DESPUES_DE_CALIDAD = `SELECT y.en FROM mes.decision_calidad y WHERE y.unidad = d.unidad AND y.num > d.num AND NOT y.automatica
    AND EXISTS (SELECT 1 FROM mes.persona_rol q WHERE q.persona = y.persona AND q.rol = 'CA')`;

async function revisarAvisos(pool, { ahora = new Date(), simulado, url }) {
    return enTransaccion(pool, async (c) => {
        const desde = new Date(ahora.getTime() - RECIENTE_MS);
        const nuevos = [];
        const minimo = (await parametros(c)).paro_exige_causa_min;

        const turnos = (await c.query(`SELECT m.id::text AS id, m.contenido, m.simulado FROM mes.mensaje_vigente m
            WHERE m.tipo = 'registro_turno' AND NOT EXISTS (SELECT 1 FROM mes.aviso_ref r WHERE r.tipo = 'TURNO' AND r.ref = m.id::text)
              AND NOT EXISTS (SELECT 1 FROM mes.aprobacion_turno a WHERE a.turno = m.id AND a.huella = m.huella)
            ORDER BY m.num`)).rows
            .filter((f) => f.contenido.datos_de_ensayo !== true && Date.parse(f.contenido.fin) > desde.getTime());
        for (const t of turnos) {
            const sinCausa = parosSinCausa(t.contenido, await causasAnotadas(c, [t.id]), minimo).length;
            nuevos.push(avisoDeTurno(t.contenido, sinCausa, minimo, url, simulado || t.simulado));
        }

        // las retenciones nuevas van juntas en un solo aviso. Lo que retiene la propia Calidad no se le avisa
        const retenidos = (await c.query(`SELECT d.num::int AS num, d.unidad::text AS unidad, d.motivo,
                coalesce(m.nombre, q.nombre, 'producto sin identificar') AS nombre,
                CASE WHEN d.automatica THEN (SELECT z.texto FROM mes.retencion_motivo z WHERE z.unidad = d.unidad ORDER BY z.num DESC LIMIT 1) END AS razon
            FROM mes.decision_calidad d JOIN mes.estado_calidad e ON e.unidad = d.unidad JOIN mes.unidad u ON u.id = d.unidad
            LEFT JOIN mes.material m ON m.id = u.material LEFT JOIN mes.producto q ON q.id = u.producto
            WHERE d.estado = 'RETENIDO' AND e.estado = 'RETENIDO' AND d.en > $1
              AND (d.automatica OR NOT EXISTS (SELECT 1 FROM mes.persona_rol q2 WHERE q2.persona = d.persona AND q2.rol = 'CA'))
              AND NOT EXISTS (SELECT 1 FROM mes.aviso_ref r WHERE r.tipo = 'RETENCION' AND r.ref = d.num::text)
              AND NOT EXISTS (${DESPUES_DE_CALIDAD})
            ORDER BY d.num`, [desde])).rows;
        if (retenidos.length) nuevos.push(avisoDeRetenidos(retenidos, url, simulado));

        for (const a of nuevos) {
            const { rows } = await c.query('INSERT INTO mes.aviso (tipo, para_rol, asunto, texto, simulado, en) VALUES ($1, $2, $3, $4, $5, $6) RETURNING num',
                [a.tipo, a.para, a.asunto.slice(0, 200), a.texto.slice(0, 6000), simulado, ahora]);
            for (const [tipo, ref] of a.refs) await c.query('INSERT INTO mes.aviso_ref (aviso, tipo, ref) VALUES ($1, $2, $3)', [rows[0].num, tipo, ref]);
        }
        return nuevos.length;
    });
}

// ───────── la configuración del correo ─────────
// Sin archivo, no se envía nada. Si está mal escrito se dice, sin mostrar su contenido (el error de JSON lo traería)
function leerCorreo(ruta) {
    if (!ruta) return { config: null, mal: false };
    let crudo;
    try { crudo = fs.readFileSync(ruta, 'utf8'); } catch { return { config: null, mal: false }; }
    try { return { config: JSON.parse(crudo.replace(/^﻿/, '')), mal: false }; } catch { return { config: null, mal: true }; }
}
const lleno = (v) => typeof v === 'string' && v.trim().length > 0 && !RELLENO.test(v);
const destinoDe = (config, rol) => {
    const para = (config && config.para) || {};
    return [para[rol], para.defecto].find(lleno) || null;
};
const puedeEnviar = (config) => !!config && config.enviar === true && [config.servidor, config.usuario, config.contrasena].every(lleno);

const transporteReal = (config) => require('nodemailer').createTransport({
    host: config.servidor, port: Number(config.puerto) || 465, secure: config.seguro !== false,
    auth: { user: config.usuario, pass: config.contrasena }, connectionTimeout: 20000, socketTimeout: 30000
});

const armar = (mensaje) => new Promise((ok, mal) => new MailComposer(mensaje).compile().build((e, b) => (e ? mal(e) : ok(b))));
const anotarSalida = (pool, aviso, canal, resultado, detalle) => pool.query(
    'INSERT INTO mes.aviso_salida (aviso, canal, resultado, detalle) VALUES ($1, $2, $3, $4)', [aviso, canal, resultado, detalle ? String(detalle).slice(0, 300) : null]);

// ───────── entregar ─────────
/* Guarda el correo en la bandeja y, solo si está encendido, lo envía UNA vez. Devuelve false si todavía espera el PDF */
async function entregar(pool, a, { carpeta, config = null, nombreRol, transporte = transporteReal, ahora = new Date() }) {
    const adjuntos = [];
    let cuerpo = a.texto;
    if (a.tipo === 'APROBAR_TURNO') {
        const pdf = (await pool.query(`SELECT p.turno::text AS turno, p.contenido FROM mes.aviso_ref r JOIN mes.informe_pdf p ON p.turno::text = r.ref
            WHERE r.aviso = $1 AND r.tipo = 'TURNO' ORDER BY p.num DESC LIMIT 1`, [a.num])).rows[0];
        if (pdf) adjuntos.push({ filename: pdf.turno + '.pdf', content: pdf.contenido, contentType: 'application/pdf' });
        else if (ahora.getTime() - new Date(a.en).getTime() < ESPERA_PDF_MS) return false;
        else cuerpo += '\n\nEl PDF del turno no había llegado al MES cuando salió este correo.';
    }
    const destino = destinoDe(config, a.para_rol);
    const de = config && lleno(config.usuario) ? config.usuario : 'mes@mes.invalid';
    const para = destino || { name: nombreRol, address: a.para_rol.toLowerCase() + '@mes.invalid' };
    const copia = config && lleno(config.copia) ? config.copia : undefined;
    const eml = await armar({
        from: { name: 'MES Quesería', address: de }, to: para, cc: copia, date: new Date(a.en),
        subject: (a.simulado ? '[SIMULADO] ' : '') + a.asunto, text: cuerpo, attachments: adjuntos
    });

    const nombre = `${horaDePlanta(a.en).replace(/^(\d\d)\/(\d\d) (\d\d):(\d\d)$/, '$2$1-$3$4')}-${a.num}-${a.tipo.toLowerCase()}.eml`;
    try {
        await fs.promises.mkdir(carpeta, { recursive: true });
        await fs.promises.writeFile(path.join(carpeta, nombre), eml);
    } catch (e) {
        // se vuelve a intentar en la siguiente revisión; la falla se anota una sola vez
        if (!(await pool.query(`SELECT 1 FROM mes.aviso_salida WHERE aviso = $1 AND canal = 'BANDEJA'`, [a.num])).rowCount) {
            await anotarSalida(pool, a.num, 'BANDEJA', 'FALLIDO', 'No se pudo escribir en la carpeta de la bandeja (' + (e.code || 'error') + ')');
        }
        return true;
    }
    await anotarSalida(pool, a.num, 'BANDEJA', 'GUARDADO', nombre);

    if (!puedeEnviar(config)) return true;
    if (!destino) { await anotarSalida(pool, a.num, 'CORREO', 'FALLIDO', `No hay dirección para ${nombreRol} en la configuración`); return true; }
    try {
        await transporte(config).sendMail({ envelope: { from: de, to: [destino, ...(copia ? [copia] : [])] }, raw: eml });
        await anotarSalida(pool, a.num, 'CORREO', 'ENVIADO', null);
    } catch (e) {
        const detalle = String(e.message || 'error').split(String(config.contrasena)).join('…');
        await anotarSalida(pool, a.num, 'CORREO', 'FALLIDO', detalle);
    }
    return true;
}

// los avisos que todavía no tienen su copia en la bandeja
const porEntregar = async (pool) => (await pool.query(`SELECT a.num::int AS num, a.tipo, a.para_rol, k.nombre AS rol, a.asunto, a.texto, a.simulado, a.en
    FROM mes.aviso a JOIN mes.rol k ON k.codigo = a.para_rol
    WHERE NOT EXISTS (SELECT 1 FROM mes.aviso_salida s WHERE s.aviso = a.num AND s.canal = 'BANDEJA' AND s.resultado = 'GUARDADO')
    ORDER BY a.num LIMIT 50`)).rows;

// ───────── lo que se muestra ─────────
async function listaAvisos(pool, limite = 60) {
    const r = await pool.query(`SELECT a.num::int AS num, a.tipo, k.nombre AS para, a.asunto, a.texto, a.simulado, a.en,
            (SELECT p.en FROM mes.aviso_ref r JOIN mes.mensaje_vigente m ON m.tipo = 'registro_turno' AND m.id::text = r.ref
                JOIN mes.aprobacion_turno p ON p.turno = m.id AND p.huella = m.huella WHERE r.aviso = a.num AND r.tipo = 'TURNO' LIMIT 1) AS turno_aprobado,
            (SELECT min(r.ref) FROM mes.aviso_ref r WHERE r.aviso = a.num AND r.tipo = 'TURNO') AS turno,
            x.total, x.faltan, x.decidido,
            s.bandeja, s.correo, s.correo_detalle, s.correo_en
        FROM mes.aviso a JOIN mes.rol k ON k.codigo = a.para_rol
        LEFT JOIN LATERAL (SELECT count(*)::int AS total, count(*) FILTER (WHERE z.cuando IS NULL)::int AS faltan, max(z.cuando) AS decidido
            FROM (SELECT (SELECT min(w.en) FROM (${DESPUES_DE_CALIDAD}) w) AS cuando
                  FROM mes.aviso_ref r JOIN mes.decision_calidad d ON d.num::text = r.ref WHERE r.aviso = a.num AND r.tipo = 'RETENCION') z) x ON true
        LEFT JOIN LATERAL (SELECT
              (SELECT y.detalle FROM mes.aviso_salida y WHERE y.aviso = a.num AND y.canal = 'BANDEJA' AND y.resultado = 'GUARDADO' LIMIT 1) AS bandeja,
              (SELECT y.resultado FROM mes.aviso_salida y WHERE y.aviso = a.num AND y.canal = 'CORREO' ORDER BY y.num DESC LIMIT 1) AS correo,
              (SELECT y.detalle FROM mes.aviso_salida y WHERE y.aviso = a.num AND y.canal = 'CORREO' ORDER BY y.num DESC LIMIT 1) AS correo_detalle,
              (SELECT y.en FROM mes.aviso_salida y WHERE y.aviso = a.num AND y.canal = 'CORREO' ORDER BY y.num DESC LIMIT 1) AS correo_en) s ON true
        ORDER BY a.num DESC LIMIT $1`, [limite]);
    return r.rows.map((f) => {
        const turno = f.tipo === 'APROBAR_TURNO';
        const atendido = turno ? f.turno_aprobado : (f.total > 0 && f.faltan === 0 ? f.decidido : null);
        return {
            num: f.num, tipo: f.tipo, para: f.para, asunto: f.asunto, texto: f.texto, simulado: f.simulado, en: f.en,
            turno: f.turno, atendido, faltan: turno ? (atendido ? 0 : 1) : f.faltan, total: turno ? 1 : f.total,
            bandeja: f.bandeja, correo: f.correo, correo_detalle: f.correo_detalle, correo_en: f.correo_en
        };
    });
}

// ───────── revisar cada cierto tiempo ─────────
function crearVigia({ base, carpeta, rutaCorreo = null, url, simulado = true, cadaMs = 30000, transporte, registrar = console.error }) {
    const estado = { activo: !!carpeta, envio: 'apagado', problema: false };
    let enCurso = null, reloj = null, primero = null;
    const envioDe = () => {
        const { config, mal } = leerCorreo(rutaCorreo);
        return { config, envio: mal ? 'mal_escrito' : puedeEnviar(config) ? 'encendido' : 'apagado' };
    };
    async function una(ahora = new Date()) {
        try {
            const pool = await base();
            await revisarAvisos(pool, { ahora, simulado, url });
            // la configuración se lee cada vez: encender el envío no pide cerrar el MES
            const { config, envio } = envioDe();
            estado.envio = envio;
            for (const a of await porEntregar(pool)) await entregar(pool, a, { carpeta, config, nombreRol: a.rol, transporte, ahora });
            estado.problema = false;
        } catch (e) {
            if (!estado.problema) registrar('[MES] no pude preparar los avisos: ' + e.message);          // una vez, no cada revisión
            estado.problema = true;
        }
    }
    const ahora = (cuando) => {
        if (!carpeta) return Promise.resolve();
        if (!enCurso) enCurso = una(cuando).finally(() => { enCurso = null; });
        return enCurso;
    };
    return {
        estado: () => ({ ...estado, envio: carpeta ? envioDe().envio : 'apagado' }),
        ahora,
        iniciar() {
            if (!carpeta || reloj) return;
            primero = setTimeout(() => ahora(), 4000);
            reloj = setInterval(() => ahora(), cadaMs);
            primero.unref(); reloj.unref();
        },
        async detener() { clearTimeout(primero); clearInterval(reloj); reloj = null; if (enCurso) await enCurso; }
    };
}

module.exports = { revisarAvisos, entregar, porEntregar, listaAvisos, crearVigia, leerCorreo, puedeEnviar, destinoDe };
