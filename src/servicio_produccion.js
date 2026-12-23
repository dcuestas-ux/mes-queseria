// Lo que necesitan las pestañas «Leche y tina» y «Rastreo y despacho», y las acciones que se hacen desde ellas.
// Las reglas están en produccion.js, calidad.js y la base: aquí solo se juntan los datos.
'use strict';
const calidad = require('./calidad');
const produccion = require('./produccion');
const rastreo = require('./rastreo');
const { simularLote } = require('./simular_aguas_arriba');
const { rendimiento, consumos, suero } = require('./rendimiento');
const depositos = require('./depositos');
const correcciones = require('./correcciones');
const { Rechazo } = calidad;

const permisos = (sesion) => Object.fromEntries(Object.entries(produccion.ROLES).map(([que, roles]) => [que, sesion.roles.some((r) => roles.includes(r))]));

// lote empacado → { inicio, fin } según lo que contó el SCADA
async function empaques(pool, almacen) {
    const { p } = await calidad.leer(pool, almacen);
    return new Map(calidad.todosLosLotes(p).map((l) => [l.id, l]));
}

const filas = async (pool, sql, args) => (await pool.query(sql, args)).rows;

/* La orden de un lote de tina es la del lote que contó el SCADA al empacarlo: no se vuelve a escribir. El lote
   programado es una meta en piezas; aquí se pone al lado de las piezas que daba el queso que de verdad salió. */
function ordenesDeLotes(empacados, delScada) {
    return empacados.map((id) => delScada.get(id)).filter(Boolean)
        .map((l) => ({ lote: l.id, orden: l.orden.id, estado: l.orden.estado, programadas: l.piezas, buenas: l.buenas, rechazadas: l.rechazadas }));
}

