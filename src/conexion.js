// Conexión del MES con PostgreSQL. La clave está en config/mes.local.json (lo escribe db/crear_bases.ps1; no va a git).
'use strict';
const fs = require('fs');
const path = require('path');
const { Pool } = require('pg');

const CONFIG = path.join(__dirname, '..', 'config', 'mes.local.json');
// Versión de la base que necesita este código: la mayor de db/migraciones (1 es db/esquema.sql)
const VERSION = Math.max(1, ...fs.readdirSync(path.join(__dirname, '..', 'db', 'migraciones'))
    .filter((f) => f.endsWith('.sql')).map((f) => parseInt(f, 10)));

// entorno: 'pruebas' o 'real'. Hay que decirlo siempre: no hay uno por defecto.
async function conectar(entorno, rutaConfig = CONFIG) {
    if (entorno !== 'pruebas' && entorno !== 'real') throw new Error('hay que decir a qué base entrar: pruebas o real');
    let c;
    try {
        c = JSON.parse(fs.readFileSync(rutaConfig, 'utf8').replace(/^﻿/, ''));
    } catch {
        throw new Error('no puedo leer config/mes.local.json: primero hay que correr «Crear la base del MES.cmd»');
    }
    const pool = new Pool({
        host: c.host, port: c.puerto, user: c.usuario, password: c.clave, database: c.bases[entorno],
        application_name: 'mes', max: 4, connectionTimeoutMillis: 5000, statement_timeout: 15000
    });
    pool.on('error', () => { });      // si la base se cae, las conexiones en reposo no deben tumbar el programa
    try {
        const r = await pool.query('SELECT nombre FROM mes.entorno');
        const dice = r.rows[0] && r.rows[0].nombre;
        if (dice !== entorno) throw new Error(`pedí la base de «${entorno}» y la que respondió dice ser «${dice}»`);
        const v = (await pool.query('SELECT max(version) AS v FROM mes.esquema_version')).rows[0].v;
        if (v < VERSION) throw new Error(`la base está en la versión ${v} y el MES necesita la ${VERSION}: corre «Crear la base del MES.cmd» (no borra nada)`);
    } catch (e) {
        await pool.end();
        throw e;
    }
    return pool;
}

module.exports = { conectar, CONFIG };
