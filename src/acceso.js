// Ingreso al MES. Las contraseñas no se guardan: solo su resumen (scrypt con sal) en config/usuarios.local.json,
// que no va a git. QUIÉN es cada usuario y QUÉ ROL tiene lo dice la base de datos, no ese archivo.
// La sesión va atada a la conexión del navegador, cuyo identificador lo pone el servidor.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');

const RUTA = path.join(__dirname, '..', 'config', 'usuarios.local.json');
const MINIMO = 8;

const resumen = (clave, sal) => crypto.scryptSync(String(clave), Buffer.from(sal, 'hex'), 32).toString('hex');
const crear = (clave) => {
    const sal = crypto.randomBytes(16).toString('hex');
    return { sal, hash: resumen(clave, sal) };
};

function leerUsuarios(ruta) {
    try {
        const d = JSON.parse(fs.readFileSync(ruta, 'utf8').replace(/^﻿/, ''));
        return Array.isArray(d.usuarios) ? d.usuarios.filter((u) => u && typeof u.usuario === 'string'
            && /^[0-9a-f]{32}$/.test(u.sal) && /^[0-9a-f]{64}$/.test(u.hash)) : [];
    } catch {
        return [];                       // sin archivo o ilegible: nadie entra (ante la duda, cerrado)
    }
}

// Tarda lo mismo exista o no el usuario
function claveCorrecta(ruta, usuario, clave) {
    const u = leerUsuarios(ruta).find((x) => x.usuario === usuario);
    const esperado = Buffer.from(u ? u.hash : '0'.repeat(64), 'hex');
    const dado = Buffer.from(resumen(String(clave).slice(0, 128), u ? u.sal : '0'.repeat(32)), 'hex');
    return crypto.timingSafeEqual(esperado, dado) && !!u;
}

function crearSesiones({ ruta = RUTA, buscarPersona, inactividadMin = 30, intentos = 5, bloqueoS = 60, reloj = Date.now }) {
    const abiertas = new Map();          // conexión → sesión
    const fallos = new Map();            // usuario → { veces, hasta }
    return {
        // Devuelve { sesion } o { error }
        async entrar(conexion, usuarioEscrito, clave) {
            abiertas.delete(conexion);
            const usuario = String(usuarioEscrito || '').trim().toLowerCase().slice(0, 40);
            const existe = leerUsuarios(ruta).some((u) => u.usuario === usuario);
            const k = existe ? usuario : '(otros)';
            const f = fallos.get(k) || { veces: 0, hasta: 0 };
            if (reloj() < f.hasta) return { error: `Demasiados intentos fallidos: espera ${Math.ceil((f.hasta - reloj()) / 1000)} s` };
            const persona = usuario && typeof clave === 'string' && claveCorrecta(ruta, usuario, clave) ? await buscarPersona(usuario) : null;
            if (!persona) {
                f.veces++;
                if (f.veces >= intentos) { f.hasta = reloj() + bloqueoS * 1000; f.veces = 0; }
                fallos.set(k, f);
                return { error: 'Usuario o contraseña incorrectos' };
            }
            fallos.delete(k);
            const sesion = { persona: persona.id, usuario, nombre: persona.nombre, roles: persona.roles, ultima: reloj() };
            abiertas.set(conexion, sesion);
            return { sesion };
        },
        // La sesión de esa conexión, o null. Vence por inactividad. `tocar: false` no cuenta como actividad: es para
        // el refresco automático de la pantalla, que si no mantendría abierta una sesión abandonada.
        de(conexion, { tocar = true } = {}) {
            const s = abiertas.get(conexion);
            if (!s) return null;
            if (reloj() - s.ultima > inactividadMin * 60000) { abiertas.delete(conexion); return null; }
            if (tocar) s.ultima = reloj();
            return s;
        },
        salir(conexion) { abiertas.delete(conexion); }
    };
}

module.exports = { crearSesiones, crear, leerUsuarios, RUTA, MINIMO };
