// Reglas de retención automática (sección 4.2 del diseño). Funciones puras: de los registros del SCADA salen
// «motivos»: qué lote, por qué regla, en qué turno y con qué evidencia. El MES solo RETIENE; liberar es de Calidad.
//
// El SCADA no dice a qué hora ni de qué lote fue cada problema (S1, S2). Se retiene lo que COINCIDE EN EL TIEMPO
// con el problema: es prudente, y puede retener de más. Retener es reversible; despachar no.
'use strict';
const { analizarTurno } = require('./peso');

const ms = (t) => (t ? Date.parse(t) : null);
const g = (x) => String(Math.round(x * 10) / 10).replace('.', ',');

// Hasta cuándo se sabe que se estuvo produciendo un lote: su fin; si su orden se cerró, el cierre; si no, el final del
// último turno en que corrió su orden. (Si no se sabe nada, sigue en curso.)
function finDe(lote, orden, proyeccion) {
    if (lote.fin) return ms(lote.fin);
    if (orden.final && orden.cierre) return ms(orden.cierre);
    const turnos = proyeccion.turnos.filter((t) => t.participacion.some((p) => p.orden === orden.id));
    return turnos.length ? Math.max(...turnos.map((t) => ms(t.fin))) : Infinity;
}

const conQueso = (proyeccion) => proyeccion.ordenes.flatMap((o) => o.lotes
    .filter((l) => l.buenas + l.rechazadas > 0 && l.inicio).map((l) => ({ lote: l, orden: o })));

// Lotes de las órdenes que corrieron en el turno y que coinciden con el intervalo [desde, hasta]
function lotesEn(turno, proyeccion, desde, hasta) {
    const ordenes = new Set(turno.participacion.map((p) => p.orden));
    return conQueso(proyeccion).filter(({ lote, orden }) => {
        if (!ordenes.has(orden.id)) return false;
        const fin = lote.fin ? ms(lote.fin) : (orden.final ? ms(orden.cierre) : null) || Infinity;
        return ms(lote.inicio) < hasta && fin > desde;
    });
}

// C-01 · una prueba del detector o del expulsor que NO pasó retiene lo producido desde la última prueba buena (si no
// hay ninguna, todo lo anterior) y hasta la siguiente prueba buena (si no la hay, también lo que se siga produciendo).
function porVerificaciones(verificaciones, proyeccion) {
    const motivos = [];
    const dia = (t) => new Date(t).toLocaleString('es-CO', { timeZone: 'America/Bogota', day: 'numeric', month: 'short', hour: '2-digit', minute: '2-digit', hourCycle: 'h23' });
    const lotes = conQueso(proyeccion);
    for (const falla of verificaciones.filter((v) => v.resultado === 'NO_CONFORME')) {
        const buenas = verificaciones.filter((v) => v.equipo === falla.equipo && v.resultado === 'CONFORME').map((v) => ms(v.hecha_en));
        const t = ms(falla.hecha_en);
        const desde = Math.max(-Infinity, ...buenas.filter((x) => x < t));
        const hasta = Math.min(Infinity, ...buenas.filter((x) => x > t));
        const que = falla.equipo === 'DETECTOR' ? 'del detector de metales' : 'del expulsor';
        const texto = `No pasó la prueba ${que} del ${dia(t)}. Se retiene lo producido ` +
            (desde === -Infinity ? 'antes de ella (no hay ninguna prueba buena anterior)' : `desde la última prueba buena (${dia(desde)})`) +
            (hasta === Infinity ? ' y todo lo que siga hasta que pase una prueba.' : ` hasta la siguiente que pasó (${dia(hasta)}).`);
        for (const { lote, orden } of lotes) {
            if (ms(lote.inicio) < hasta && finDe(lote, orden, proyeccion) > desde) {
                // la evidencia es la falla: si luego se anota una prueba buena, este motivo no cambia ni se repite
                motivos.push({ unidad: lote.id, regla: 'C-01-PRUEBA', turno: `VERIFICACION-${falla.num}`, evidencia: String(falla.num), texto });
            }
        }
    }
    return motivos;
}

// cómo se llama cada regla en los informes. Una regla nueva necesita aquí su nombre (hay una prueba que lo exige)
const NOMBRE_REGLA = {
    'C-01-PRUEBA': 'Falló una prueba del detector o del expulsor',
    'C-01-CONTEO': 'Los rechazos del controlador no cuadran con los de la inspección',
    'C-02': 'La orden pedía un peso mínimo mayor que el que aplicó la línea',
    'C-04-LINEA': 'La línea rechazaba por debajo de un peso menor que el de la regla',
    'C-04-PROMEDIO': 'El promedio de peso del turno quedó bajo el mínimo',
    'C-04-LEGAL': 'El turno no cumple la regla legal de peso'
};

