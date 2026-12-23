// Almacén en memoria. Guarda cada mensaje tal como llegó y NUNCA borra: una corrección es una revisión nueva.
// El almacén de PostgreSQL tendrá esta misma interfaz (por eso las funciones son asíncronas).
'use strict';

function crearAlmacen() {
    const mensajes = new Map();   // "tipo|id" → [revisiones, de la más antigua a la más nueva]
    const clave = (tipo, id) => `${tipo}|${id}`;
    return {
        async revisiones(tipo, id) {
            return (mensajes.get(clave(tipo, id)) || []).slice();
        },
        async guardar(revision) {
            const k = clave(revision.tipo, revision.id);
            mensajes.set(k, [...(mensajes.get(k) || []), Object.freeze({ ...revision })]);
        },
        // La revisión vigente de cada mensaje, en un orden estable
        async vigentes() {
            return [...mensajes.keys()].sort().map((k) => {
                const r = mensajes.get(k);
                return { ...r[r.length - 1], numero_revisiones: r.length };
            });
        }
    };
}

module.exports = { crearAlmacen };
