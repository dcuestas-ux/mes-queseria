// Cuánto queso salió frente a cuánto se podía esperar (Van Slyke). Funciones puras: no leen la base.
// La fórmula es la de la sección 4.8 del diseño: es un SUPUESTO y nació para queso cheddar; aquí es una referencia
// hasta calibrar sus constantes, y la banda de alerta es de prueba hasta tener línea base.
'use strict';
const KG_POR_LITRO = 1.030;

// kg de queso por 100 kg de leche. grasa y proteína en %, humedad del queso en %.
const vanSlyke = (grasa, proteina, humedad) => (0.93 * grasa + 0.78 * proteina - 0.1) * 1.09 / (1 - humedad / 100);

// d = { producto, litros, kg, humedad, grasa, proteina } (grasa y proteína de la leche EN LA TINA)
// Lo que no se puede calcular se dice; nunca se pone un cero ni se reemplaza por otro dato.
function rendimiento(d, banda) {
    const hay = (x) => x !== null && x !== undefined && Number.isFinite(x);
    const r = { por_100_l: null, teorico_por_100_l: null, eficiencia_pct: null, alerta: null, porque: null };
    if (!hay(d.kg) || !hay(d.litros) || d.litros <= 0) { r.porque = 'falta anotar cuánto queso salió'; return r; }
    r.por_100_l = d.kg / d.litros * 100;
    // en el doble crema parte de la grasa entra después, en la hiladora: la fórmula (que es de la leche) quedaría corta
    if (d.producto === 'Q2') { r.porque = 'en el doble crema se agrega crema en la hiladora y la fórmula no la tiene en cuenta'; return r; }
    if (!hay(d.grasa) || !hay(d.proteina)) { r.porque = 'falta la grasa y la proteína de la leche en la tina (la de recepción no sirve: la leche se ajusta antes)'; return r; }
    if (!hay(d.humedad)) { r.porque = 'falta la humedad del queso'; return r; }
    r.teorico_por_100_l = vanSlyke(d.grasa, d.proteina, d.humedad) * KG_POR_LITRO;
    r.eficiencia_pct = r.por_100_l / r.teorico_por_100_l * 100;
    r.alerta = r.eficiencia_pct < banda.min ? 'bajo' : r.eficiencia_pct > banda.max ? 'alto' : null;
    return r;
}

// Lo gastado de cada insumo frente a la dosis de la receta. Las dosis son la base de formulación del proyecto, no
// una regla: la diferencia se señala y no retiene. Sin dosis fija (la sal va según la cuajada) no se compara.
// enlaces: [{ partida, material, nombre, cantidad, medida }] · ingredientes: [{ material, por_100_l }]
function consumos(enlaces, ingredientes, litros, tolerancia) {
    const por = new Map();
    for (const e of enlaces) {
        const c = por.get(e.material) || { material: e.material, nombre: e.nombre, medida: e.medida, cantidad: 0, sin_anotar: false, partidas: [] };
        if (e.cantidad === null || e.cantidad === undefined) c.sin_anotar = true;
        else { c.cantidad += e.cantidad; c.medida = c.medida || e.medida; }
        c.partidas.push(e.partida);
        por.set(e.material, c);
    }
    return [...por.values()].map((c) => {
        if (c.sin_anotar) c.cantidad = null;
        const dosis = ingredientes.find((i) => i.material === c.material);
        const teorico = dosis && litros > 0 ? dosis.por_100_l * litros / 100 : null;
        const desvio = teorico && c.cantidad !== null ? (c.cantidad - teorico) / teorico * 100 : null;
        return { ...c, teorico, desvio_pct: desvio, fuera: desvio !== null && Math.abs(desvio) > tolerancia + 1e-9 };
    });
}

/* Cuánta grasa y proteína de la leche se fueron en el suero. d = { litros, grasa_tina, proteina_tina, kg, grasa, proteina }
   (grasa y proteína en %: las de la leche en la tina y las medidas en el suero). La crema del doble crema entra después,
   en la hiladora: la cuenta es solo frente a la leche. No hay banda: todavía no existe línea base. */
function suero(d) {
    const hay = (x) => x !== null && x !== undefined && Number.isFinite(x);
    if (!hay(d.kg)) return null;
    const parte = (enSuero, enLeche) => {
        const perdidos = hay(enSuero) ? d.kg * enSuero / 100 : null;
        const entraron = hay(enLeche) && d.litros > 0 ? d.litros * KG_POR_LITRO * enLeche / 100 : null;
        return { kg: perdidos, pct: perdidos !== null && entraron ? perdidos / entraron * 100 : null };
    };
    const grasa = parte(d.grasa, d.grasa_tina), proteina = parte(d.proteina, d.proteina_tina);
    const porque = !hay(d.grasa) && !hay(d.proteina) ? 'falta el análisis del suero'
        : !hay(d.grasa_tina) || !hay(d.proteina_tina) ? 'falta la grasa y la proteína de la leche en la tina' : null;
    // perder más de lo que entró es imposible: algún dato está mal
    return { kg: d.kg, grasa, proteina, porque, no_cuadra: grasa.pct > 100 || proteina.pct > 100 };
}

module.exports = { vanSlyke, rendimiento, consumos, suero, KG_POR_LITRO };
