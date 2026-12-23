// Corregir un dato mal escrito. El servidor arma la lista de lo que ESTA persona puede corregir de una unidad;
// el navegador solo escoge de esa lista. Nada se borra y corregir nunca levanta una retención.
// Quién puede qué lo vuelve a exigir la base (db/migraciones/007_correcciones.sql).
'use strict';
const { CANDADO, transaccion, comoRechazo, Rechazo, limpio } = require('./calidad');
const produccion = require('./produccion');
const depositos = require('./depositos');
const { numero, texto, instante, diaDePlanta, parametros, evaluarLeche, evaluarAcidez, evaluarCondiciones, condicionesDe, hayDe, POSIBLE, ultimaMuestra, cremaDe, retener } = produccion.util;

const CONTROLES_LECHE = [
    { variable: 'temperatura_llegada', nombre: 'Temperatura de llegada (°C)', min: -2, max: 40 },
    { variable: 'acidez', nombre: 'Acidez (%)', min: 0.01, max: 1 },
    { variable: 'densidad', nombre: 'Densidad', min: 0.9, max: 1.2 },
    { variable: 'grasa', nombre: 'Grasa (%)', min: 0.1, max: 12 },
    { variable: 'proteina', nombre: 'Proteína (%)', min: 0.1, max: 10 },
    { variable: 'alcohol_estable', nombre: 'Prueba de alcohol', opciones: [['ESTABLE', 'Estable', 1], ['INESTABLE', 'Inestable', 0]] },
    { variable: 'antibioticos_positivo', nombre: 'Antibióticos', opciones: [['NEGATIVO', 'Negativo', 0], ['POSITIVO', 'Positivo', 1]] },
    { variable: 'adulteracion_positiva', nombre: 'Adulteración', opciones: [['NEGATIVO', 'Negativo', 0], ['POSITIVO', 'Positivo', 1]] }];
const PASTEURIZACION = [
    { variable: 'pasteurizacion_temperatura', nombre: 'Temperatura de pasteurización (°C)', min: 0, max: 120 },
    { variable: 'pasteurizacion_retencion', nombre: 'Segundos de pasteurización', min: 0, max: 3600 }];
const QUESO = [
    { variable: 'queso_obtenido', nombre: 'Kilos de queso que salieron', min: 1, max: 2000 },
    { variable: 'humedad_queso', nombre: 'Humedad del queso (%)', min: 20, max: 80 }];
const ANALISIS_TINA = [
    { variable: 'grasa_tina', nombre: 'Grasa de la leche en la tina (%)', min: 0.1, max: 12 },
    { variable: 'proteina_tina', nombre: 'Proteína de la leche en la tina (%)', min: 0.1, max: 10 }];
const SUERO = [
    { variable: 'suero_kg', nombre: 'Kilos de suero', min: 1, max: 20000 },
    { variable: 'suero_grasa', nombre: 'Grasa del suero (%)', min: 0, max: 12 },
    { variable: 'suero_proteina', nombre: 'Proteína del suero (%)', min: 0, max: 10 },
    { variable: 'suero_destino', nombre: 'Destino del suero', opciones: [['PORCICULTORES', 'Porcicultores, sin enfriar', 1], ['ENFRIADO', 'Venta, enfriado', 2], ['OTRO', 'Otro destino', 3]] }];
const MUESTRA = {
    ph: { variable: 'ph', nombre: 'pH', min: 3, max: 8 },
    elasticidad: { variable: 'elasticidad', nombre: 'Elasticidad', opciones: [['SATISFACTORIA', 'Satisfactoria', 1], ['NO_SATISFACTORIA', 'No satisfactoria', 0]] }
};

const coma = (x) => String(x).replace('.', ',');
// la hora de la planta como la usa un campo de fecha y hora: AAAA-MM-DDTHH:MM
const enCampo = (d) => d.toLocaleString('sv-SE', { timeZone: 'America/Bogota' }).slice(0, 16).replace(' ', 'T');
const legible = (d) => enCampo(d).replace('T', ' ');
const horaNueva = (x) => {
    if (!x) throw new Rechazo('Escribe la fecha y la hora correctas');
    const d = instante(x);
    if (d.getTime() > Date.now() + 5 * 60000) throw new Rechazo('Esa hora todavía no ha llegado');
    return d;
};
const distinto = (a, b) => { if (a === b) throw new Rechazo('Es el mismo dato que ya está'); };
const MAX_TINA = 5000;

const filas = async (c, sql, args) => (await c.query(sql, args)).rows;
const unidadDe = async (c, id) => (await filas(c, `SELECT u.id::text AS id, u.tipo, u.material::text AS material, u.cantidad::float8 AS cantidad,
        u.unidad_medida, u.vence::text AS vence, u.creada_en, u.origen::text AS origen, o.referencia
    FROM mes.unidad u LEFT JOIN mes.partida_origen o ON o.unidad = u.id WHERE u.id::text = $1`, [id]))[0];
