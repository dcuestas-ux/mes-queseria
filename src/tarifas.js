// Los precios con su historia. Regla (F-18): lo que se valora usa el precio que regía CUANDO PASÓ, así que registrar un
// precio nuevo no cambia ninguna cifra de antes. Para calcular a futuro (el simulador de peso) se usa el de hoy.
'use strict';

async function historiaDeTarifas(pool) {
    const filas = (await pool.query(`SELECT t.concepto::text AS concepto, t.version, t.valor::float8 AS valor, t.unidad, t.calidad_dato, t.fuente,
            t.registrada, x.nombre AS persona
        FROM mes.tarifa_con_respaldo t LEFT JOIN mes.persona x ON x.id = t.persona ORDER BY t.concepto, t.version`)).rows;
    const porConcepto = new Map();
    for (const f of filas) {
        if (!porConcepto.has(f.concepto)) porConcepto.set(f.concepto, []);
        porConcepto.get(f.concepto).push(f);
    }
    // la que regía en una fecha: la última registrada hasta entonces. Lo anterior a la primera usa la primera (los
    // precios de arranque se registraron al crear la base, después de lo que ya había pasado). Sin fecha, la de hoy
    function fila(concepto, fecha = null) {
        const mias = porConcepto.get(concepto);
        if (!mias) return null;
        const hasta = fecha === null || fecha === undefined ? Infinity : new Date(fecha).getTime();
        if (Number.isNaN(hasta)) return mias[mias.length - 1];
        let vale = mias[0];
        for (const f of mias) if (f.registrada.getTime() <= hasta) vale = f;
        return vale;
    }
    const en = (fecha = null) => Object.fromEntries([...porConcepto.keys()].map((c) => [c, fila(c, fecha).valor]));
    return { filas, fila, en, conceptos: [...porConcepto.keys()] };
}

// Cómo se puede llamar a una cifra según los precios que usó: no se dice «supuestos» si ya no lo son
function comoSonLosPrecios(lista) {
    const supuestos = lista.filter((x) => x.calidad_dato === 'SUPUESTA').length;
    return !supuestos ? 'con los precios del negocio' : supuestos === lista.length ? 'con precios supuestos' : 'con precios en parte supuestos';
}

module.exports = { historiaDeTarifas, comoSonLosPrecios };
