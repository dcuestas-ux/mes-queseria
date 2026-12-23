// La ficha de cada indicador (F-28): qué es, para qué sirve, cómo se calcula, quién responde, de dónde sale el dato,
// cada cuánto se mira, contra qué se compara y cómo se muestra. Salen en el MES («Informes → Indicadores») y en los
// tableros. Reglas: una referencia solo se escribe si sale de un documento o de un parámetro del MES; si no hay una
// acordada, se dice. Los responsables siguen la tabla de decisiones del diseño y FALTA que cada área los confirme.
'use strict';

const SIN_REFERENCIA = 'Todavía no hay una meta acordada';
const coma = (x) => String(x).replace('.', ',');

// parametros: los vigentes del MES (para las referencias que salen de ellos)
function fichas(parametros = {}) {
    const p = (nombre, texto) => (parametros[nombre] === undefined ? SIN_REFERENCIA : texto(coma(parametros[nombre])));
    const f = (id, grupo, nombre, objetivo, definicion, responsable, recurso, frecuencia, referencia, forma) =>
        ({ id, grupo, nombre, objetivo, definicion, responsable, recurso, frecuencia, referencia, forma });
    const TURNOS = 'Informes de turno del SCADA';
    return [
        f('oee', 'Operación', 'OEE', 'Saber cuánto del tiempo programado de la termoformadora terminó en piezas buenas',
            'Disponibilidad × rendimiento × calidad, cada uno de las sumas de los turnos (no se promedian porcentajes)', 'Jefe de quesería', TURNOS,
            'Cada turno; reunión diaria y mes', 'Modelo financiero de la quesería: 62 % hoy y 68 % con el MES y mantenimiento preventivo (termoformadora)', 'Tabla del mes y barras por día'),
        f('disponibilidad', 'Operación', 'Disponibilidad', 'Ver cuánto tiempo programado se perdió en paros', 'Tiempo en marcha ÷ tiempo programado',
            'Jefe de quesería y Mantenimiento', TURNOS, 'Cada turno y mes', SIN_REFERENCIA, 'Tabla del mes'),
        f('rendimiento', 'Operación', 'Rendimiento de la línea', 'Ver si la línea va a su ritmo mientras está en marcha',
            'Piezas procesadas × ciclo ideal ÷ tiempo en marcha (no pasa de 100 %, como en el SCADA)', 'Jefe de quesería y Mantenimiento', TURNOS, 'Cada turno y mes', SIN_REFERENCIA, 'Tabla del mes'),
        f('calidad', 'Operación', 'Calidad (del OEE)', 'Ver qué parte de lo procesado salió buena', 'Piezas buenas ÷ piezas procesadas (inspección E18)', 'Calidad', TURNOS,
            'Cada turno y mes', SIN_REFERENCIA, 'Tabla del mes'),
        f('buenas', 'Operación', 'Piezas buenas', 'Saber cuánto producto salió bien', 'Suma de las piezas buenas de los turnos; los turnos de ensayo no cuentan', 'Jefe de quesería', TURNOS,
            'Cada turno y mes', 'El plan de la orden, cuando todos los turnos lo traen', 'Barras por día'),
        f('rechazo', 'Operación', 'Rechazo', 'Encontrar la causa que más piezas quita', 'Piezas rechazadas ÷ (buenas + rechazadas); por causa según el informe del turno', 'Calidad', TURNOS,
            'Cada turno y mes', SIN_REFERENCIA, 'Barras por causa, de mayor a menor'),
        f('paro', 'Operación', 'Tiempo en paro', 'Saber qué detiene la línea', 'Tiempo cubierto por los paros del día: uno de la banda y otro del robot a la misma hora se cuentan una vez. El registro trae como máximo los 20 más largos de cada turno',
            'Jefe de quesería y Mantenimiento', TURNOS, 'Cada día y mes', SIN_REFERENCIA, 'Barras por causa, de mayor a menor'),
        f('paro_sin_causa', 'Operación', 'Paros largos con causa anotada', 'Que ningún paro largo quede sin explicación', 'Paros de más del mínimo que tienen una causa anotada en el MES ÷ paros de más del mínimo',
            'Jefe de quesería y Mantenimiento', 'Informes de turno y la página «Tiempos»', 'Cada día', p('paro_exige_causa_min', (v) => `Todos los paros de más de ${v} min con causa`), 'Cuenta en el mes'),
        f('ordenes_completas', 'Negocio', 'Órdenes completas', 'Saber si se entrega lo pedido', 'Órdenes cerradas que llegaron a su meta en piezas BUENAS ÷ órdenes cerradas (sin las retiradas ni reemplazadas)',
            'Jefe de quesería y Ventas y planeación', 'Órdenes de los informes del SCADA', 'Mes', SIN_REFERENCIA, 'Cuenta en el mes y lista de órdenes'),
        f('disponible', 'Negocio', 'Queso disponible para vender', 'Saber qué se puede ofrecer hoy', 'Kilos de los lotes liberados, sin impedimento y sin vencer, que no se han despachado', 'Ventas y planeación',
            'Calidad y despachos del MES', 'Cada día', SIN_REFERENCIA, 'Kilos y lotes'),
        f('bloqueado', 'Negocio', 'Queso sin visto bueno de Calidad', 'Que lo detenido se decida a tiempo', 'Kilos de los lotes retenidos o que esperan a Calidad, como están hoy', 'Calidad', 'Decisiones de Calidad en el MES',
            'Cada día', SIN_REFERENCIA, 'Kilos y lotes'),
        f('espera_calidad', 'Negocio', 'Horas hasta decidir sobre lo retenido', 'Reducir el inventario detenido', 'Mediana de las horas entre la retención y la decisión de Calidad, de lo retenido en el mes', 'Calidad',
            'Decisiones de Calidad en el MES', 'Mes', SIN_REFERENCIA, 'Horas'),
        f('perdida', 'Dinero', 'Pérdida estimada', 'Priorizar la mejora que más vale', 'Piezas rechazadas, sobrepeso regalado, lotes destruidos o desviados y leche rechazada, menos lo recuperado, con el precio que regía cuando pasó. Es una estimación de gestión, no el costo contable',
            'Costos y Jefe de quesería', 'Informes de turno, MES y precios del modelo financiero', 'Mes', SIN_REFERENCIA, 'Rango (mínimo y máximo) por concepto'),
        f('costo_kg', 'Dinero', 'Costo estimado por kilo de queso', 'Comparar cada lote de tina con su receta', '(Leche + insumos y empaque + crema) ÷ kilos de queso de la tina; sin mano de obra, energía ni sobrepeso',
            'Costos', 'Lotes de tina del MES y precios del modelo financiero', 'Cada lote', 'El costo por kilo con el queso que espera la receta', 'Tabla por lote'),
        f('rendimiento_queso', 'Materia prima', 'Kilos de queso por 100 L', 'Aprovechar mejor la leche', 'Kilos de queso ÷ litros de leche × 100, solo de las tinas que tienen los dos datos', 'Jefe de quesería y Calidad', 'Lotes de tina del MES',
            'Cada lote y mes', p('rendimiento_banda_min_pct', (v) => `Banda de prueba de ${v} a ${coma(parametros.rendimiento_banda_max_pct)} % frente a la fórmula de Van Slyke (falta que la confirme Calidad)`), 'Tabla por queso'),
        f('insumos_dias', 'Materia prima', 'Días que alcanzan los insumos', 'Reponer antes de que falten', 'Existencias usables ÷ consumo por día de producción del mes', 'Jefe de quesería', 'Partidas y consumos del MES', 'Cada semana',
            p('insumo_cobertura_min_dias', (v) => `Reponer si alcanza para menos de ${v} días (supuesto; lo define Compras)`), 'Tabla por insumo'),
        f('cobertura', 'Datos', 'Turnos con informe', 'Saber si las cifras del mes están completas', 'Turnos con informe en días hábiles ÷ turnos esperados (cada día cuenta como máximo los esperados)', 'Jefe de quesería', TURNOS,
            'Mes', p('turnos_por_dia', (v) => `${v} turnos al día de lunes a sábado: el 100 %`), 'Cuenta en el mes'),
        f('turnos_aprobados', 'Datos', 'Turnos aprobados', 'Que cada turno lo revise quien responde', 'Turnos del mes con la firma del jefe en la versión vigente ÷ turnos del mes', 'Jefe de quesería', 'Aprobaciones en el MES', 'Cada día y mes',
            'Todos los turnos aprobados', 'Cuenta en el mes')
    ];
}

module.exports = { fichas, SIN_REFERENCIA };