async function panelProduccion(pool, almacen) {
    const partidas = await filas(pool, `SELECT u.id::text AS id, u.material::text AS material, m.nombre, u.cantidad::float8 AS cantidad, u.unidad_medida,
            u.cantidad::float8 - coalesce((SELECT sum(g.cantidad)::float8 FROM mes.genealogia_vigente g WHERE g.desde = u.id), 0) AS queda,
            u.vence::text AS vence, u.creada_en, u.origen::text AS origen, o.referencia, mes.impedimento(u.id) AS impedimento,
            (SELECT x.equipo::text FROM mes.ubicacion_vigente x WHERE x.unidad = u.id ORDER BY x.en DESC, x.num DESC LIMIT 1) AS silo,
            coalesce(u.vence < (now() AT TIME ZONE 'America/Bogota')::date, false) AS vencida
        FROM mes.unidad u JOIN mes.material m ON m.id = u.material LEFT JOIN mes.partida_origen o ON o.unidad = u.id
        WHERE u.tipo = 'PARTIDA' ORDER BY u.creada_en DESC, u.id DESC LIMIT 100`);
    // la versión más reciente de la receta de cada queso, con sus pasos e ingredientes
    const recetas = await filas(pool, `SELECT DISTINCT ON (r.producto) r.id::text AS id, r.version, r.producto::text AS producto, p.nombre, p.tina::text AS tina,
            r.estado, x.nombre AS aprobada_por, r.aprobada_en
        FROM mes.receta r JOIN mes.producto p ON p.id = r.producto LEFT JOIN mes.persona x ON x.id = r.aprobada_por
        WHERE r.estado <> 'retirada' ORDER BY r.producto, r.version DESC`);
    const todosPasos = await filas(pool, `SELECT receta::text AS receta, version, orden, nombre, estandar_min::float8 AS estandar_min, exige FROM mes.receta_fase ORDER BY orden`);
    const todosIng = await filas(pool, `SELECT i.receta::text AS receta, i.version, i.material::text AS material, m.nombre, m.unidad_medida AS medida,
            i.por_100_l::float8 AS por_100_l, i.momento
        FROM mes.receta_ingrediente i JOIN mes.material m ON m.id = i.material ORDER BY i.momento DESC, m.nombre`);
    const todasCond = await filas(pool, `SELECT receta::text AS receta, version, paso, codigo, nombre, tipo, minimo::float8 AS minimo, maximo::float8 AS maximo,
            medida, material::text AS material FROM mes.receta_condicion ORDER BY paso, orden`);
    const aprobadas = await filas(pool, `SELECT receta.id::text AS receta, max(version) AS version FROM mes.receta WHERE estado = 'aprobada' GROUP BY receta.id`);
    const de = (lista, r) => lista.filter((x) => x.receta === r.receta && x.version === r.version);
    for (const r of recetas) {
        r.condiciones = de(todasCond, { receta: r.id, version: r.version });
        // la versión con la que hoy se abren los lotes (puede no ser la más nueva)
        r.en_uso = (aprobadas.find((x) => x.receta === r.id) || {}).version || null;
        r.queso = produccion.QUESOS[r.producto];
        r.pasos = de(todosPasos, { receta: r.id, version: r.version });
        r.ingredientes = de(todosIng, { receta: r.id, version: r.version });
    }
    const tinas = await filas(pool, `SELECT u.id::text AS id, u.producto::text AS producto, u.origen::text AS origen, k.equipo::text AS equipo, k.receta::text AS receta, k.version, u.creada_en AS en,
            (SELECT coalesce(sum(g.cantidad), 0)::float8 FROM mes.genealogia_vigente g JOIN mes.unidad x ON x.id = g.desde WHERE g.hacia = u.id AND x.material = 'LECHE') AS litros, mes.impedimento(u.id) AS impedimento,
            (SELECT l.valor::float8 FROM mes.lectura_vigente l WHERE l.unidad = u.id AND l.variable = 'queso_obtenido' LIMIT 1) AS queso_kg,
            ARRAY(SELECT g.hacia::text FROM mes.genealogia_vigente g WHERE g.desde = u.id ORDER BY 1) AS empacados
        FROM mes.receta_control k JOIN mes.unidad u ON u.id = k.unidad ORDER BY u.creada_en DESC, u.id DESC LIMIT 30`);
    const todos = await empaques(pool, almacen);
    const ids = tinas.map((t) => t.id);
    const fases = await filas(pool, `SELECT unidad::text AS unidad, fase, inicio, fin FROM mes.fase_vigente WHERE unidad::text = ANY($1)`, [ids]);
    const muestras = await filas(pool, `SELECT DISTINCT ON (unidad, variable) unidad::text AS unidad, variable, valor::float8 AS valor, en FROM mes.lectura_vigente
        WHERE unidad::text = ANY($1) AND variable IN ('ph', 'elasticidad') ORDER BY unidad, variable, en DESC, num DESC`, [ids]);
    const gastado = await filas(pool, `SELECT g.hacia::text AS unidad, g.desde::text AS partida, m.id::text AS material, m.nombre, g.cantidad::float8 AS cantidad,
            m.unidad_medida AS medida
        FROM mes.genealogia_vigente g JOIN mes.unidad x ON x.id = g.desde JOIN mes.material m ON m.id = x.material
        WHERE x.material <> 'LECHE' AND g.hacia::text = ANY($1) ORDER BY g.num`, [ids]);
    const ordenesDe = (t, kg) => {
        const lista = ordenesDeLotes(t.empacados, todos);
        if (!lista.length) return null;
        return { lotes: lista, piezas_del_queso: kg ? Math.floor(kg * 1000 / pesos[t.producto]) : null, peso_g: pesos[t.producto] };
    };
    for (const t of tinas) {
        t.receta_pasos = de(todosPasos, t);
        const orden = new Map(t.receta_pasos.map((x) => [x.nombre, x.orden]));
        t.pasos = fases.filter((f) => f.unidad === t.id).sort((a, b) => orden.get(a.fase) - orden.get(b.fase));
        t.en_curso = (t.pasos.find((x) => !x.fin) || {}).fase || null;
        t.exige = t.en_curso ? (t.receta_pasos.find((x) => x.nombre === t.en_curso) || {}).exige || null : null;
        const hechos = new Set(t.pasos.map((x) => x.fase));
        t.siguiente = t.en_curso ? null : ((t.receta_pasos.find((x) => !hechos.has(x.nombre)) || {}).nombre || null);
        t.terminado = t.receta_pasos.every((x) => t.pasos.some((y) => y.fase === x.nombre && y.fin));
        const mias = muestras.filter((x) => x.unidad === t.id);
        t.muestra = mias.length ? { ...Object.fromEntries(mias.map((x) => [x.variable, x.valor])), en: mias[0].en } : null;
        // lo que pide el paso que está en curso, y qué ingredientes entran en él
        t.condiciones = de(todasCond, t).filter((x) => x.paso === t.en_curso);
        t.agrega = [...(t.exige === 'CREMA' ? ['CREMA'] : []), ...t.condiciones.filter((x) => x.tipo === 'INGREDIENTE').map((x) => x.material)];
    }
    const sinTina = (await filas(pool, `SELECT u.id::text AS id, u.producto::text AS producto, u.origen::text AS origen FROM mes.unidad u
        WHERE u.tipo = 'LOTE_PRODUCTO' AND u.producto IS NOT NULL
        AND NOT EXISTS (SELECT 1 FROM mes.genealogia_vigente g JOIN mes.receta_control k ON k.unidad = g.desde WHERE g.hacia = u.id) ORDER BY u.id`))
        .map((x) => ({ ...x, inicio: (todos.get(x.id) || {}).inicio || null }));
    const lim = await filas(pool, `SELECT DISTINCT ON (nombre) nombre, valor::float8 AS v FROM mes.parametro
        WHERE nombre LIKE 'leche_%' OR nombre LIKE 'pasteurizacion_%' OR nombre LIKE 'ph_%' OR nombre LIKE 'rendimiento_%' OR nombre IN ('silo_max_h', 'desviacion_dosis_pct')
        ORDER BY nombre, version DESC`);
    const limites = Object.fromEntries(lim.map((x) => [x.nombre, x.v]));
    const datos = await filas(pool, `SELECT unidad::text AS unidad, variable, valor::float8 AS valor FROM mes.lectura_vigente
        WHERE unidad::text = ANY($1) AND variable IN ('queso_obtenido', 'humedad_queso', 'grasa_tina', 'proteina_tina', 'suero_kg', 'suero_grasa',
            'suero_proteina', 'suero_destino')`, [ids]);
    const cargas = await filas(pool, 'SELECT unidad::text AS unidad, silo::text AS silo, litros::float8 AS litros, en FROM mes.carga_silo WHERE unidad::text = ANY($1) ORDER BY num', [ids]);
    const horas = await filas(pool, `SELECT unidad::text AS unidad, variable, en FROM mes.lectura_vigente
        WHERE unidad::text = ANY($1) AND variable IN ('salida_silo', 'pasteurizacion_fin')`, [ids]);
    const pesos = Object.fromEntries((await filas(pool, 'SELECT id::text AS id, peso_declarado_g::float8 AS g FROM mes.producto', [])).map((x) => [x.id, x.g]));
    for (const t of tinas) {
        const v = Object.fromEntries(datos.filter((x) => x.unidad === t.id).map((x) => [x.variable, x.valor]));
        t.sin_analisis = v.grasa_tina === undefined;
        t.cortado = t.pasos.some((x) => x.fase.startsWith('Coagular') && x.fin);
        t.silos = cargas.filter((x) => x.unidad === t.id);
        const hora = (variable) => (horas.find((x) => x.unidad === t.id && x.variable === variable) || {}).en || null;
        t.pasteurizacion = { desde: hora('salida_silo'), hasta: hora('pasteurizacion_fin') };
        const cuenta = suero({ litros: t.litros, grasa_tina: v.grasa_tina, proteina_tina: v.proteina_tina, kg: v.suero_kg, grasa: v.suero_grasa, proteina: v.suero_proteina });
        t.suero = cuenta ? { ...cuenta, destino: produccion.DESTINOS_SUERO[v.suero_destino - 1] || null, sin_analisis: v.suero_grasa === undefined } : null;
        t.ordenes = ordenesDe(t, v.queso_obtenido);
        t.consumos = consumos(gastado.filter((x) => x.unidad === t.id), de(todosIng, t), t.litros, limites.desviacion_dosis_pct);
        t.rendimiento = rendimiento({ producto: t.producto, litros: t.litros, kg: v.queso_obtenido, humedad: v.humedad_queso, grasa: v.grasa_tina, proteina: v.proteina_tina },
            { min: limites.rendimiento_banda_min_pct, max: limites.rendimiento_banda_max_pct });
    }
    // cómo está cada equipo ahora: solo las tinas impiden empezar un lote
    const limpieza = [];
    for (const equipo of produccion.EQUIPOS_CIP) {
        limpieza.push({ equipo, bloquea: produccion.TINAS.includes(equipo), ...(await produccion.estadoLimpieza(pool, equipo, new Date())) });
    }
    const silos = (await depositos.panelDepositos(pool)).silos.map((x) => ({ id: x.id, litros: x.litros, bloqueo: x.bloqueo }));
    return { partidas, recetas, tinas, sin_tina: sinTina, limites, limpieza, silos };
}

