// Saber QUÉ MES está abierto, para no mostrar sin querer uno anterior a los últimos cambios. El MES carga su código al
// arrancar: si se deja abierto, sigue siendo el de ese momento aunque los archivos cambien.
'use strict';
const fs = require('fs');
const path = require('path');
const crypto = require('crypto');
const { spawnSync } = require('child_process');

// lo que el MES carga al arrancar
const CARPETAS = ['src', 'tools', 'db/migraciones'];
const SUELTOS = ['node-red/settings.js'];

function huellaDelCodigo(raiz) {
    const archivos = [...SUELTOS];
    const recorrer = (rel) => {
        for (const e of fs.readdirSync(path.join(raiz, rel), { withFileTypes: true })) {
            const hijo = `${rel}/${e.name}`;
            if (e.isDirectory()) recorrer(hijo); else if (/\.(js|vue|sql)$/.test(e.name)) archivos.push(hijo);
        }
    };
    for (const c of CARPETAS) recorrer(c);
    const h = crypto.createHash('sha256');
    for (const f of archivos.sort()) h.update(f + '\0' + fs.readFileSync(path.join(raiz, f), 'utf8').replace(/\r\n/g, '\n') + '\0');
    return h.digest('hex');
}

// La nota que deja un MES al abrirse: una por puerto
const rutaMarca = (carpeta, puerto) => path.join(carpeta, `.mes-en-marcha-${puerto}.json`);
const leerMarca = (carpeta, puerto) => { try { return JSON.parse(fs.readFileSync(rutaMarca(carpeta, puerto), 'utf8')); } catch { return null; } };
const escribirMarca = (carpeta, puerto, marca) => fs.writeFileSync(rutaMarca(carpeta, puerto), JSON.stringify(marca));
const borrarMarca = (carpeta, puerto, pid) => {
    const m = leerMarca(carpeta, puerto);
    if (m && m.pid === pid) fs.rmSync(rutaMarca(carpeta, puerto), { force: true });
};

// Qué programa tiene el puerto: { pid, comando, desde } o null
function queEscucha(puerto) {
    const orden = `$p = (Get-NetTCPConnection -LocalPort ${Number(puerto)} -State Listen -ErrorAction SilentlyContinue | Select-Object -First 1).OwningProcess
        if ($p) { $x = Get-CimInstance Win32_Process -Filter "ProcessId=$p"; @{ pid = [int]$p; comando = $x.CommandLine; desde = $x.CreationDate.ToString('o') } | ConvertTo-Json -Compress }`;
    const r = spawnSync('powershell.exe', ['-NoProfile', '-NonInteractive', '-Command', orden], { encoding: 'utf8', timeout: 20000 });
    try { return JSON.parse(r.stdout.trim()); } catch { return null; }
}

const igualar = (t) => String(t || '').replace(/\//g, '\\').toLowerCase();

/* 'al-dia': es este MES con el código de ahora. 'anterior': es este MES, pero de antes de algún cambio (o de antes de
   que dejara nota). 'otro': otro programa, que NUNCA se toca (por ejemplo, el SCADA). */
function identificar(quien, marca, huella, raiz) {
    if (!quien || !igualar(quien.comando).includes(igualar(path.join(raiz, 'node-red', 'settings.js')))) return 'otro';
    return marca && marca.pid === quien.pid && marca.huella === huella ? 'al-dia' : 'anterior';
}

module.exports = { huellaDelCodigo, rutaMarca, leerMarca, escribirMarca, borrarMarca, queEscucha, identificar };
