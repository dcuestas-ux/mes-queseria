// Inventa lo que pasó ANTES del empaque de un lote que el SCADA ya contó (campesino y doble crema), o la historia
// completa de una mozzarella, que no pasa por el SCADA. Todo queda marcado SIMULADO y solo funciona en la base de
// pruebas (la real rechaza datos simulados). Usa las mismas funciones que la captura a mano: pasa por las mismas reglas.
'use strict';
const produccion = require('./produccion');
const depositos = require('./depositos');
// medidas inventadas, todas dentro de la receta; en cada paso se mandan las suyas
const MEDIDAS = {
    Q1: { cond_temp_leche: 34.5, cond_firmeza: 'SI', cond_corte: 1.8, cond_temp_oreo: 5, cond_temp_centro: 8 },
    Q2: { cond_temp_leche: 33, cond_acidez_cultivo: 0.21, cond_firmeza: 'SI', cond_temp_agua_hilado: 78, cond_temp_masa: 62, cond_temp_enfriamiento: 5 },
    Q3: { cond_temp_leche: 36, cond_firmeza: 'SI', cond_temp_coccion: 39, cond_temp_agua_hilado: 78, cond_temp_masa: 60, cond_temp_agua_fria: 6, cond_salmuera: 19 }
};
// sal: 1,5 kg por cada 100 kg de cuajada (aquí se toma la masa de queso); en la mozzarella va en la salmuera y no se anota
const SALADO = { Q1: 'Lavar y salar', Q2: 'Hilar y agregar crema' };
const { Rechazo } = require('./calidad');

async function persona(pool, usuario) {
    const r = await pool.query(`SELECT x.id, array_agg(y.rol) AS roles FROM mes.persona x JOIN mes.persona_rol y ON y.persona = x.id
                                WHERE x.usuario = $1 GROUP BY x.id`, [usuario]);
    if (!r.rows[0]) throw new Error(`no existe el usuario de prueba ${usuario}: la simulación es solo para la base de pruebas`);
    return { persona: r.rows[0].id, roles: r.rows[0].roles };
}

// Los tiempos son inventados. pasos: [nombre, empieza (min antes del empaque), dura (min)]
const HISTORIAS = {
    Q1: {
        leche: { litros: 4500, grasa_pct: 3.6, recibida: 1500 }, silo: 740, analisis: { grasa_tina: 2.6, proteina_tina: 3.2 }, tina: 692, insumos: [['CULTIVO_MESOFILO', 22.5], ['CACL2', 675], ['CUAJO', 1125]],
        pasos: [['Verificar la tina', 690, 10], ['Cargar la leche', 678, 30], ['Ajustar temperatura', 645, 25], ['Dosificar', 618, 15],
            ['Coagular y cortar', 600, 52], ['Lavar y salar', 545, 60], ['Moldear y prensar', 470, 85], ['Desmoldar', 380, 22], ['Orear', 340, 195]],
        queso: { kg: 549, humedad_pct: 55, antes: 140 }, suero_kg: 4114
    },
    Q2: {
        leche: { litros: 3000, grasa_pct: 3.6, recibida: 1600 }, silo: 950, analisis: { grasa_tina: 3.6, proteina_tina: 3.2 }, tina: 902, insumos: [['CULTIVO_MESOFILO', 15], ['CUAJO', 750]], crema: 30,
        pasos: [['Verificar la tina', 900, 10], ['Cargar la leche', 888, 20], ['Ajustar temperatura', 865, 20], ['Dosificar', 842, 10],
            ['Coagular y cortar', 830, 38], ['Acidificar', 785, 160], ['Hilar y agregar crema', 615, 95], ['Enfriar', 515, 370]],
        queso: { kg: 412, humedad_pct: 48, antes: 120 }, suero_kg: 2718
    },
    Q3: {
        leche: { litros: 1500, grasa_pct: 2.6, recibida: 1700 }, silo: 1140, analisis: { grasa_tina: 2.6, proteina_tina: 3.2 }, tina: 1102, insumos: [['CULTIVO_TERMOFILO', 15], ['CACL2', 150], ['CUAJO', 375]],
        pasos: [['Verificar la tina', 1100, 10], ['Cargar la leche', 1088, 15], ['Ajustar temperatura', 1070, 20], ['Dosificar', 1048, 10],
            ['Coagular, cortar y cocinar', 1035, 75], ['Acidificar', 955, 215], ['Hilar y moldear', 735, 70], ['Enfriar en agua', 660, 62], ['Salmuera', 595, 430]],
        queso: { kg: 151, humedad_pct: 47, antes: 100 }, e17: { piezas: 60, dura: 55 }, suero_kg: 1356
    }
};

