// Los informes llegan solos: el MES revisa la carpeta donde el SCADA archiva cada registro y su PDF. Solo LEE: no
// escribe, no mueve ni borra nada del SCADA, y no abre ningún archivo que no sea un registro o el PDF de un turno.
// Como el SCADA guarda ahí todos sus informes, también llegan los de cuando el MES estaba apagado.
// Solo en la base de pruebas: los registros de hoy son simulados y el SCADA no los marca.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { importar } = require('./importador');
const { MAX_BYTES } = require('./registros');
const { dondeEstaElScada } = require('./donde_scada');

// la carpeta del SCADA la busca src/donde_scada.js: no tiene que ser vecina de la del MES
const POR_DEFECTO = path.join(dondeEstaElScada({ env: {} }).carpeta, 'informes');
const REGISTRO = /^(TURNO-E16-\d{8}-\d{4}|ORDEN-[A-Za-z0-9_.\-]{1,50})\.json$/;
const MAX_PDF = 10 * 1024 * 1024;

// MES_SCADA_INFORMES: otra carpeta, o «no» para no revisar ninguna
const carpetaScada = (env = process.env) => (env.MES_SCADA_INFORMES === 'no' ? null
    : env.MES_SCADA_INFORMES || (env.SCADA_DIR ? path.join(env.SCADA_DIR, 'informes') : POR_DEFECTO));

// lo que se dice en la ventana del MES al arrancar: dónde está leyendo, o por qué no encuentra al SCADA
function avisoDelScada(env = process.env) {
    if (env.MES_SCADA_INFORMES === 'no') return null;
    if (env.MES_SCADA_INFORMES) return `[MES] Informes del SCADA: ${env.MES_SCADA_INFORMES}${fs.existsSync(env.MES_SCADA_INFORMES) ? '' : ' (NO EXISTE: revisa MES_SCADA_INFORMES)'}`;
    const d = dondeEstaElScada({ env });
    return d.encontrada ? `[MES] SCADA encontrado en ${d.carpeta}`
        : `[MES] NO ENCUENTRO EL SCADA: ${d.porque}. No llegarán solos los informes de turno. ${env.SCADA_DIR ? 'Corrige esa variable' : 'Escribe su ruta en config/carpeta_scada.txt'} y vuelve a abrir el MES.`;
}

// un PDF a medio escribir no tiene su marca de final: se deja para la siguiente revisión
const pdfCompleto = (b) => b.length >= 100 && b.subarray(0, 5).toString('latin1') === '%PDF-' && b.subarray(-1024).includes('%%EOF');

/* Una revisión de la carpeta. «vistos» recuerda lo ya leído (tamaño y fecha) para no releerlo.
   Devuelve { existe, nuevos, corregidos, pdfs, rechazados: [nombres] } */
