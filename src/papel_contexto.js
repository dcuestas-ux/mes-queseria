// Mientras se pasa una hoja de papel, «hay una hoja en curso» para esa anotación y para ninguna otra: lo sabe todo lo
// que se llame desde ahí, sin pasarlo de función en función. Dos personas a la vez no se mezclan.
'use strict';
const { AsyncLocalStorage } = require('async_hooks');

const almacen = new AsyncLocalStorage();

// hoja: { id, persona, accion }
const conHoja = (hoja, f) => almacen.run(hoja, f);
const hojaEnCurso = () => almacen.getStore() || null;

module.exports = { conHoja, hojaEnCurso };
