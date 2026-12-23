// La página «Hoy»: el resumen de un día de la línea, que es la hoja de la reunión diaria (F-29): cómo fue el OEE, las
// tres primeras causas de paro, los lotes retenidos y fuera de banda, qué está pendiente y de quién, y las acciones.
// Regla: los indicadores de varios turnos se calculan SUMANDO piezas y tiempos; nunca se promedian porcentajes.
'use strict';
const { leer, Rechazo, limpio } = require('./calidad');
const { resumen, causasAnotadas, estadoAprobacion } = require('./informes');
const { rendimiento } = require('./rendimiento');
const { diaDePlanta, horaDePlanta, enTransaccion } = require('./comun');

const ROLES_ACCION = ['JQ', 'CA', 'MT'];
const DIAS_EN_TENDENCIA = 7;
const num = (x) => (typeof x === 'number' && Number.isFinite(x) ? x : null);
const suma = (lista, f) => lista.reduce((s, x) => s + f(x), 0);
const sumaDe = (lista) => (lista.length ? suma(lista, (x) => x) : null);

// ───────── cuentas puras ─────────
// registros: los de turno de un mismo día. OEE = disponibilidad × rendimiento × calidad, cada uno de las SUMAS.
function indicadoresDe(registros) {
    const con = (r) => r.produccion || {};
    const base = registros.map((r) => {
        const t = r.tiempos_s || {}, p = con(r);
        return { programado: num(t.programado), marcha: num(t.en_marcha), ciclo: num(r.ciclo_ideal_s), buenas: num(p.buenas), fallidas: num(p.fallidas) };
    }).filter((x) => x.programado > 0 && x.marcha !== null && x.ciclo > 0 && x.buenas !== null && x.fallidas !== null);
    const programado = suma(base, (x) => x.programado), marcha = suma(base, (x) => x.marcha);
    const procesadas = suma(base, (x) => x.buenas + x.fallidas);
    const teorico = suma(base, (x) => (x.buenas + x.fallidas) * x.ciclo);
    let oee = null, disponibilidad = null, rinde = null, calidad = null;
    if (base.length && procesadas > 0 && marcha > 0) {
        disponibilidad = Math.min(1, marcha / programado);
        // como en el SCADA, el rendimiento no pasa de 100 %
        rinde = Math.min(1, teorico / marcha);
        calidad = suma(base, (x) => x.buenas) / procesadas;
        oee = disponibilidad * rinde * calidad;
    }
    const buenas = sumaDe(registros.map((r) => num(con(r).buenas)).filter((x) => x !== null));
    const rechazadas = sumaDe(registros.map((r) => num(con(r).fallidas)).filter((x) => x !== null));
    const planes = registros.map((r) => num(con(r).plan));
    return {
        turnos: registros.length, oee, disponibilidad, rendimiento: rinde, calidad, turnos_sin_base: registros.length - base.length,
        buenas, rechazadas, rechazo_pct: buenas !== null && rechazadas !== null && buenas + rechazadas > 0 ? 100 * rechazadas / (buenas + rechazadas) : null,
        // las sumas de las que salen los porcentajes: con ellas se puede juntar varios días sin promediar
        sumas: base.length ? { programado, marcha, teorico, buenas: suma(base, (x) => x.buenas), procesadas } : null,
        // el plan solo se compara si todos los turnos lo traen: si no, quedaría corto sin avisar
        plan: planes.length && planes.every((x) => x !== null) ? sumaDe(planes) : null
    };
}

// Cuánto tiempo cubren varios tramos [desde, hasta] sin contar dos veces lo que se cruza
function union(tramos) {
    let total = 0, fin = -Infinity;
    for (const [a, b] of [...tramos].sort((x, y) => x[0] - y[0])) {
        if (b > fin) { total += b - Math.max(a, fin); fin = b; }
    }
    return total / 1000;
}

/* Paros agrupados por la causa anotada en el MES. Un paro de la línea llega como uno de la banda y otro del robot a la
   misma hora: por eso se mide el tiempo cubierto y no la suma. paros: [{ desde, duracion_s, causa }] (causa o null) */