// Lo que el MES retiene por su cuenta al producir, almacenar o corregir no tiene código de regla: se agrupa por cómo
// empieza el motivo que se guardó. También sirve para lo anotado antes de este cambio.
const CAUSAS_AL_PRODUCIR = [
    [/^Devolución de un cliente:/, 'Devolución de un cliente'],
    [/^Recepción:/, 'Controles de la leche al recibirla'],
    [/^Pasteurización:/, 'Pasteurización bajo el límite'],
    [/^Leche con más de /, 'Leche demasiado tiempo en silo'],
    [/^Leche de SILO-[0-9]+ a /, 'Silo caliente mientras guardaba la leche'],
    [/^CAMARA-[0-9]+ a /, 'Cámara fuera de temperatura'],
    [/^(Al corregir un dato|Corrección):/, 'Al corregir un dato']
];
function causaAlProducir(motivo) {
    const x = CAUSAS_AL_PRODUCIR.find(([patron]) => patron.test(String(motivo || '')));
    if (x) return x[1];
    return /^[^:]{3,60}: /.test(String(motivo || '')) ? 'Un paso de la receta fuera de sus condiciones' : 'Otro motivo (está en la ficha)';
}

const productoDe = (orden) => (/^RM-(Q\d)\b/.exec(orden.receta || '') || [])[1] || null;

// registros: Map id de turno → registro del SCADA · especificaciones: { Q1: {...} } · parametros: { nombre: valor }
// verificaciones: filas de mes.verificacion
function evaluar(proyeccion, registros, especificaciones, parametros, verificaciones = []) {
    const tolerado = parametros.descuadre_rechazos_tolerado;
    if (!(tolerado >= 0)) throw new Error('falta el parámetro descuadre_rechazos_tolerado');
    const motivos = porVerificaciones(verificaciones, proyeccion);

    for (const t of proyeccion.turnos) {
        if (t.ensayo) continue;                                       // C-13: los ensayos no retienen ni cuentan
        const r = registros.get(t.id);
        if (!r) continue;
        const todo = lotesEn(t, proyeccion, ms(t.inicio), ms(t.fin));
        const anotar = (lotes, regla, evidencia, texto) => {
            for (const { lote } of lotes) motivos.push({ unidad: lote.id, regla, turno: t.id, evidencia: String(evidencia), texto });
        };
        const causas = (r.produccion && r.produccion.rechazos_por_causa) || {};
        const peso = r.peso_inspeccion || {};

        // C-01 · una detección que se expulsa NO retiene sola (el lote queda pendiente, con alerta). Lo que sí retiene:
        // que no cuadren lo que contó el controlador y lo que informó la inspección, porque alguna rechazada pudo seguir.
        // Son dos fuentes distintas en el SCADA: el contador del PLC y los mensajes de la inspección.
        if (r.produccion && r.produccion.calidad_origen === 'inspeccion_E18' && r.produccion.rechazos_por_causa) {
            const informadas = Object.values(causas).reduce((a, b) => a + b, 0);
            const contadas = r.produccion.fallidas;
            if (Math.abs(contadas - informadas) > tolerado) {
                anotar(todo, 'C-01-CONTEO', `${contadas}/${informadas}`,
                    `El controlador contó ${contadas} rechazos y la inspección informó ${informadas}: no se sabe si alguna pieza ` +
                    'rechazada siguió en la línea. Revisar el expulsor.');
            }
        }

        // C-02 · la orden pedía más que lo que aplicó la línea
        const aceptadasBajo = peso.aceptadas_bajo_limite_orden || 0;
        if (aceptadasBajo > 0 || peso.especificaciones_sincronizadas === false) {
            // desde que entró un límite distinto del aplicado; si no viene la historia de límites, todo el turno
            const cambios = (peso.limites_g || []).filter((x) => x.minimo_g !== peso.limite_aplicado_g);
            const desde = cambios.length ? ms(cambios[0].desde) : ms(t.inicio);
            anotar(lotesEn(t, proyeccion, desde, ms(t.fin)), 'C-02', `${aceptadasBajo}/${peso.minimo_g}/${peso.limite_aplicado_g}`,
                `La orden pedía mínimo ${g(peso.minimo_g)} g y la línea rechazaba bajo ${g(peso.limite_aplicado_g)} g: ` +
                `pasaron ${aceptadasBajo} piezas que no cumplen la orden.`);
        }

        // C-04 · la regla de peso, por producto
        for (const { lote, orden } of todo) {
            const e = especificaciones[productoDe(orden)];
            if (!e) continue;
            const uno = [{ lote, orden }];
            if (typeof peso.limite_aplicado_g === 'number' && peso.limite_aplicado_g < e.rechazo_linea_g) {
                anotar(uno, 'C-04-LINEA', peso.limite_aplicado_g,
                    `La línea rechazaba bajo ${g(peso.limite_aplicado_g)} g y la regla pide rechazar bajo ${g(e.rechazo_linea_g)} g.`);
            }
            const a = analizarTurno(peso, e);
            if (!a) continue;
            if (a.cumple_promedio === 'no') {
                anotar(uno, 'C-04-PROMEDIO', g(a.aceptadas.media_max),
                    `El promedio de las piezas aceptadas del turno quedó bajo ${g(e.promedio_lote_min_g)} g (como mucho ${g(a.aceptadas.media_max)} g).`);
            } else if (a.cumple_legal === 'no') {
                anotar(uno, 'C-04-LEGAL', `${a.bajo_t1.seguras}/${a.bajo_t2.seguras}`,
                    `El turno no cumple la regla legal de peso: al menos ${a.bajo_t1.seguras} aceptadas bajo ${g(e.legal_t1_g)} g ` +
                    `y ${a.bajo_t2.seguras} bajo ${g(e.legal_t2_g)} g.`);
            }
        }
    }
    return motivos;
}

module.exports = { evaluar, lotesEn, finDe, productoDe, NOMBRE_REGLA, causaAlProducir };