// Los rangos de los silos y las cámaras, para decirlos en la pantalla
const limitesDepositos = async (pool) => Object.fromEntries((await filas(pool, `SELECT DISTINCT ON (nombre) nombre, valor::float8 AS v FROM mes.parametro
    WHERE nombre LIKE 'silo_%' OR nombre LIKE 'camara_%' ORDER BY nombre, version DESC`, [])).map((x) => [x.nombre, x.v]));

async function panelRastreo(pool, almacen, sesion, buscado) {
    const unidades = await filas(pool, `SELECT u.id::text AS id, u.tipo, coalesce(m.nombre, p.nombre, 'Producto sin identificar') AS nombre
        FROM mes.unidad u LEFT JOIN mes.material m ON m.id = u.material LEFT JOIN mes.producto p ON p.id = u.producto
        ORDER BY CASE u.tipo WHEN 'LOTE_PRODUCTO' THEN 0 WHEN 'LOTE_MATERIAL' THEN 1 ELSE 2 END, u.id`);
    const despachables = await filas(pool, `SELECT u.id::text AS id, coalesce(p.nombre, 'Producto sin identificar') AS producto, e.estado,
            u.cantidad::float8 AS piezas, coalesce((SELECT sum(d.cantidad)::float8 FROM mes.despacho_vigente d WHERE d.unidad = u.id), 0) AS despachadas,
            (SELECT x.u || ' ' || x.porque FROM (SELECT u.id::text AS u, mes.impedimento_propio(u.id::text) AS porque
                    UNION ALL SELECT a.unidad::text, mes.impedimento(a.unidad::text) FROM mes.atras(u.id) a) x
              WHERE x.porque IS NOT NULL LIMIT 1) AS impedimento,
            coalesce(u.vence < (now() AT TIME ZONE 'America/Bogota')::date, false) AS vencido, u.vence::text AS vence, u.producto::text AS codigo,
            NOT mes.tiene_tina(u.id::text) AS falta_tina, mes.falta_prueba(u.id::text) AS falta_prueba,
            (SELECT x.equipo::text FROM mes.ubicacion_vigente x WHERE x.unidad = u.id ORDER BY x.en DESC, x.num DESC LIMIT 1) AS camara
        FROM mes.unidad u LEFT JOIN mes.producto p ON p.id = u.producto LEFT JOIN mes.estado_calidad e ON e.unidad = u.id
        WHERE u.tipo = 'LOTE_PRODUCTO' ORDER BY u.vence NULLS LAST, u.id`);
    for (const d of despachables) {
        d.quedan = d.piezas === null ? null : d.piezas - d.despachadas;
        // es lo que se muestra; quien decide de verdad es la base al guardar el despacho
        d.porque = d.impedimento ? d.impedimento
            : !['LIBERADO', 'CONCESION'].includes(d.estado) ? 'Calidad no lo ha liberado'
                : d.falta_tina ? 'no se sabe de qué tina salió' : d.falta_prueba ? d.falta_prueba
                : d.vence === null ? 'no tiene fecha de vencimiento' : d.vencido ? 'está vencido' : d.quedan === null ? 'todavía no tiene sus piezas contadas' : d.quedan <= 0 ? 'ya se despachó todo' : '';
    }
    // «sale primero lo que vence primero»: de cada queso, el primero de la lista que sí se puede despachar
    const yaMarcado = new Set();
    for (const d of despachables) {
        d.primero = !d.porque && !yaMarcado.has(d.codigo);
        if (d.primero) yaMarcado.add(d.codigo);
    }
    const panel = { unidades, despachables, resultado: null, recorrido: null, recorrido_de: null, acciones: [], visto: null, correcciones: [], corregibles: [] };
    if (!buscado) return panel;
    panel.resultado = await rastrear(pool, buscado);
    if (!panel.resultado) return panel;
    const delScada = await empaques(pool, almacen);
    const r = panel.resultado;
    for (const x of [r.unidad, ...r.atras, ...r.adelante]) {
        // en un lote empacado, la fecha de la base es la de cuando el MES lo anotó: vale la del empaque
        x.cuando = x.tipo === 'LOTE_PRODUCTO' ? (((await rastreo.empaqueDe(pool, x.id, delScada)) || {}).inicio || null) : x.creada_en;
        x.orden = (delScada.get(x.id) || { orden: {} }).orden.id || null;
    }
    // el recorrido es de un lote empacado: el buscado, o el primero que salió de lo buscado
    const empacado = [panel.resultado.unidad, ...panel.resultado.adelante].find((x) => x.tipo === 'LOTE_PRODUCTO');
    if (empacado) {
        panel.recorrido_de = empacado.id;
        panel.recorrido = await rastreo.recorrido(pool, empacado.id, delScada);
    }
    panel.correcciones = await correcciones.historial(pool, [r.unidad, ...r.atras, ...r.adelante].map((x) => x.id));
    panel.corregibles = await correcciones.corregibles(pool, sesion, buscado);
    panel.acciones = calidad.accionesPara(sesion, panel.resultado.unidad.estado);
    panel.visto = (await filas(pool, 'SELECT max(num)::int AS n FROM mes.decision_calidad WHERE unidad::text = $1', [buscado]))[0].n;
    return panel;
}
const rastrear = (pool, id) => rastreo.rastrear(pool, id);

