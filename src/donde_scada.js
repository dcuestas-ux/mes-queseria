// Dónde está la carpeta del SCADA. No tiene que ser vecina de la del MES. Se mira, en este orden:
//   1) la variable de entorno SCADA_DIR
//   2) el archivo config/carpeta_scada.txt (una línea con la ruta; es de cada computador y no va a git)
//   3) se busca una carpeta «P3_SCADA» alrededor del MES: subiendo de nivel y mirando dentro de las carpetas vecinas
// Lo escrito a mano (1 y 2) manda aunque esté mal: así el error se ve, en vez de leer otra copia sin avisar.
// Solo mira si las carpetas existen: no escribe nada ni abre archivos del SCADA.
'use strict';
const fs = require('fs');
const path = require('path');

const RAIZ = path.join(__dirname, '..');
const NOMBRE = 'P3_SCADA';
const NOMBRES = [NOMBRE, 'scada-termoformadora'];   // nombre local y nombre del repositorio
const ANOTADA = path.join('config', 'carpeta_scada.txt');
// un archivo que solo tiene el SCADA de verdad: una carpeta vacía con ese nombre no cuenta
const esScada = (c) => fs.existsSync(path.join(c, 'tools', 'funciones', '60_recibir_orden.js'));

const subcarpetas = (c) => {
    try { return fs.readdirSync(c, { withFileTypes: true }).filter((e) => e.isDirectory()).map((e) => e.name).sort(); } catch { return []; }
};

// lo más cercano gana; si en un mismo nivel hay varias copias, no se adivina
function buscarAlrededor(raiz, niveles = 6) {
    let carpeta = path.dirname(path.resolve(raiz));
    for (let i = 0; i < niveles; i++) {
        const directas = NOMBRES.map((n) => path.join(carpeta, n)).filter(esScada);
        if (directas.length) return directas;
        const dentro = subcarpetas(carpeta).flatMap((s) => NOMBRES.map((n) => path.join(carpeta, s, n))).filter(esScada);
        if (dentro.length) return dentro;
        const arriba = path.dirname(carpeta);
        if (arriba === carpeta) break;
        carpeta = arriba;
    }
    return [];
}

/* { carpeta, encontrada, como, porque }. «carpeta» siempre trae una ruta: si no se encontró, la que se
   esperaba (la escrita a mano, o la vecina de siempre), para que quien la use vea que no está. */
function dondeEstaElScada({ env = process.env, raiz = RAIZ } = {}) {
    const fijada = (carpeta, como) => ({
        carpeta, como, encontrada: esScada(carpeta),
        porque: esScada(carpeta) ? null : `${como} dice «${carpeta}» y ahí no está el SCADA`
    });
    if (env.SCADA_DIR) return fijada(env.SCADA_DIR, 'la variable SCADA_DIR');
    let anotada = '';
    try { anotada = fs.readFileSync(path.join(raiz, ANOTADA), 'utf8').replace(/^\uFEFF/, '').split(/\r?\n/)[0].trim().replace(/^"(.*)"$/, '$1'); } catch { /* no hay archivo */ }
    if (anotada) return fijada(path.resolve(raiz, anotada), ANOTADA);
    const halladas = buscarAlrededor(raiz);
    if (halladas.length === 1) return { carpeta: halladas[0], como: 'búsqueda', encontrada: true, porque: null };
    return {
        carpeta: path.join(raiz, '..', NOMBRE), como: 'búsqueda', encontrada: false,
        porque: halladas.length ? `hay varias carpetas ${NOMBRE} (${halladas.join(' y ')}) y no sé cuál es`
            : `no hay ninguna carpeta ${NOMBRE} alrededor del MES`
    };
}

module.exports = { dondeEstaElScada, buscarAlrededor, ANOTADA, NOMBRE };
