// Almacén en PostgreSQL, con la misma interfaz que el de memoria. Solo agrega: la base no deja cambiar ni borrar.
// Todo valor que viene de fuera viaja como parámetro ($1, $2…), nunca pegado al texto de la consulta.
'use strict';

const COLUMNAS = 'tipo, id::text AS id, huella, contenido AS registro, simulado, fuente';

function crearAlmacenPg(pool) {
    return {
        async revisiones(tipo, id) {
            const r = await pool.query(`SELECT ${COLUMNAS} FROM mes.mensaje_scada WHERE tipo = $1 AND id = $2 ORDER BY num`, [tipo, id]);
            return r.rows;
        },
        // Devuelve false si ese mismo contenido ya estaba (por ejemplo, llegó dos veces a la vez).
        // Cada inserción es una transacción: cuando la función termina bien, el registro ya quedó guardado.
        async guardar(m) {
            const r = await pool.query(
                `INSERT INTO mes.mensaje_scada (tipo, id, huella, contenido, simulado, fuente)
                 VALUES ($1, $2, $3, $4::jsonb, $5, $6) ON CONFLICT (tipo, id, huella) DO NOTHING`,
                [m.tipo, m.id, m.huella, JSON.stringify(m.registro), m.simulado, m.fuente]);
            return r.rowCount === 1;
        },
        async vigentes() {
            const r = await pool.query(
                `SELECT ${COLUMNAS}, numero_revisiones::int AS numero_revisiones FROM mes.mensaje_vigente
                 ORDER BY tipo COLLATE "C", id::text COLLATE "C"`);
            return r.rows;
        }
    };
}

module.exports = { crearAlmacenPg };