async function simular(pool, almacen, sesion, entorno, id) {
    if (entorno !== 'pruebas') throw new Rechazo('Solo se puede simular en la base de pruebas');
    if (!permisos(sesion).producir) throw new Rechazo('Tu rol no puede anotar la producción');
    // la mozzarella no pasa por el SCADA: se inventa entera, hasta su empaque en E17
    if (id === 'Q3-NUEVO') return simularLote(pool, { producto: 'Q3' });
    const u = (await filas(pool, `SELECT origen::text AS origen, producto::text AS producto FROM mes.unidad
        WHERE id::text = $1 AND tipo = 'LOTE_PRODUCTO' AND producto IN ('Q1', 'Q2')`, [String(id)]))[0];
    if (!u) throw new Rechazo('Escoge un lote empacado de campesino o de doble crema');
    // nunca se le inventa una historia a un lote que contó la planta de verdad
    if (u.origen !== 'SIMULADO') throw new Rechazo('Ese lote no es simulado: no se le inventa una historia');
    const empaque = (await empaques(pool, almacen)).get(String(id));
    if (!empaque || !empaque.inicio) throw new Rechazo('De ese lote no se sabe cuándo empezó a empacarse');
    return simularLote(pool, { id: String(id), producto: u.producto, inicio: empaque.inicio });
}