function causasDe(paros) {
    const por = new Map();
    for (const p of paros) {
        const a = Date.parse(p.desde);
        if (!Number.isFinite(a) || !(p.duracion_s > 0)) continue;
        const k = p.causa || '';
        if (!por.has(k)) por.set(k, []);
        por.get(k).push([a, a + p.duracion_s * 1000]);
    }
    const lista = [...por].map(([causa, tramos]) => ({ causa: causa || null, segundos: union(tramos) }));
    const conCausa = lista.filter((x) => x.causa).sort((a, b) => b.segundos - a.segundos || a.causa.localeCompare(b.causa));
    return {
        primeras: conCausa.slice(0, 3),
        todas: lista,                                          // también lo que no tiene causa (causa: null)
        sin_anotar_s: (lista.find((x) => !x.causa) || { segundos: 0 }).segundos
    };
}

// ───────── pendientes que no se vuelven una pared de texto ─────────
// «Hoy» se lee en una reunión: con muchos lotes o turnos se dice cuántos son y unos ejemplos; la lista entera está en
// la página a la que lleva el pendiente
const LOTES_NOMBRADOS = 5, TURNOS_SUELTOS = 3, EJEMPLOS = 3;
const enumerar = (x) => (x.length > 1 ? `${x.slice(0, -1).join(', ')} y ${x[x.length - 1]}` : x.join(''));

// lotes: [{ id, nombre }]. Pocos: todos sus números. Muchos: cuántos hay de cada cosa y tres ejemplos
function resumenDeLotes(lotes) {
    if (lotes.length <= LOTES_NOMBRADOS) return enumerar(lotes.map((x) => x.id));
    const por = new Map();
    for (const x of lotes) por.set(x.nombre, (por.get(x.nombre) || 0) + 1);
    const cuantos = [...por].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0], 'es')).map(([nombre, n]) => `${n} de ${nombre.charAt(0).toLowerCase()}${nombre.slice(1)}`);
    return `${enumerar(cuantos)}. Por ejemplo: ${lotes.slice(0, EJEMPLOS).map((x) => x.id).join(', ')} y ${lotes.length - EJEMPLOS} más.`;
}

/* turnos: [{ id, hora }]. Hasta tres, uno por renglón; con más, uno solo que lleva al primero.
   uno(turno) y varios(cuantos, horas escritas) arman cada renglón */
function pendientesDeTurnos(turnos, uno, varios) {
    if (turnos.length <= TURNOS_SUELTOS) return turnos.map(uno);
    const horas = `${turnos.slice(0, EJEMPLOS).map((t) => t.hora).join(', ')} y ${turnos.length - EJEMPLOS} más`;
    return [{ ...varios(turnos.length, horas), id: turnos[0].id }];
}

// ───────── la página ─────────
const filas = async (pool, sql, args = []) => (await pool.query(sql, args)).rows;

