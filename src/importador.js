// Recibir un registro del SCADA sin duplicarlo.
//   nuevo      → se guarda
//   repetido   → ya se había guardado ese mismo contenido: no cambia nada (aunque sea una copia vieja)
//   corregido  → mismo id con contenido distinto: se guarda como revisión nueva y la anterior se conserva
//   rechazado  → no es un registro válido: no se guarda
//   error      → no se pudo guardar
// Regla D-01: el acuse al SCADA se devuelve SOLO si el registro de turno quedó guardado.
'use strict';
const { leerRegistro } = require('./registros');

// opciones.simulado: obligatorio decirlo. El SCADA no marca los datos de su simulador (N-03).
async function importar(almacen, texto, opciones) {
    if (!opciones || typeof opciones.simulado !== 'boolean') throw new Error('hay que decir si los datos son simulados');
    const leido = leerRegistro(texto);
    if (!leido.ok) return { estado: 'rechazado', motivos: leido.motivos, acuse: null };
    const { tipo, id, huella, registro } = leido;
    const acuse = tipo === 'registro_turno' ? { id } : null;
    try {
        const previas = await almacen.revisiones(tipo, id);
        if (previas.some((p) => p.huella === huella)) return { estado: 'repetido', tipo, id, acuse };
        const guardado = await almacen.guardar({ tipo, id, huella, registro, simulado: opciones.simulado, fuente: opciones.fuente || null });
        if (guardado === false) return { estado: 'repetido', tipo, id, acuse };   // llegó a la vez por otro lado y ya quedó
        return { estado: previas.length ? 'corregido' : 'nuevo', tipo, id, acuse };
    } catch (e) {
        return { estado: 'error', tipo, id, motivos: [e.message], acuse: null };
    }
}

module.exports = { importar };