async function revisar(pool, almacen, carpeta, vistos = new Map()) {
    const r = { existe: true, nuevos: 0, corregidos: 0, pdfs: 0, rechazados: [] };
    let entradas;
    try { entradas = await fs.promises.readdir(carpeta, { withFileTypes: true }); } catch { return { ...r, existe: false }; }
    // solo archivos de verdad: un enlace no se sigue
    const archivos = new Set(entradas.filter((e) => e.isFile()).map((e) => e.name));
    const registros = [...archivos].filter((n) => REGISTRO.test(n)).sort();
    const leer = async (nombre, maximo) => {
        const ruta = path.join(carpeta, nombre);
        const s = await fs.promises.stat(ruta);
        const marca = `${s.size}·${s.mtimeMs}`;
        if (vistos.get(nombre) === marca) return null;
        return { marca, datos: s.size > maximo ? null : await fs.promises.readFile(ruta) };
    };
    for (const nombre of registros) {
        const a = await leer(nombre, MAX_BYTES);
        if (!a) continue;
        const hecho = a.datos ? await importar(almacen, a.datos.toString('utf8'), { simulado: true, fuente: nombre }) : { estado: 'rechazado' };
        if (hecho.estado === 'error') continue;                   // falló la base: se vuelve a intentar
        if (hecho.estado === 'rechazado') r.rechazados.push(nombre);
        if (hecho.estado === 'nuevo') r.nuevos++;
        if (hecho.estado === 'corregido') r.corregidos++;
        vistos.set(nombre, a.marca);
    }
    for (const nombre of registros.filter((n) => n.startsWith('TURNO-'))) {
        const pdf = nombre.replace(/\.json$/, '.pdf');
        if (!archivos.has(pdf)) continue;
        const a = await leer(pdf, MAX_PDF);
        if (!a) continue;
        if (!a.datos) { r.rechazados.push(pdf); vistos.set(pdf, a.marca); continue; }
        if (!pdfCompleto(a.datos)) continue;
        const turno = nombre.replace(/\.json$/, '');
        // solo el PDF de un turno cuyo registro el MES ya tiene
        if (!(await pool.query(`SELECT 1 FROM mes.mensaje_scada WHERE tipo = 'registro_turno' AND id::text = $1 LIMIT 1`, [turno])).rowCount) continue;
        const g = await pool.query(`INSERT INTO mes.informe_pdf (turno, huella, contenido, fuente, simulado) VALUES ($1, $2, $3, $4, true) ON CONFLICT (turno, huella) DO NOTHING`,
            [turno, crypto.createHash('sha256').update(a.datos).digest('hex'), a.datos, pdf]);
        r.pdfs += g.rowCount;
        vistos.set(pdf, a.marca);
    }
    return r;
}

/* Revisa la carpeta cada cierto tiempo. alLlegar(pool) corre cuando entran registros: las reglas de calidad actúan
   al llegar los datos. El estado es lo que se le puede mostrar a una persona (sin rutas del computador). */
function crearRecolector({ base, carpeta, cadaMs = 10000, alLlegar = async () => { }, registrar = console.error }) {
    const vistos = new Map(), rechazados = new Set();
    const estado = { activo: !!carpeta, cada_s: Math.round(cadaMs / 1000), existe: null, revisada: null, ultima_llegada: null, rechazados: 0, problema: false };
    let enCurso = null, reloj = null, primero = null, porSincronizar = false;
    async function una() {
        try {
            const pool = await base();
            const { crearAlmacenPg } = require('./almacen_pg');
            const r = await revisar(pool, crearAlmacenPg(pool), carpeta, vistos);
            for (const x of r.rechazados) rechazados.add(x);
            if (r.nuevos || r.corregidos) porSincronizar = true;
            if (porSincronizar) { await alLlegar(pool); porSincronizar = false; }
            if (r.nuevos || r.corregidos || r.pdfs) estado.ultima_llegada = new Date();
            Object.assign(estado, { existe: r.existe, revisada: new Date(), rechazados: rechazados.size, problema: false });
        } catch (e) {
            if (!estado.problema) registrar('[MES] no pude revisar los informes del SCADA: ' + e.message);       // una vez, no cada revisión
            estado.problema = true;
        }
    }
    // dos revisiones nunca corren a la vez
    const ahora = () => {
        if (!carpeta) return Promise.resolve();
        if (!enCurso) enCurso = una().finally(() => { enCurso = null; });
        return enCurso;
    };
    return {
        estado: () => ({ ...estado }),
        ahora,
        iniciar() {
            if (!carpeta || reloj) return;
            primero = setTimeout(ahora, 1500);
            reloj = setInterval(ahora, cadaMs);
            primero.unref(); reloj.unref();
        },
        async detener() { clearTimeout(primero); clearInterval(reloj); reloj = null; if (enCurso) await enCurso; }
    };
}

module.exports = { revisar, crearRecolector, carpetaScada, avisoDelScada, pdfCompleto, POR_DEFECTO };