async function panelHoy(pool, almacen, sesion, { dia: pedido } = {}) {
    const hoy = diaDePlanta(new Date());
    const registros = await filas(pool, `SELECT m.contenido, m.simulado, EXISTS (SELECT 1 FROM mes.informe_pdf p WHERE p.turno = m.id) AS pdf,
            EXISTS (SELECT 1 FROM mes.aprobacion_turno a WHERE a.turno = m.id AND a.huella = m.huella) AS aprobado,
            EXISTS (SELECT 1 FROM mes.aprobacion_turno a WHERE a.turno = m.id) AS alguna
        FROM mes.mensaje_vigente m WHERE m.tipo = 'registro_turno'`);
    const turnos = registros.map((f) => ({ ...f, dia: diaDePlanta(new Date(f.contenido.inicio)), r: f.contenido }))
        .sort((a, b) => Date.parse(a.r.inicio) - Date.parse(b.r.inicio));
    // un turno con datos inventados en un ensayo no entra en ningún indicador
    const cuentan = turnos.filter((t) => t.r.datos_de_ensayo !== true);
    const dias = [...new Set(turnos.map((t) => t.dia))].sort().reverse();
    const dia = dias.includes(pedido) ? pedido : (dias[0] || null);
    const delDia = turnos.filter((t) => t.dia === dia), validos = cuentan.filter((t) => t.dia === dia);
    const conDatos = [...new Set(cuentan.map((t) => t.dia))].sort();
    const anterior = [...conDatos].reverse().find((d) => d < dia) || null;
    const de = (d) => indicadoresDe(cuentan.filter((t) => t.dia === d).map((t) => t.r));
    const tendencia = conDatos.filter((d) => d <= dia).slice(-DIAS_EN_TENDENCIA).map((d) => ({ dia: d, ...de(d) }));

    // paros del día con la causa que alguien anotó en el MES
    const { p, parametros } = await leer(pool, almacen);
    const clases = await causasAnotadas(pool, validos.map((t) => t.r.id));
    const clave = (turno, equipo, desde) => [turno, equipo, new Date(desde).getTime()].join('|');
    const causaDe = new Map(clases.map((c) => [clave(c.turno, c.equipo, c.desde), c.causa]));
    const idsDelDia = new Set(validos.map((t) => t.r.id));
    const paros = p.paros.filter((x) => idsDelDia.has(x.turno)).map((x) => ({ ...x, causa: causaDe.get(clave(x.turno, x.equipo, x.desde)) || null }));
    const minimo = parametros.paro_exige_causa_min;
    const sinCausa = paros.filter((x) => minimo !== undefined && x.duracion_s > minimo * 60 && !x.causa);

    // los turnos cerrados completos que todavía no ha aprobado el jefe (los provisionales tienen su propio pendiente)
    const turnosDelDia = delDia.map((t) => {
        const x = resumen(t.r);
        return { ...x, pdf: t.pdf, aprobado: t.aprobado, simulado: t.simulado, aprobacion: estadoAprobacion(x, t.aprobado, t.alguna) };
    });

    // lo que hoy está retenido o esperando a Calidad (es de ahora, no del día escogido)
    const calidadHoy = await filas(pool, `SELECT u.id::text AS id, u.tipo, coalesce(m.nombre, q.nombre, 'Producto sin identificar') AS nombre, e.estado, e.motivo, e.en
        FROM mes.estado_calidad e JOIN mes.unidad u ON u.id = e.unidad LEFT JOIN mes.material m ON m.id = u.material LEFT JOIN mes.producto q ON q.id = u.producto
        WHERE e.estado = 'RETENIDO' OR (e.estado = 'PENDIENTE' AND u.tipo = 'LOTE_PRODUCTO')
        ORDER BY CASE u.tipo WHEN 'LOTE_PRODUCTO' THEN 0 WHEN 'LOTE_MATERIAL' THEN 1 ELSE 2 END, e.en DESC, u.id`);
    const retenidos = calidadHoy.filter((x) => x.estado === 'RETENIDO');
    const porRevisar = calidadHoy.filter((x) => x.estado === 'PENDIENTE');

    // lotes de tina abiertos ese día cuyo rendimiento quedó fuera de la banda
    const tinas = await filas(pool, `SELECT u.id::text AS id, u.producto::text AS producto, u.creada_en,
            (SELECT coalesce(sum(g.cantidad), 0)::float8 FROM mes.genealogia_vigente g JOIN mes.unidad x ON x.id = g.desde WHERE g.hacia = u.id AND x.material = 'LECHE') AS litros,
            (SELECT jsonb_object_agg(l.variable, l.valor) FROM mes.lectura_vigente l WHERE l.unidad = u.id AND l.variable IN ('queso_obtenido', 'humedad_queso', 'grasa_tina', 'proteina_tina')) AS d
        FROM mes.receta_control k JOIN mes.unidad u ON u.id = k.unidad ORDER BY u.creada_en DESC LIMIT 200`);
    const banda = { min: parametros.rendimiento_banda_min_pct, max: parametros.rendimiento_banda_max_pct };
    const fueraDeBanda = tinas.filter((t) => diaDePlanta(t.creada_en) === dia).map((t) => {
        const d = t.d || {};
        const r = rendimiento({ producto: t.producto, litros: t.litros, kg: num(Number(d.queso_obtenido)), humedad: num(Number(d.humedad_queso)),
            grasa: num(Number(d.grasa_tina)), proteina: num(Number(d.proteina_tina)) }, banda);
        return r.alerta ? { id: t.id, alerta: r.alerta, eficiencia_pct: r.eficiencia_pct } : null;
    }).filter(Boolean);

    // pendientes, cada uno con quién responde y a dónde ir
    const pendientes = retenidos.slice(0, 8).map((x) => ({ que: `Decidir qué hacer con ${x.id}`, detalle: x.motivo, quien: 'Calidad', ir: 'rastreo', id: x.id, grave: true }));
    if (retenidos.length > 8) pendientes.push({ que: `Decidir sobre otros ${retenidos.length - 8} retenidos`, detalle: null, quien: 'Calidad', ir: 'lotes', grave: true });
    if (porRevisar.length) pendientes.push({ que: porRevisar.length === 1 ? 'Revisar 1 lote terminado' : `Revisar ${porRevisar.length} lotes terminados`, detalle: resumenDeLotes(porRevisar), quien: 'Calidad', ir: 'lotes' });
    if (sinCausa.length) pendientes.push({ que: sinCausa.length === 1 ? 'Anotar la causa de 1 paro' : `Anotar la causa de ${sinCausa.length} paros`, detalle: `de más de ${minimo} min, en los turnos de este día`, quien: 'Operador o jefe de quesería', ir: 'tiempos' });
    const incompletos = delDia.filter((x) => x.r.datos_turno_completos === false).map((t) => ({ id: t.r.id, hora: horaDePlanta(t.r.inicio).slice(6) }));
    const delJefe = { quien: 'Jefe de quesería', ir: 'informes' };
    pendientes.push(...pendientesDeTurnos(incompletos,
        (t) => ({ que: `Completar el turno de las ${t.hora}`, detalle: 'se cerró sin responsable o sin trabajadores', ...delJefe, id: t.id }),
        (n, horas) => ({ que: `Completar ${n} turnos de este día`, detalle: `se cerraron sin responsable o sin trabajadores: los de las ${horas}`, ...delJefe })));

    const porAprobar = turnosDelDia.filter((x) => x.aprobacion === 'por_aprobar' || x.aprobacion === 'cambio')
        .map((t) => ({ id: t.id, hora: horaDePlanta(t.inicio).slice(6), cambio: t.aprobacion === 'cambio' }));
    const cambiaron = porAprobar.filter((t) => t.cambio).length;
    pendientes.push(...pendientesDeTurnos(porAprobar,
        (t) => ({ que: `Aprobar el turno de las ${t.hora}`, detalle: t.cambio ? 'llegó una versión nueva después de aprobarlo' : 'revisar el informe y firmarlo', ...delJefe, id: t.id }),
        (n, horas) => ({ que: `Aprobar ${n} turnos de este día`,
            detalle: `revisar cada informe y firmarlo: los de las ${horas}` + (cambiaron ? `. En ${cambiaron} llegó una versión nueva después de aprobarlo` : ''), ...delJefe })));

    const acciones = (await filas(pool, `SELECT a.num::int AS num, a.dia::text AS dia, a.texto, a.para::text AS para, a.responsable, r.nombre AS responsable_nombre,
            c.nombre AS creada_por, z.resultado, z.nota, z.en AS cerrada_en, y.nombre AS cerrada_por
        FROM mes.accion a JOIN mes.persona r ON r.id = a.responsable JOIN mes.persona c ON c.id = a.creada_por
        LEFT JOIN mes.accion_cierre z ON z.accion = a.num LEFT JOIN mes.persona y ON y.id = z.persona
        WHERE z.accion IS NULL OR z.en > now() - interval '7 days' ORDER BY (z.accion IS NOT NULL), a.para, a.num`))
        .map(({ responsable, ...a }) => ({
            ...a, vencida: !a.resultado && a.para < hoy,
            puedo_cerrar: !a.resultado && (responsable === sesion.persona || sesion.roles.includes('JQ'))
        }));
    const puedeAnotar = sesion.roles.some((x) => ROLES_ACCION.includes(x));

    return {
        hoy, dia, dias, es_hoy: dia === hoy, simulado: delDia.some((t) => t.simulado),
        indicadores: indicadoresDe(validos.map((t) => t.r)),
        anterior: anterior ? { dia: anterior, ...de(anterior) } : null,
        tendencia,
        turnos: turnosDelDia,
        ultimo_turno: validos.length ? resumen(validos[validos.length - 1].r) : null,
        causas: { ...causasDe(paros), sin_causa: sinCausa.length, minimo_min: minimo === undefined ? null : minimo },
        retenidos: retenidos.length, por_revisar: porRevisar.length, fuera_de_banda: fueraDeBanda,
        pendientes, acciones, puede_anotar: puedeAnotar,
        personas: puedeAnotar ? await filas(pool, 'SELECT id, nombre FROM mes.persona WHERE activo ORDER BY nombre') : []
    };
}