// Un silo que a esa hora esté vacío y donde después no haya pasado nada: así la historia inventada no se mezcla con
// leche de otra. Si no hay ninguno, la leche va directo a la tina, sin silo
async function siloLibre(pool, hora) {
    for (const silo of depositos.SILOS) {
        const despues = (await pool.query(`SELECT 1 FROM mes.carga_silo WHERE silo = $1 AND en > $2 UNION ALL SELECT 1 FROM mes.ubicacion WHERE equipo = $1 AND en > $2
            UNION ALL SELECT 1 FROM mes.limpieza WHERE equipo = $1 AND fin > $2 LIMIT 1`, [silo, hora])).rowCount;
        if (!despues && !(await depositos.contenidoSilo(pool, silo, new Date(hora))).length) return silo;
    }
    return null;
}

// pedido: { id, producto, inicio } de un lote del SCADA (Q1 o Q2), o { producto: 'Q3' }. Devuelve lo creado.
async function simularLote(pool, pedido) {
    const producto = pedido.producto || 'Q1', h = HISTORIAS[producto];
    const entorno = (await pool.query('SELECT nombre FROM mes.entorno')).rows[0].nombre;
    if (entorno !== 'pruebas') throw new Error('la simulación solo corre en la base de pruebas');
    // antes de crear nada: si ya tiene historia, no se deja leche suelta a medio camino
    if (pedido.id) {
        const ya = await pool.query('SELECT g.desde::text AS t FROM mes.genealogia_vigente g JOIN mes.receta_control k ON k.unidad = g.desde WHERE g.hacia::text = $1 LIMIT 1', [pedido.id]);
        if (ya.rowCount) throw new Rechazo(`Ese lote empacado ya viene de ${ya.rows[0].t}`);
    }
    const op = await persona(pool, 'op.prueba'), ca = await persona(pool, 'ca.prueba');
    const SIM = { simulado: true };
    // la mozzarella termina de empacarse hace dos horas
    const inicio = pedido.inicio ? Date.parse(pedido.inicio) : Date.now() - (120 + h.e17.dura) * 60000;
    // minutos antes del inicio del empaque
    const antes = (min) => new Date(inicio - min * 60000).toISOString();
    const receta = (await pool.query(`SELECT id::text AS id, version, estado FROM mes.receta WHERE producto = $1 AND estado <> 'retirada' ORDER BY version DESC LIMIT 1`, [producto])).rows[0];
    if (receta.estado === 'borrador') await produccion.aprobarReceta(pool, ca, { receta: receta.id, version: receta.version });

    const silo = await siloLibre(pool, antes(h.leche.recibida + 90));
    if (silo) await produccion.anotarLimpieza(pool, op, { equipo: silo, resultado: 'CONFORME', inicio: antes(h.leche.recibida + 90), fin: antes(h.leche.recibida + 20) }, SIM);
    const leche = await produccion.recibirLeche(pool, op, {
        ...(silo ? { silo } : {}), ruta: 'Ruta de prueba', litros: h.leche.litros, temperatura_c: 4.8, acidez_pct: 0.15, densidad: 1.031, grasa_pct: h.leche.grasa_pct, proteina_pct: 3.2,
        alcohol: 'ESTABLE', antibioticos: 'NEGATIVO', adulteracion: 'NEGATIVO', hora: antes(h.leche.recibida)
    }, SIM);
    const recibir = async (material, cantidad) => (await produccion.registrarInsumo(pool, op,
        { material, cantidad, lote_proveedor: 'PRUEBA-' + material, vence: '2027-12-31', hora: antes(2000) }, SIM)).id;
    const insumos = [];
    for (const [material, cantidad] of h.insumos) insumos.push(await recibir(material, cantidad));
    const crema = h.crema ? await recibir('CREMA', h.crema) : null;
    const kgSal = Math.round(h.queso.kg * 0.015 * 10) / 10;
    const sal = SALADO[producto] ? await recibir('SAL', 25) : null;

    if (silo) await depositos.anotarTemperatura(pool, op, { equipo: silo, temperatura_c: 3.4, hora: antes(h.silo + 30) }, SIM);
    const tina = await produccion.abrirLoteTina(pool, op, {
        producto, ...(silo ? { silos: [{ silo, litros: h.leche.litros }] } : { leches: [{ id: leche.id, litros: h.leche.litros }] }),
        pasteurizacion_fin: antes(h.tina + 5), insumos: h.insumos.map(([, cantidad], i) => ({ id: insumos[i], cantidad })),
        pasteurizacion_c: 73, pasteurizacion_s: 16, salida_silo: antes(h.silo), ...h.analisis, hora: antes(h.tina)
    }, SIM);
    // la tina se limpia (75 min, desglose del proceso 3.8) justo antes de verificarla
    const verificar = h.pasos[0][1];
    await produccion.anotarLimpieza(pool, op, { equipo: tina.equipo, resultado: 'CONFORME', inicio: antes(verificar + 77), fin: antes(verificar + 2) }, SIM);
    for (const [paso, empieza, dura] of h.pasos) {
        const lote = tina.id, fin = empieza - dura;
        await produccion.anotarPaso(pool, op, { lote, paso, accion: 'iniciar', hora: antes(empieza) }, SIM);
        if (paso === 'Acidificar') {
            await produccion.anotarMuestra(pool, op, { lote, ph: 5.8, elasticidad: 'NO_SATISFACTORIA', hora: antes(empieza - 40) }, SIM);
            await produccion.anotarMuestra(pool, op, { lote, ph: 5.2, elasticidad: 'SATISFACTORIA', hora: antes(fin + 5) }, SIM);
        }
        if (paso === 'Hilar y agregar crema') await produccion.agregarIngrediente(pool, op, { lote, partida: crema, cantidad: h.crema, hora: antes(empieza - 20) }, SIM);
        // la sal solo se pide en las recetas que tienen esa condición (versión 4 en adelante)
        const pideSal = paso === SALADO[producto] && (await pool.query(`SELECT 1 FROM mes.receta_control k JOIN mes.receta_condicion x ON x.receta = k.receta AND x.version = k.version
            WHERE k.unidad::text = $1 AND x.codigo = 'cond_sal' AND x.paso = $2`, [lote, paso])).rowCount > 0;
        if (pideSal) await produccion.agregarIngrediente(pool, op, { lote, partida: sal, cantidad: kgSal, hora: antes(empieza - 25) }, SIM);
        await produccion.anotarPaso(pool, op, { lote, paso, accion: 'terminar', hora: antes(fin), valores: MEDIDAS[producto] }, SIM);
        // el suero sale al cortar. Las cantidades son las del balance de masa del proyecto; su análisis es inventado
        if (paso.startsWith('Coagular')) {
            await produccion.anotarSuero(pool, op, { lote, kg: h.suero_kg, grasa_pct: 0.4, proteina_pct: 0.85, destino: 'PORCICULTORES', hora: antes(fin) }, SIM);
        }
    }
    await produccion.anotarQueso(pool, op, { lote: tina.id, kg: h.queso.kg, humedad_pct: h.queso.humedad_pct, hora: antes(h.queso.antes) }, SIM);

    let empacado = pedido.id;
    if (h.e17) empacado = (await produccion.empacarE17(pool, op, { lote: tina.id, piezas: h.e17.piezas, inicio: antes(0), fin: antes(-h.e17.dura) }, SIM)).id;
    else if (!pedido.sin_unir) await produccion.enlazarEmpaque(pool, op, { lote: tina.id, empacado, hora: antes(0) }, SIM);
    // a la cámara: la mozzarella, al terminar de empacarse; lo de la termoformadora, tres horas después de empezar
    const aCamara = h.e17 ? -(h.e17.dura + 10) : -180;
    await depositos.guardarEnCamara(pool, op, { lote: empacado, camara: 'CAMARA-1', hora: antes(aCamara) }, SIM);
    await depositos.anotarTemperatura(pool, op, { equipo: 'CAMARA-1', temperatura_c: 3, hora: antes(aCamara - 5) }, SIM);
    return { silo, leche: leche.id, insumos: [...insumos, ...[crema, sal].filter(Boolean)], tina: tina.id, empacado };
}

module.exports = { simularLote };
