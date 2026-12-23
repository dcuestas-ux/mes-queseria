// Aprobar el turno (F-19). El jefe de quesería revisa lo que llegó y lo firma. Se aprueba UNA versión del informe: si
// después llega otra, hay que revisarla y aprobarla aparte. La base repite las reglas duras (quién, provisional, ensayo
// y versión vigente), por si el programa fallara.
'use strict';
const { limpio } = require('./calidad');
const { causasAnotadas } = require('./informes');
const { parametros, enTransaccion, Rechazo } = require('./comun');

const OBSERVACION_MINIMA = 10;
const lista = (x) => (Array.isArray(x) ? x : []);

// Paros del informe que pasan del mínimo y a los que nadie les anotó causa en el MES
function parosSinCausa(registro, causas, minimoMin) {
    if (minimoMin === undefined || minimoMin === null) return [];
    const hay = new Set(causas.map((c) => c.equipo + '|' + new Date(c.desde).getTime()));
    return lista(registro.paros).filter((p) => p && typeof p === 'object' && p.duracion_s > minimoMin * 60
        && !hay.has(p.equipo + '|' + Date.parse(p.desde)));
}

/* Qué hay que mirar antes de aprobar. db: el pool o una conexión en transacción.
   lotes: los del turno con su estado de calidad (de detalleInforme), solo para informar. Devuelve null si no existe */
async function revisionTurno(db, id, lotes = null) {
    const v = (await db.query(`SELECT huella, contenido, numero_revisiones::int AS version FROM mes.mensaje_vigente
        WHERE tipo = 'registro_turno' AND id::text = $1`, [id])).rows[0];
    if (!v) return null;
    const aprobaciones = (await db.query(`SELECT a.en, a.observacion, x.nombre AS persona, a.huella = $2 AS vigente,
            (SELECT count(*)::int FROM mes.mensaje_scada y WHERE y.tipo = 'registro_turno' AND y.id = a.turno
                AND y.num <= (SELECT z.num FROM mes.mensaje_scada z WHERE z.tipo = 'registro_turno' AND z.id = a.turno AND z.huella = a.huella)) AS version
        FROM mes.aprobacion_turno a JOIN mes.persona x ON x.id = a.persona WHERE a.turno::text = $1 ORDER BY a.num DESC`, [id, v.huella])).rows;
    const r = v.contenido;
    const minimo = (await parametros(db)).paro_exige_causa_min;
    const sinCausa = parosSinCausa(r, await causasAnotadas(db, [id]), minimo).length;
    const aprobada = aprobaciones.some((a) => a.vigente);

    // puntos de la revisión: bien, ojo (se puede aprobar) o no (no se puede)
    const puntos = [];
    if (r.datos_de_ensayo === true) puntos.push({ como: 'no', texto: 'Es un turno de ensayo: no se aprueba ni entra en los indicadores.' });
    if (r.datos_turno_completos === false) {
        puntos.push({ como: 'no', texto: 'Cierre provisional: faltan el responsable o los trabajadores. Se completa en el SCADA y llega una versión nueva.' });
    } else if (r.datos_turno_completos === true) puntos.push({ como: 'bien', texto: 'El cierre está completo: tiene responsable y trabajadores.' });
    else puntos.push({ como: 'ojo', texto: 'El informe no dice si el cierre está completo (es de una versión anterior del SCADA).' });
    if (sinCausa) puntos.push({ como: 'ojo', texto: `${sinCausa === 1 ? 'Hay 1 paro' : `Hay ${sinCausa} paros`} de más de ${String(minimo).replace('.', ',')} min sin causa. ${sinCausa === 1 ? 'Anótala' : 'Anota las causas'} en «Tiempos»${puntos.some((p) => p.como === 'no') ? '' : ' o explica en la observación por qué se aprueba así'}.` });
    else if (minimo !== undefined) puntos.push({ como: 'bien', texto: 'Los paros largos tienen causa anotada.' });
    if (lotes) {
        const esperan = lotes.filter((l) => !l.en_calidad || l.estado === 'PENDIENTE' || l.estado === 'RETENIDO').map((l) => l.id);
        if (esperan.length) puntos.push({ como: 'ojo', texto: `Lotes de este turno que Calidad no ha liberado: ${esperan.join(', ')}. Aprobar el turno no los libera.` });
    }
    if (!aprobada && aprobaciones.length) puntos.push({ como: 'ojo', texto: 'Se aprobó una versión anterior. Después llegó otra: revísala.' });

    return {
        huella: v.huella, version: v.version, aprobada, paros_sin_causa: sinCausa, observacion_minima: sinCausa ? OBSERVACION_MINIMA : 0,
        puntos, se_puede: !aprobada && !puntos.some((p) => p.como === 'no'),
        aprobaciones: aprobaciones.map(({ en, observacion, persona, vigente, version }) => ({ en, observacion, persona, vigente, version }))
    };
}

// d: { turno, huella (la que la persona estaba mirando), observacion }
async function aprobarTurno(pool, sesion, d) {
    if (!sesion.roles.includes('JQ')) throw new Rechazo('El turno lo aprueba el jefe de quesería');
    const turno = String(d.turno || '').slice(0, 60);
    const observacion = limpio(d.observacion, 500);
    await enTransaccion(pool, async (c) => {
        const r = await revisionTurno(c, turno);
        if (!r) throw new Rechazo('El MES no tiene informe de ese turno');
        if (r.huella !== d.huella) throw new Rechazo('Llegó una versión nueva del informe: revísala antes de aprobar');
        if (r.aprobada) throw new Rechazo('Ese informe ya está aprobado');
        const impide = r.puntos.find((p) => p.como === 'no');
        if (impide) throw new Rechazo(impide.texto);
        if (r.observacion_minima && observacion.length < r.observacion_minima) {
            throw new Rechazo(`Hay paros sin causa: escribe en la observación por qué se aprueba así (al menos ${r.observacion_minima} letras)`);
        }
        await c.query('INSERT INTO mes.aprobacion_turno (turno, huella, persona, observacion) VALUES ($1, $2, $3, $4)',
            [turno, r.huella, sesion.persona, observacion || null]);
    });
}

module.exports = { revisionTurno, aprobarTurno, parosSinCausa };