const medidas = (c, id) => filas(c, `SELECT num, variable, valor::float8 AS valor, unidad_medida, equipo, origen::text AS origen, en
    FROM mes.lectura_vigente WHERE unidad::text = $1`, [id]);
const entradas = (c, id) => filas(c, `SELECT g.num, g.desde::text AS desde, g.cantidad::float8 AS cantidad, g.unidad_medida, g.origen::text AS origen, g.en,
        u.tipo, u.material::text AS material, u.creada_en, u.unidad_medida AS medida_partida
    FROM mes.genealogia_vigente g JOIN mes.unidad u ON u.id = g.desde WHERE g.hacia::text = $1 ORDER BY g.num`, [id]);
const usado = async (c, id) => (await filas(c, 'SELECT coalesce(sum(cantidad), 0)::float8 AS n FROM mes.genealogia_vigente WHERE desde::text = $1', [id]))[0].n;

const porUnidad = (c, sesion, u, campo, valor, motivo) => c.query('SELECT mes.corregir_unidad($1, $2, $3, $4, $5)', [u, campo, String(valor), motivo, sesion.persona]);

// si un paso se reabrió y se volvió a terminar, vale la última medida anotada
const ultimaDe = (medidas, variable) => medidas.filter((x) => x.variable === variable).sort((a, b) => b.en - a.en || b.num - a.num)[0] || null;

function deMedida(c, sesion, u, m, def) {
    const opcion = def.opciones && def.opciones.find((o) => o[2] === m.valor);
    return {
        id: 'medida:' + def.variable, nombre: def.nombre, actual: opcion ? opcion[1] : coma(m.valor),
        entrada: def.opciones ? 'opcion' : 'numero', valor: opcion ? opcion[0] : m.valor,
        opciones: def.opciones ? def.opciones.map(([id, nombre]) => ({ id, nombre })) : null,
        aplicar: async (valor, motivo) => {
            let n;
            if (def.opciones) {
                const o = def.opciones.find((x) => x[0] === valor);
                if (!o) throw new Rechazo('Escoge el resultado correcto');
                n = o[2];
            } else n = numero(valor, def.min, def.max, def.nombre);
            distinto(n, m.valor);
            // conserva el momento y el origen del dato: lo simulado no deja de serlo al corregirlo
            await c.query(`INSERT INTO mes.lectura (variable, valor, unidad_medida, equipo, unidad, persona, origen, en, corrige, motivo)
                           VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9, $10)`,
            [m.variable, n, m.unidad_medida, m.equipo, u.id, sesion.persona, m.origen, m.en.toISOString(), m.num, motivo]);
        }
    };
}

/* «Se guardó en otro silo o en otra cámara». De la leche solo se puede mientras no se haya sacado nada de ella de ese
   silo: después, el reparto no se rehace solo y se corrigen las partidas de cada lote de tina. */
async function deSitio(c, sesion, u, silo) {
    const donde = await depositos.ubicacionDe(c, u.id);
    if (!donde) return [];
    if (silo && (await filas(c, `SELECT 1 FROM mes.genealogia_vigente g JOIN mes.carga_silo k ON k.unidad = g.hacia AND k.silo = $2 WHERE g.desde::text = $1 LIMIT 1`,
        [u.id, donde.equipo])).length) return [];
    const otros = (silo ? depositos.SILOS : depositos.CAMARAS).filter((x) => x !== donde.equipo);
    return [{
        id: 'sitio', nombre: silo ? 'Silo al que entró' : 'Cámara en la que está', actual: donde.equipo, entrada: 'opcion', valor: null,
        opciones: [...otros.map((x) => ({ id: x, nombre: x })), { id: 'NINGUNO', nombre: silo ? 'No entró a ningún silo' : 'No está en ninguna cámara' }],
        aplicar: async (v, motivo) => {
            if (![...otros, 'NINGUNO'].includes(v)) throw new Rechazo('Escoge dónde estaba de verdad');
            const nuevo = v === 'NINGUNO' ? null : v;
            if (nuevo && silo) {
                const queda = (await unidadDe(c, u.id)).cantidad - await usado(c, u.id);
                await depositos.puedeEntrar(c, nuevo, donde.en, queda);
            }
            const origen = (await filas(c, 'SELECT origen::text AS origen FROM mes.ubicacion WHERE num = $1', [donde.num]))[0].origen;
            await c.query('INSERT INTO mes.ubicacion (unidad, equipo, en, persona, origen, corrige, motivo) VALUES ($1, $2, $3, $4, $5, $6, $7)',
                [u.id, nuevo, donde.en.toISOString(), sesion.persona, origen, donde.num, motivo]);
            // en la cámara correcta le tocan las temperaturas que esa cámara tuvo
            if (nuevo && !silo) await depositos.revisarCamara(c, u.id, nuevo, donde.en, await parametros(c));
        }
    }];
}