// ───────── acciones de la reunión ─────────
const fechaValida = (x) => /^\d{4}-\d{2}-\d{2}$/.test(String(x)) && !Number.isNaN(Date.parse(x + 'T12:00:00Z'));

async function anotarAccion(pool, sesion, d) {
    if (!sesion.roles.some((x) => ROLES_ACCION.includes(x))) throw new Rechazo('Las acciones las anotan la jefatura de quesería, Calidad o Mantenimiento');
    const texto = limpio(d.texto, 300);
    if (texto.length < 5) throw new Rechazo('Escribe qué hay que hacer (al menos 5 letras)');
    const responsable = Number(d.responsable);
    if (!Number.isInteger(responsable) || responsable < 1) throw new Rechazo('Escoge quién responde');
    if (!fechaValida(d.para)) throw new Rechazo('Escoge para cuándo es');
    if (d.para < diaDePlanta(new Date())) throw new Rechazo('La fecha no puede ser anterior a hoy');
    const dia = fechaValida(d.dia) ? d.dia : diaDePlanta(new Date());
    await enTransaccion(pool, async (c) => {
        if (!(await c.query('SELECT 1 FROM mes.persona WHERE id = $1 AND activo', [responsable])).rowCount) throw new Rechazo('Escoge quién responde');
        await c.query('INSERT INTO mes.accion (dia, texto, responsable, para, creada_por) VALUES ($1, $2, $3, $4, $5)', [dia, texto, responsable, d.para, sesion.persona]);
    });
}

