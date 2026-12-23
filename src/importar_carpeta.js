// Importa los registros de una carpeta, dos veces, y muestra el resumen.
//   node src/importar_carpeta.js datos_prueba/scada_simulado             en memoria: al cerrar no queda nada
//   node src/importar_carpeta.js datos_prueba/scada_simulado --guardar   en la base de PRUEBAS
// Los registros se marcan como SIMULADOS. La base real los rechaza, y este programa no entra en ella.
'use strict';
const fs = require('fs');
const path = require('path');
const { crearAlmacen } = require('./almacen_memoria');
const { importar } = require('./importador');
const { proyectar, totales } = require('./proyeccion');

const archivos = (dir) => fs.readdirSync(dir, { withFileTypes: true }).flatMap((e) => {
    const p = path.join(dir, e.name);
    return e.isDirectory() ? archivos(p) : (/^(TURNO|ORDEN)-.*\.json$/.test(e.name) ? [p] : []);
}).sort();

async function main() {
    const argumentos = process.argv.slice(2);
    const guardar = argumentos.includes('--guardar');
    const dir = argumentos.find((a) => !a.startsWith('--')) || path.join(__dirname, '..', 'datos_prueba', 'scada_simulado');
    let pool = null;
    if (guardar) pool = await require('./conexion').conectar('pruebas');
    const almacen = guardar ? require('./almacen_pg').crearAlmacenPg(pool) : crearAlmacen();
    const cuenta = {};
    for (const vuelta of [1, 2]) {
        for (const f of archivos(dir)) {
            const r = await importar(almacen, fs.readFileSync(f, 'utf8'), { simulado: true, fuente: path.basename(f) });
            const k = `vuelta ${vuelta} · ${r.estado}`;
            cuenta[k] = (cuenta[k] || 0) + 1;
            if (r.estado === 'rechazado' || r.estado === 'error') console.log(path.basename(f), r.motivos.join('; '));
        }
    }
    if (pool) {
        // las reglas actúan al llegar los datos, no solo cuando alguien abre la pantalla
        const r = await require('./calidad').sincronizarLotes(pool, almacen);
        console.log(`Calidad: ${r.nuevos} lote(s) nuevo(s) y ${r.retenidos} retención(es) automática(s)\n`);
    }
    const p = await proyectar(almacen);
    console.log(`DATOS SIMULADOS · ${guardar ? 'guardados en la base de PRUEBAS' : 'en memoria (no se guardan)'}\n`);
    console.log('Archivos leídos dos veces:', cuenta);
    console.log('\nTurnos');
    for (const t of p.turnos) {
        console.log(`  ${t.id}  buenas ${String(t.buenas).padStart(5)}  rechazadas ${String(t.rechazadas).padStart(4)}  ` +
            `cuadra: ${t.cuadre === null ? 'no se puede saber' : t.cuadre ? 'sí' : 'NO'}${t.provisional ? '  · PROVISIONAL' : ''}`);
    }
    console.log('\nÓrdenes');
    for (const x of p.ordenes) {
        console.log(`  ${x.id.padEnd(17)} ${String(x.estado).padEnd(20)} buenas ${String(x.buenas).padStart(5)}  rechazadas ${String(x.rechazadas).padStart(4)}  lotes ${x.lotes.length}  ${x.final ? 'registro final' : 'solo foto de turno'}`);
    }
    console.log('\nTotales:', totales(p.turnos));
    if (pool) await pool.end();
}

main().catch((e) => { console.error('No se completó:', e.message); process.exit(1); });