async function dePartida(c, sesion, u, es) {
    const leche = u.material === 'LECHE', items = [];
    items.push({
        id: 'referencia', nombre: leche ? 'Ruta o productor' : 'Lote del proveedor', actual: u.referencia, entrada: 'texto', valor: u.referencia,
        aplicar: async (v, motivo) => { const t = texto(v, 'el dato nuevo', leche ? 80 : 40); distinto(t, u.referencia); await porUnidad(c, sesion, u.id, 'referencia', t, motivo); }
    });
    items.push({
        id: 'cantidad', nombre: leche ? 'Litros recibidos' : `Cantidad (${u.unidad_medida})`, actual: coma(u.cantidad), entrada: 'numero', valor: u.cantidad,
        aplicar: async (v, motivo) => {
            const n = numero(v, 0.001, leche ? 40000 : 1000000, 'cantidad');
            distinto(n, u.cantidad);
            const ya = await usado(c, u.id);
            if (n < ya - 1e-6) throw new Rechazo(`Ya hay anotados ${coma(ya)} ${u.unidad_medida} usados de ${u.id}: corrige primero los litros del lote de tina`);
            await porUnidad(c, sesion, u.id, 'cantidad', n, motivo);
        }
    });
    items.push({
        id: 'hora', nombre: leche ? 'Hora en que llegó' : 'Hora en que se recibió', actual: legible(u.creada_en), entrada: 'fechahora', valor: enCampo(u.creada_en),
        aplicar: async (v, motivo) => {
            const d = horaNueva(v);
            distinto(enCampo(d), enCampo(u.creada_en));
            const antes = (await filas(c, `SELECT t.id::text AS id, t.creada_en FROM mes.genealogia_vigente g JOIN mes.unidad t ON t.id = g.hacia
                WHERE g.desde::text = $1 ORDER BY t.creada_en LIMIT 1`, [u.id]))[0];
            if (antes && d > antes.creada_en) throw new Rechazo(`${u.id} ya se usó en ${antes.id}, que se abrió a las ${legible(antes.creada_en)}`);
            await porUnidad(c, sesion, u.id, 'creada_en', d.toISOString(), motivo);
        }
    });
    if (leche) items.push(...await deSitio(c, sesion, u, true));
    if (!leche && es.calidad) {
        items.push({
            id: 'vence', nombre: 'Fecha de vencimiento', actual: u.vence, entrada: 'fecha', valor: u.vence,
            aplicar: async (v, motivo) => {
                if (!/^\d{4}-\d{2}-\d{2}$/.test(String(v)) || Number.isNaN(Date.parse(v))) throw new Rechazo('La fecha de vencimiento no es válida');
                distinto(String(v), u.vence);
                await porUnidad(c, sesion, u.id, 'vence', v, motivo);
            }
        });
    }
    if (leche && es.calidad) {
        const m = await medidas(c, u.id);
        for (const def of CONTROLES_LECHE) {
            const x = m.find((y) => y.variable === def.variable);
            if (x) items.push(deMedida(c, sesion, u, x, def));
        }
    }
    return items;
}

async function pasosDe(c, id) {
    return filas(c, `SELECT v.num, v.fase, v.inicio, v.fin, v.equipo, v.origen::text AS origen, f.orden, f.exige
        FROM mes.fase_vigente v JOIN mes.receta_control k ON k.unidad = v.unidad
        JOIN mes.receta_fase f ON f.receta = k.receta AND f.version = k.version AND f.nombre = v.fase
        WHERE v.unidad::text = $1 ORDER BY f.orden`, [id]);
}