async function cerrarAccion(pool, sesion, d) {
    const accion = Number(d.num);
    if (!['HECHA', 'DESCARTADA'].includes(d.resultado)) throw new Rechazo('Di si se hizo o se descarta');
    const nota = limpio(d.nota, 300);
    if (d.resultado === 'DESCARTADA' && nota.length < 5) throw new Rechazo('Para descartarla escribe por qué');
    await enTransaccion(pool, async (c) => {
        const a = Number.isInteger(accion) && (await c.query(`SELECT a.responsable, z.accion AS cerrada FROM mes.accion a LEFT JOIN mes.accion_cierre z ON z.accion = a.num WHERE a.num = $1`, [accion])).rows[0];
        if (!a) throw new Rechazo('Esa acción no existe');
        if (a.cerrada) throw new Rechazo('Esa acción ya estaba cerrada');
        if (a.responsable !== sesion.persona && !sesion.roles.includes('JQ')) throw new Rechazo('La cierra quien responde por ella o la jefatura de quesería');
        await c.query('INSERT INTO mes.accion_cierre (accion, resultado, nota, persona) VALUES ($1, $2, $3, $4)', [accion, d.resultado, nota || null, sesion.persona]);
    });
}

module.exports = { panelHoy, anotarAccion, cerrarAccion, indicadoresDe, causasDe, union, resumenDeLotes, pendientesDeTurnos, ROLES_ACCION };