const HECHO = {
    recibir: async (pool, sesion, d) => {
        const r = await produccion.recibirLeche(pool, sesion, d);
        if (!r.aceptada) {
            const silo = d.silo ? `. No se anotó en ${d.silo}: no la mandes; si de verdad ya entró, anótalo en «Silos y cámaras»` : '';
            return { texto: `${r.id} quedó RETENIDA: ${r.fallas.join('; ')}${silo}`, bien: false };
        }
        const texto = `Leche recibida: ${r.id}${r.silo ? ', en ' + r.silo : ''}`;
        return r.avisos.length ? { texto: `${texto}. Ojo: ${r.avisos.join('; ')}`, bien: false } : { texto, bien: true };
    },
    a_silo: async (pool, sesion, d) => {
        const r = await depositos.pasarASilo(pool, sesion, d);
        return r.avisos.length ? { texto: `Leche anotada en el silo. Ojo: ${r.avisos.join('; ')}`, bien: false } : { texto: 'Leche anotada en el silo', bien: true };
    },
    a_camara: async (pool, sesion, d) => {
        const r = await depositos.guardarEnCamara(pool, sesion, d);
        return r.retenido.length ? { texto: `Lote guardado. Quedó RETENIDO: ${r.retenido.join('; ')}`, bien: false } : { texto: 'Lote guardado en la cámara', bien: true };
    },
    temperatura: async (pool, sesion, d) => {
        const r = await depositos.anotarTemperatura(pool, sesion, d);
        if (!r.fuera) return { texto: 'Temperatura anotada', bien: true };
        const silo = depositos.SILOS.includes(d.equipo) ? '. Los lotes que se saquen con esa leche también quedarán retenidos' : '';
        return { texto: `Temperatura anotada, FUERA de rango. ${r.retenidos.length ? 'Quedaron RETENIDOS: ' + r.retenidos.join(', ') : 'No hubo lotes nuevos para retener'}${silo}`, bien: false };
    },
    suero: async (pool, sesion, d) => { await produccion.anotarSuero(pool, sesion, d); return { texto: 'Suero anotado', bien: true }; },
    insumo: async (pool, sesion, d) => ({ texto: `Insumo recibido: ${(await produccion.registrarInsumo(pool, sesion, d)).id}`, bien: true }),
    aprobar_receta: async (pool, sesion, d) => { await produccion.aprobarReceta(pool, sesion, d); return { texto: 'Receta aprobada', bien: true }; },
    tina: async (pool, sesion, d) => {
        const r = await produccion.abrirLoteTina(pool, sesion, d);
        // se avisa desde ya, aunque lo que detiene es terminar «Verificar la tina»
        const ocupada = r.ocupada_por ? `. Ojo: ${r.equipo} todavía tiene el lote ${r.ocupada_por}; este no podrá terminar «Verificar la tina» hasta que se anote el corte de ese` : '';
        return r.retenido ? { texto: `${r.id} se abrió y quedó RETENIDO: mira su historia en «Rastreo y despacho»${ocupada}`, bien: false } : { texto: `Lote de tina abierto: ${r.id}${ocupada}`, bien: !ocupada };
    },
    paso: async (pool, sesion, d) => {
        const r = await produccion.anotarPaso(pool, sesion, d);
        return r.retenido.length ? { texto: `Paso anotado. El lote quedó RETENIDO: ${r.retenido.join('; ')}`, bien: false } : { texto: 'Paso anotado', bien: true };
    },
    muestra: async (pool, sesion, d) => { await produccion.anotarMuestra(pool, sesion, d); return { texto: 'Muestra anotada', bien: true }; },
    limpieza: async (pool, sesion, d) => {
        const r = await produccion.anotarLimpieza(pool, sesion, d);
        const sobra = r.sobraba > 0.5 ? `. Según lo anotado quedaban ${Math.round(r.sobraba)} L en ${r.equipo}: ya no cuentan. Revisa qué pasó con esa leche` : '';
        if (d.resultado !== 'CONFORME') {
            const tina = produccion.TINAS.includes(r.equipo) ? ': esa tina no se puede usar' : '';
            return { texto: `Limpieza anotada como NO conforme${tina}${sobra}`, bien: false };
        }
        return { texto: 'Limpieza anotada' + sobra, bien: !sobra };
    },
    ingrediente: async (pool, sesion, d) => ({ texto: `${(await produccion.agregarIngrediente(pool, sesion, d)).material === 'SAL' ? 'Sal' : 'Crema'} anotada`, bien: true }),
    empacar: async (pool, sesion, d) => ({ texto: `Empaque anotado: lote ${(await produccion.empacarE17(pool, sesion, d)).id}, pendiente de Calidad`, bien: true }),
    queso: async (pool, sesion, d) => { await produccion.anotarQueso(pool, sesion, d); return { texto: 'Queso de la tina anotado', bien: true }; },
    enlazar: async (pool, sesion, d) => { await produccion.enlazarEmpaque(pool, sesion, d); return { texto: 'Lote de tina unido al lote empacado', bien: true }; },
    despachar: async (pool, sesion, d) => { await produccion.despachar(pool, sesion, d); return { texto: 'Despacho anotado', bien: true }; },
    devolver: async (pool, sesion, d) => {
        const r = await produccion.devolver(pool, sesion, d);
        return { texto: `Devolución anotada: ${r.piezas} piezas de ${r.lote}. Lo devuelto no vuelve a la venta y lo que queda en la planta está retenido hasta que Calidad lo revise`, bien: true };
    },
    corregir: async (pool, sesion, d) => {
        const r = await correcciones.corregir(pool, sesion, d);
        if (r.retenidas.length) return { texto: `Corregido. Quedó RETENIDO: ${r.retenidas.join(', ')}. Calidad debe revisarlo`, bien: false };
        return { texto: r.sigue_retenida ? 'Corregido. La retención sigue: solo Calidad puede levantarla' : 'Corregido', bien: true };
    }
};

module.exports = { panelProduccion, panelRastreo, limitesDepositos, simular, permisos, HECHO };