async function deTina(c, sesion, u, es) {
    const items = [], pasos = await pasosDe(c, u.id), partes = await entradas(c, u.id), m = await medidas(c, u.id);
    items.push({
        id: 'hora', nombre: 'Hora en que se abrió el lote', actual: legible(u.creada_en), entrada: 'fechahora', valor: enCampo(u.creada_en),
        aplicar: async (v, motivo) => {
            const d = horaNueva(v);
            distinto(enCampo(d), enCampo(u.creada_en));
            const tarde = partes.find((x) => x.creada_en > d);
            if (tarde) throw new Rechazo(`${tarde.desde} se recibió después de esa hora`);
            const fuera = m.find((x) => x.variable === 'salida_silo');
            if (fuera && fuera.en > d) throw new Rechazo(`La leche salió del silo a las ${legible(fuera.en)}`);
            if (pasos.length && d > pasos[0].inicio) throw new Rechazo(`«${pasos[0].fase}» empezó antes de esa hora`);
            await porUnidad(c, sesion, u.id, 'creada_en', d.toISOString(), motivo);
        }
    });
    for (const def of [...(es.calidad ? [...PASTEURIZACION, ...ANALISIS_TINA] : []), ...QUESO, ...SUERO]) {
        const x = m.find((y) => y.variable === def.variable);
        if (x) items.push(deMedida(c, sesion, u, x, def));
    }
    // las medidas que pidió cada paso (la confirmación de firmeza no se corrige: sin ella el paso no se termina)
    if (es.calidad) {
        for (const k of (await condicionesDe(c, u.id)).filter((x) => ['RANGO', 'MAXIMO', 'REGISTRO'].includes(x.tipo))) {
            const x = ultimaDe(m, k.codigo);
            const [min, max] = POSIBLE[k.medida] || [0, 100000];
            if (x) items.push(deMedida(c, sesion, u, x, { variable: k.codigo, nombre: `${k.nombre} (${k.medida}) · ${k.paso}`, min, max }));
        }
    }
    // la salida del silo es una hora: se anota otra lectura con la hora correcta
    const silo = m.find((x) => x.variable === 'salida_silo');
    if (silo && es.calidad) {
        items.push({
            id: 'silo', nombre: 'Hora en que la leche salió del silo', actual: legible(silo.en), entrada: 'fechahora', valor: enCampo(silo.en),
            aplicar: async (v, motivo) => {
                const d = horaNueva(v);
                distinto(enCampo(d), enCampo(silo.en));
                if (d > u.creada_en) throw new Rechazo('La leche no puede salir del silo después de abrir el lote');
                const tarde = partes.find((x) => x.material === 'LECHE' && x.creada_en > d);
                if (tarde) throw new Rechazo(`${tarde.desde} no había llegado a esa hora`);
                await c.query(`INSERT INTO mes.lectura (variable, valor, unidad_medida, unidad, persona, origen, en, corrige, motivo) VALUES ($1, 0, $2, $3, $4, $5, $6, $7, $8)`,
                    ['salida_silo', silo.unidad_medida, u.id, sesion.persona, silo.origen, d.toISOString(), silo.num, motivo]);
            }
        });
    }
    const finPasteurizacion = m.find((x) => x.variable === 'pasteurizacion_fin');
    if (finPasteurizacion && es.calidad) {
        items.push({
            id: 'pasteurizacion_fin', nombre: 'Hora en que terminó la pasteurización', actual: legible(finPasteurizacion.en), entrada: 'fechahora', valor: enCampo(finPasteurizacion.en),
            aplicar: async (v, motivo) => {
                const d = horaNueva(v);
                distinto(enCampo(d), enCampo(finPasteurizacion.en));
                if (silo && d < silo.en) throw new Rechazo(`La leche salió del silo a las ${legible(silo.en)}`);
                await c.query(`INSERT INTO mes.lectura (variable, valor, unidad_medida, unidad, persona, origen, en, corrige, motivo) VALUES ($1, 0, $2, $3, $4, $5, $6, $7, $8)`,
                    ['pasteurizacion_fin', finPasteurizacion.unidad_medida, u.id, sesion.persona, finPasteurizacion.origen, d.toISOString(), finPasteurizacion.num, motivo]);
            }
        });
    }
    // las muestras son varias: cada una se corrige por aparte
    if (es.calidad) {
        for (const x of m.filter((y) => MUESTRA[y.variable]).sort((a, b) => a.en - b.en || a.variable.localeCompare(b.variable))) {
            const def = MUESTRA[x.variable];
            items.push({ ...deMedida(c, sesion, u, x, def), id: 'muestra:' + x.num, nombre: `${def.nombre} de la muestra de las ${legible(x.en)}` });
        }
    }
    // una acidificación no puede quedar sin las muestras que se tomaron durante ella
    const horasMuestras = m.filter((x) => x.variable === 'ph').map((x) => x.en);

    const cambiarPaso = (p, inicio, fin, motivo) => c.query(
        `INSERT INTO mes.lote_fase (unidad, fase, inicio, fin, equipo, persona, origen, corrige, motivo_correccion) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [u.id, p.fase, inicio && inicio.toISOString(), fin && fin.toISOString(), p.equipo, sesion.persona, p.origen, p.num, motivo]);
    pasos.forEach((p, i) => {
        const previo = i ? pasos[i - 1].fin : u.creada_en, siguiente = pasos[i + 1] ? pasos[i + 1].inicio : null;
        items.push({
            id: 'inicio:' + p.fase, nombre: `Inicio de «${p.fase}»`, actual: legible(p.inicio), entrada: 'fechahora', valor: enCampo(p.inicio),
            aplicar: async (v, motivo) => {
                const d = horaNueva(v);
                distinto(enCampo(d), enCampo(p.inicio));
                if (previo && d < previo) throw new Rechazo(`No puede empezar antes de las ${legible(previo)}, que es lo anotado antes`);
                if (p.fin && d > p.fin) throw new Rechazo('No puede empezar después de haber terminado');
                if (p.exige === 'PH_ELASTICIDAD' && horasMuestras.some((t) => t < d)) throw new Rechazo('Hay muestras tomadas antes de esa hora');
                await cambiarPaso(p, d, p.fin, motivo);
            }
        });
        if (p.fin) {
            items.push({
                id: 'fin:' + p.fase, nombre: `Fin de «${p.fase}»`, actual: legible(p.fin), entrada: 'fechahora', valor: enCampo(p.fin),
                aplicar: async (v, motivo) => {
                    const d = horaNueva(v);
                    distinto(enCampo(d), enCampo(p.fin));
                    if (d < p.inicio) throw new Rechazo('No puede terminar antes de empezar');
                    if (p.exige === 'PH_ELASTICIDAD' && horasMuestras.some((t) => t > d)) throw new Rechazo('Hay muestras tomadas después de esa hora');
                    if (siguiente && d > siguiente) throw new Rechazo(`El paso siguiente empezó a las ${legible(siguiente)}`);
                    await cambiarPaso(p, p.inicio, d, motivo);
                }
            });
        }
    });
    const ultimo = pasos[pasos.length - 1];
    if (ultimo) {
        items.push(ultimo.fin ? {
            id: 'reabrir:' + ultimo.fase, nombre: `«${ultimo.fase}» no había terminado`, actual: 'terminó ' + legible(ultimo.fin), entrada: 'ninguna',
            aplicar: async (v, motivo) => cambiarPaso(ultimo, ultimo.inicio, null, motivo)
        } : {
            id: 'quitar:' + ultimo.fase, nombre: `«${ultimo.fase}» no se había empezado`, actual: 'en curso desde ' + legible(ultimo.inicio), entrada: 'ninguna',
            aplicar: async (v, motivo) => cambiarPaso(ultimo, null, null, motivo)
        });
    }

    if (!es.calidad) return items;
    const litrosTina = partes.reduce((s, x) => s + (x.material === 'LECHE' ? x.cantidad : 0), 0);
    const anular = (num, motivo) => c.query('INSERT INTO mes.anulacion_genealogia (genealogia, motivo, persona) VALUES ($1, $2, $3)', [num, motivo, sesion.persona]);
    const unir = (desde, cantidad, medida, origen, en) => c.query(
        'INSERT INTO mes.genealogia (desde, hacia, cantidad, unidad_medida, registrado_por, origen, en) VALUES ($1, $2, $3, $4, $5, $6, $7)',
        [desde, u.id, cantidad, medida, sesion.persona, origen, en.toISOString()]);
    const quedanDe = async (id) => (await unidadDe(c, id)).cantidad - await usado(c, id);
    for (const x of partes) {
        // cuánto se usó de cada partida: litros de leche, kilos de crema, y cada insumo en su medida
        const leche = x.material === 'LECHE', medida = leche ? 'L' : x.medida_partida;
        items.push({
            id: 'litros:' + x.num,
            nombre: leche ? `Litros usados de ${x.desde}` : x.material === 'CREMA' ? `Kilos usados de ${x.desde}` : `Cantidad usada de ${x.desde} (${medida})`,
            actual: x.cantidad === null ? 'sin anotar' : coma(x.cantidad), entrada: 'numero', valor: x.cantidad,
            aplicar: async (v, motivo) => {
                const n = numero(v, leche ? 1 : 0.001, leche ? MAX_TINA : 100000, 'cantidad');
                distinto(n, x.cantidad);
                const hay = await quedanDe(x.desde) + (x.cantidad || 0);
                if (n > hay + 1e-6) throw new Rechazo(`De ${x.desde} solo hay ${coma(hay)} ${medida} para este lote: si llegó más, corrige primero lo recibido`);
                if (leche && litrosTina - (x.cantidad || 0) + n > MAX_TINA) throw new Rechazo('La tina es de 5.000 L');
                await anular(x.num, motivo);
                await unir(x.desde, n, medida, x.origen, x.en);
            }
        });
        items.push({
            id: 'desunir:' + x.num, nombre: `${x.desde} no entró en este lote`, actual: 'está anotada en el lote', entrada: 'ninguna',
            aplicar: async (v, motivo) => anular(x.num, motivo)
        });
    }
    const candidatas = await filas(c, `SELECT p.id::text AS id, p.material::text AS material, p.unidad_medida AS medida, o.referencia FROM mes.unidad p
        LEFT JOIN mes.partida_origen o ON o.unidad = p.id
        WHERE p.tipo = 'PARTIDA' AND NOT (p.id::text = ANY($1)) ORDER BY p.creada_en DESC LIMIT 60`, [partes.map((x) => x.desde)]);
    if (candidatas.length) {
        items.push({
            id: 'agregar', nombre: 'Faltó anotar una partida que sí entró', actual: partes.length + ' anotadas', entrada: 'partida',
            opciones: candidatas.map((x) => ({ id: x.id, nombre: `${x.id} · ${x.referencia || ''}`, pide: x.material === 'LECHE' ? 'Litros' : x.material === 'CREMA' ? 'Kilos' : `Cantidad (${x.medida})` })),
            aplicar: async (v, motivo) => {
                const eleccion = v && typeof v === 'object' ? v : {};
                const p = candidatas.find((x) => x.id === eleccion.partida);
                if (!p) throw new Rechazo('Escoge la partida que faltó');
                const dato = await unidadDe(c, p.id);
                if (dato.creada_en > u.creada_en) throw new Rechazo(`${p.id} figura recibida después de abrir el lote: corrige primero la hora que esté mal`);
                // se anota lo que de verdad pasó aunque esa partida esté retenida o vencida: así el lote queda bloqueado
                const medida = p.material === 'LECHE' ? 'L' : p.medida;
                const cantidad = numero(eleccion.cantidad, 0.001, medida === 'L' ? MAX_TINA : 100000, medida === 'L' ? 'litros' : 'cantidad usada');
                const hay = await quedanDe(p.id);
                if (cantidad > hay + 1e-6) throw new Rechazo(`De ${p.id} solo quedan ${coma(hay)} ${medida}`);
                if (medida === 'L' && litrosTina + cantidad > MAX_TINA) throw new Rechazo('La tina es de 5.000 L');
                await unir(p.id, cantidad, medida, dato.origen, new Date());
            }
        });
    }
    return items;
}

// El empaque de la mozzarella se anota a mano: piezas y horas también se pueden haber escrito mal
async function deE17(c, sesion, u, es, despachos) {
    const f = (await filas(c, `SELECT num, fase, inicio, fin, equipo, origen::text AS origen FROM mes.fase_vigente WHERE unidad::text = $1 AND fase = $2`,
        [u.id, produccion.EMPAQUE_E17]))[0];
    if (!f) return [];
    const cambiar = (inicio, fin, motivo) => c.query(
        `INSERT INTO mes.lote_fase (unidad, fase, inicio, fin, equipo, persona, origen, corrige, motivo_correccion) VALUES ($1, $2, $3, $4, $5, $6, $7, $8, $9)`,
        [u.id, f.fase, inicio.toISOString(), fin.toISOString(), f.equipo, sesion.persona, f.origen, f.num, motivo]);
    const antes = (await filas(c, `SELECT max(v.fin) AS fin FROM mes.genealogia_vigente g JOIN mes.fase_vigente v ON v.unidad = g.desde WHERE g.hacia::text = $1`, [u.id]))[0].fin;
    const primerDespacho = despachos.length ? new Date(Math.min(...despachos.map((d) => d.en.getTime()))) : null;
    return [{
        id: 'piezas', nombre: 'Piezas empacadas en E17', actual: String(u.cantidad), entrada: 'numero', valor: u.cantidad,
        aplicar: async (v, motivo) => {
            const n = numero(v, 1, 5000, 'piezas');
            if (!Number.isInteger(n)) throw new Rechazo('Las piezas se cuentan enteras');
            distinto(n, u.cantidad);
            await porUnidad(c, sesion, u.id, 'cantidad', n, motivo);        // la base no deja bajar de lo despachado
        }
    }, {
        id: 'inicio:E17', nombre: 'Inicio del empaque en E17', actual: legible(f.inicio), entrada: 'fechahora', valor: enCampo(f.inicio),
        aplicar: async (v, motivo) => {
            const d = horaNueva(v);
            distinto(enCampo(d), enCampo(f.inicio));
            if (antes && d < antes) throw new Rechazo(`El último paso del queso terminó a las ${legible(antes)}`);
            if (d >= f.fin) throw new Rechazo('Tiene que empezar antes de terminar');
            const otroDia = diaDePlanta(d) !== diaDePlanta(f.inicio);
            if (otroDia && !es.calidad) throw new Rechazo('Cambiar el día del empaque cambia el vencimiento: eso lo corrige Calidad');
            await cambiar(d, f.fin, motivo);
            if (otroDia) {
                const vida = (await parametros(c)).vida_util_Q3_dias;
                const nuevo = new Date(Date.parse(diaDePlanta(d) + 'T12:00:00Z') + vida * 86400000).toISOString().slice(0, 10);
                if (nuevo !== u.vence) await porUnidad(c, sesion, u.id, 'vence', nuevo, motivo);
            }
        }
    }, {
        id: 'fin:E17', nombre: 'Fin del empaque en E17', actual: legible(f.fin), entrada: 'fechahora', valor: enCampo(f.fin),
        aplicar: async (v, motivo) => {
            const d = horaNueva(v);
            distinto(enCampo(d), enCampo(f.fin));
            if (d <= f.inicio) throw new Rechazo('Tiene que terminar después de empezar');
            if (primerDespacho && d > primerDespacho) throw new Rechazo(`Ya había un despacho a las ${legible(primerDespacho)}`);
            await cambiar(f.inicio, d, motivo);
        }
    }];
}

async function deEmpacado(c, sesion, u, es) {
    const items = [];
    if (es.calidad) {
        for (const x of await entradas(c, u.id)) {
            items.push({
                id: 'desunir:' + x.num, nombre: `Este lote no venía de ${x.desde}`, actual: 'están unidos', entrada: 'ninguna',
                aplicar: async (v, motivo) => c.query('INSERT INTO mes.anulacion_genealogia (genealogia, motivo, persona) VALUES ($1, $2, $3)', [x.num, motivo, sesion.persona])
            });
        }
    }
    const despachos = await filas(c, `SELECT num, cliente, remision, cantidad::float8 AS piezas, origen::text AS origen, en
        FROM mes.despacho_vigente WHERE unidad::text = $1 ORDER BY num`, [u.id]);
    items.push(...await deE17(c, sesion, u, es, despachos));
    items.push(...await deSitio(c, sesion, u, false));
    const anular = (num, motivo) => c.query('INSERT INTO mes.anulacion_despacho (despacho, motivo, persona) VALUES ($1, $2, $3)', [num, motivo, sesion.persona]);
    for (const d of despachos) {
        items.push({
            id: 'despacho:' + d.num, nombre: `Datos del despacho ${d.remision}`, actual: `${d.cliente} · ${d.remision} · ${d.piezas} piezas`, entrada: 'despacho',
            valor: { cliente: d.cliente, remision: d.remision, piezas: d.piezas },
            aplicar: async (v, motivo) => {
                const n = v && typeof v === 'object' ? v : {};
                const cliente = texto(n.cliente, 'cliente'), remision = texto(n.remision, 'remisión', 40);
                const piezas = numero(n.piezas, 1, 100000, 'piezas');
                if (!Number.isInteger(piezas)) throw new Rechazo('Las piezas se cuentan enteras');
                if (cliente === d.cliente && remision === d.remision && piezas === d.piezas) throw new Rechazo('Es el mismo dato que ya está');
                const otros = despachos.filter((x) => x.num !== d.num).reduce((s, x) => s + x.piezas, 0);
                if (u.cantidad !== null && piezas > u.cantidad - otros) throw new Rechazo(`De ese lote solo se pudieron despachar ${u.cantidad - otros} piezas`);
                await anular(d.num, motivo);
                // subir las piezas es despachar más: la base exige entonces que el lote siga liberado y sin impedimentos
                await c.query(`INSERT INTO mes.despacho (unidad, cliente, remision, cantidad, persona, origen, en, reemplaza) VALUES ($1, $2, $3, $4, $5, $6, $7, $8)`,
                    [u.id, cliente, remision, piezas, sesion.persona, d.origen, d.en.toISOString(), d.num]);
            }
        });
        items.push({
            id: 'anular:' + d.num, nombre: `El despacho ${d.remision} no salió`, actual: `${d.cliente} · ${d.remision} · ${d.piezas} piezas`, entrada: 'ninguna',
            aplicar: async (v, motivo) => anular(d.num, motivo)
        });
    }
    return items;
}

const rolesDe = (sesion) => ({ calidad: sesion.roles.includes('CA'), jefe: sesion.roles.includes('JQ') });
const puedeCorregir = (sesion) => { const r = rolesDe(sesion); return r.calidad || r.jefe; };

async function armar(c, sesion, id) {
    if (!puedeCorregir(sesion)) return [];
    const u = await unidadDe(c, id);
    if (!u) return [];
    const es = rolesDe(sesion);
    if (u.tipo === 'PARTIDA') return dePartida(c, sesion, u, es);
    if (u.tipo === 'LOTE_PRODUCTO') return deEmpacado(c, sesion, u, es);
    if (u.tipo === 'LOTE_MATERIAL' && (await filas(c, 'SELECT 1 FROM mes.receta_control WHERE unidad::text = $1', [u.id])).length) return deTina(c, sesion, u, es);
    return [];
}

// Lo que se le muestra al navegador: sin las funciones
async function corregibles(pool, sesion, id) {
    return (await armar(pool, sesion, id)).map(({ aplicar, ...visible }) => visible);
}

// Motivos de retención que se desprenden de los datos de una partida de leche o de un lote de tina
async function fallasDe(c, id) {
    const u = await unidadDe(c, id);
    if (!u) return [];
    const p = await parametros(c), m = Object.fromEntries((await medidas(c, id)).map((x) => [x.variable, x.valor]));
    if (u.tipo === 'PARTIDA') {
        if (u.material !== 'LECHE') return [];
        return evaluarLeche({
            temperatura_c: m.temperatura_llegada, acidez_pct: m.acidez, densidad: m.densidad, alcohol: m.alcohol_estable === 1 ? 'ESTABLE' : 'INESTABLE',
            antibioticos: m.antibioticos_positivo === 0 ? 'NEGATIVO' : 'POSITIVO', adulteracion: m.adulteracion_positiva === 0 ? 'NEGATIVO' : 'POSITIVO'
        }, p).map((t) => 'recepción: ' + t);
    }
    const fallas = [];
    if (m.pasteurizacion_temperatura < p.pasteurizacion_min_c) fallas.push(`pasteurizó a ${coma(m.pasteurizacion_temperatura)} °C (mínimo ${p.pasteurizacion_min_c})`);
    if (m.pasteurizacion_retencion < p.pasteurizacion_min_s) fallas.push(`retención de ${coma(m.pasteurizacion_retencion)} s (mínimo ${p.pasteurizacion_min_s})`);
    // lo que exigen los pasos ya terminados
    for (const paso of (await pasosDe(c, id)).filter((x) => x.exige && x.fin)) {
        if (paso.exige === 'PH_ELASTICIDAD') {
            fallas.push(...evaluarAcidez(await ultimaMuestra(c, id, paso.inicio, paso.fin), p).map((t) => `${paso.fase}: ${t}`));
        }
        if (paso.exige === 'CREMA' && !(await cremaDe(c, id)).length) fallas.push(`${paso.fase}: no hay crema anotada`);
    }
    // las condiciones de los pasos ya terminados
    const terminados = new Set((await pasosDe(c, id)).filter((x) => x.fin).map((x) => x.fase));
    const anotadas = await medidas(c, id);
    for (const k of (await condicionesDe(c, id)).filter((x) => terminados.has(x.paso))) {
        if (k.tipo === 'INGREDIENTE') { if (!(await hayDe(c, id, k.material))) fallas.push(`${k.paso}: no está anotada la ${k.nombre.toLowerCase().replace(' agregada', '')}`); continue; }
        const x = ultimaDe(anotadas, k.codigo);
        if (x) fallas.push(...evaluarCondiciones([{ ...k, valor: x.valor }]).map((t) => `${k.paso}: ${t}`));
    }
    const fuera = anotadas.find((x) => x.variable === 'salida_silo');
    for (const x of await entradas(c, id)) {
        if (x.material === 'LECHE' && (fuera ? fuera.en : u.creada_en) - x.creada_en > p.silo_max_h * 3600000) fallas.push(`${x.desde} llevaba más de ${p.silo_max_h} h en silo`);
        const vence = (await unidadDe(c, x.desde)).vence;
        if (vence && vence < diaDePlanta(u.creada_en)) fallas.push(`${x.desde} estaba vencido`);
    }
    return fallas;
}

// d = { unidad, item, antes (lo que la persona veía), valor, motivo }
async function corregir(pool, sesion, d) {
    if (!puedeCorregir(sesion)) throw new Rechazo('Los datos ya anotados solo los corrigen Calidad o la jefatura de quesería');
    const motivo = limpio(d.motivo, 300);
    if (motivo.length < 10) throw new Rechazo('Escribe por qué se corrige (al menos 10 letras)');
    const id = String(d.unidad);
    try {
        return await transaccion(pool, async (c) => {
            await c.query(CANDADO);
            const item = (await armar(c, sesion, id)).find((x) => x.id === String(d.item));
            if (!item) throw new Rechazo('Eso no se puede corregir (o cambió mientras lo veías)');
            if (String(d.antes) !== String(item.actual)) throw new Rechazo('Ese dato cambió mientras lo veías: revísalo y vuelve a intentarlo');
            const ultima = (await filas(c, 'SELECT coalesce(max(num), 0)::int AS n FROM mes.decision_calidad', []))[0].n;
            // lo que se puede ver afectado: la unidad y los lotes de tina que la usan
            const afectadas = [id, ...(await filas(c, `SELECT DISTINCT g.hacia::text AS id FROM mes.genealogia_vigente g JOIN mes.receta_control k ON k.unidad = g.hacia
                WHERE g.desde::text = $1`, [id])).map((x) => x.id)];
            const antes = new Map();
            for (const a of afectadas) antes.set(a, await fallasDe(c, a));
            await item.aplicar(d.valor, motivo);
            // solo retiene por lo NUEVO: un motivo que Calidad ya había visto no vuelve a retener lo que liberó
            for (const a of afectadas) {
                const nuevas = (await fallasDe(c, a)).filter((t) => !antes.get(a).includes(t));
                const estado = (await filas(c, 'SELECT estado FROM mes.estado_calidad WHERE unidad::text = $1', [a]))[0];
                if (nuevas.length && !(estado && ['RETENIDO', 'DESTRUIDO'].includes(estado.estado))) {
                    await retener(c, a, 'Al corregir un dato: ' + nuevas.join('; '), new Date());
                }
            }
            await c.query('SET CONSTRAINTS ALL IMMEDIATE');            // para ver ya lo que la base retiene sola
            const retenidas = (await filas(c, `SELECT DISTINCT unidad::text AS id FROM mes.decision_calidad WHERE num > $1 AND automatica AND estado = 'RETENIDO' ORDER BY 1`,
                [ultima])).map((x) => x.id);
            const siguen = (await filas(c, `SELECT 1 FROM mes.estado_calidad WHERE unidad::text = $1 AND estado = 'RETENIDO'`, [id])).length > 0;
            return { retenidas, sigue_retenida: siguen && !retenidas.includes(id) };
        });
    } catch (e) { throw comoRechazo(e); }
}

// Las correcciones de un conjunto de unidades, lo más reciente primero
const historial = async (pool, ids) => filas(pool, `SELECT h.en, h.unidad, h.que, h.motivo, x.nombre AS persona
    FROM mes.historial_correcciones h LEFT JOIN mes.persona x ON x.id = h.persona
    WHERE h.unidad = ANY($1) OR h.otra = ANY($1) ORDER BY h.en DESC`, [ids]);

module.exports = { corregir, corregibles, historial, puedeCorregir };
