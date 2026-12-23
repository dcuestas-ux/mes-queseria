// Para las pruebas que liberan o despachan lotes inventados: desde la versión 21 de la base, un lote empacado necesita
// saber de qué tina salió. Esto le pone una tina mínima, sin historia, usando el administrador de la base TEMPORAL.
// La tina va en un equipo que no es una tina de verdad, para no contar en la limpieza ni en la tina ocupada.
'use strict';

const solo = (x) => {
    if (!/^[A-Za-z0-9._-]+$/.test(x)) throw new Error('identificador de prueba no válido: ' + x);
    return x;
};

// marca como lote de tina una unidad que ya existe (se salta la comprobación de receta aprobada)
const sqlComoTina = (tina) => `
    ALTER TABLE mes.receta_control DISABLE TRIGGER regla;
    INSERT INTO mes.receta_control (unidad, receta, version, equipo, litros, persona, en)
        VALUES ('${solo(tina)}', 'RM-Q1', 3, 'CF-314', 100, (SELECT id FROM mes.persona WHERE usuario = 'op.prueba'), '2020-01-01');
    ALTER TABLE mes.receta_control ENABLE TRIGGER regla;`;

// crea una tina y la une al lote empacado
const sqlTinaPara = (lote) => `
    INSERT INTO mes.unidad (id, tipo, producto, origen, creada_en)
        SELECT 'TP-${solo(lote)}', 'LOTE_MATERIAL', producto, 'SIMULADO', '2020-01-01' FROM mes.unidad WHERE id = '${lote}';
    ${sqlComoTina('TP-' + lote)}
    INSERT INTO mes.genealogia (desde, hacia, origen, en) VALUES ('TP-${lote}', '${lote}', 'SIMULADO', '2020-01-01');`;

async function conTina(servidor, ...lotes) {
    const admin = new (require('pg').Client)({ host: '127.0.0.1', port: servidor.puerto, user: 'postgres', password: servidor.claveAdmin, database: 'mes_pruebas' });
    await admin.connect();
    try {
        for (const lote of lotes) {
            if (!(await admin.query('SELECT mes.tiene_tina($1) AS ya', [solo(lote)])).rows[0].ya) await admin.query(sqlTinaPara(lote));
        }
    } finally { await admin.end(); }
}

// Las pruebas de OTRAS reglas liberan lotes sin haber probado el detector. No se les anotan pruebas inventadas porque
// una prueba anotada también cuenta para retener y cambiaría lo que miden: en su base TEMPORAL se apaga la regla que
// exige las pruebas. Esa regla se comprueba entera en pruebas_del_detector.test.js.
const sqlSinReglaDelDetector = `CREATE OR REPLACE FUNCTION mes.falta_prueba(u text) RETURNS text LANGUAGE sql STABLE SET search_path = pg_catalog AS 'SELECT NULL::text';`;

async function sinReglaDelDetector(servidor) {
    const admin = new (require('pg').Client)({ host: '127.0.0.1', port: servidor.puerto, user: 'postgres', password: servidor.claveAdmin, database: 'mes_pruebas' });
    await admin.connect();
    try { await admin.query(sqlSinReglaDelDetector); } finally { await admin.end(); }
}

// La historia simulada empieza el 23-nov-2026 y el campesino vence a los 15 días: semanas después, sus lotes ya no se
// podrían despachar. En la base TEMPORAL se les corre el vencimiento lo que ha pasado desde entonces (conservan el orden
// y la distancia entre ellos). Se llama UNA vez, después de ponerse al día con los lotes del SCADA. La regla de vencido
// se comprueba en vencimiento.test.js.
async function sinVencer(servidor) {
    const admin = new (require('pg').Client)({ host: '127.0.0.1', port: servidor.puerto, user: 'postgres', password: servidor.claveAdmin, database: 'mes_pruebas' });
    await admin.connect();
    try {
        await admin.query(`UPDATE mes.unidad SET vence = vence + greatest(0, (now() AT TIME ZONE 'America/Bogota')::date - DATE '2026-11-23')
            WHERE tipo = 'LOTE_PRODUCTO' AND vence IS NOT NULL`);
    } finally { await admin.end(); }
}

module.exports = { conTina, sqlTinaPara, sqlComoTina, sinReglaDelDetector, sqlSinReglaDelDetector, sinVencer };
