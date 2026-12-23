// El usuario y la clave con que el MES entra al broker, cuando el broker deja de aceptar a cualquiera.
// Viven en config/mqtt.local.json (fuera de Git) y solo los usa el MES: no van al flujo, a la pantalla ni a los
// registros. MES_MQTT_CLAVES dice otra ruta, o «no» para entrar sin usuario (lo usan las demostraciones).
'use strict';
const fs = require('fs');
const path = require('path');

const RUTA = path.join(__dirname, '..', 'config', 'mqtt.local.json');
const rutaDe = (env = process.env) => (env.MES_MQTT_CLAVES === undefined || env.MES_MQTT_CLAVES === '' ? RUTA : env.MES_MQTT_CLAVES);
const bien = (x) => typeof x === 'string' && x.length > 0 && x.length <= 200 && !/[\u0000-\u001f]/.test(x);

// null: no hay claves (se entra sin usuario) · { mal: motivo } · { usuario, clave }
function leer(ruta = rutaDe()) {
    if (String(ruta).toLowerCase() === 'no') return null;
    let texto;
    try { texto = fs.readFileSync(ruta, 'utf8'); }
    catch (e) { return e.code === 'ENOENT' ? null : { mal: 'no se pudo leer el archivo' }; }
    let x;
    try { x = JSON.parse(texto.replace(/^﻿/, '')); }
    catch { return { mal: 'el archivo no está bien escrito' }; }                 // sin el detalle: podría mostrar la clave
    if (!x || !bien(x.usuario) || !bien(x.clave)) return { mal: 'faltan el usuario o la clave' };
    return { usuario: x.usuario, clave: x.clave };
}

function guardar(usuario, clave, ruta = rutaDe()) {
    if (!bien(usuario) || !bien(clave)) throw new Error('el usuario y la clave no pueden estar vacíos');
    fs.mkdirSync(path.dirname(ruta), { recursive: true });
    fs.writeFileSync(ruta, JSON.stringify({ usuario, clave }, null, 2) + '\n', { mode: 0o600 });
}

function borrar(ruta = rutaDe()) {
    try { fs.unlinkSync(ruta); return true; }
    catch (e) { if (e.code === 'ENOENT') return false; throw e; }
}

module.exports = { leer, guardar, borrar, rutaDe, RUTA };
