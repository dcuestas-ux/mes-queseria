// Convierte un documento HTML en PDF con el navegador del equipo (Edge o Chrome, sin ventana), igual que el SCADA hace
// con su reporte de turno. Trabaja en una carpeta temporal con su propio perfil (no choca con el navegador abierto) y
// la borra al terminar. El documento que se le pasa no lleva scripts ni pide nada de fuera.
'use strict';
const fs = require('fs');
const os = require('os');
const path = require('path');
const { execFile } = require('child_process');
const { pathToFileURL } = require('url');

function navegador(env = process.env) {
    const raices = [env['ProgramFiles(x86)'], env.ProgramFiles, env.LOCALAPPDATA].filter(Boolean);
    const candidatos = raices.flatMap((r) => [path.join(r, 'Microsoft', 'Edge', 'Application', 'msedge.exe'), path.join(r, 'Google', 'Chrome', 'Application', 'chrome.exe')]);
    return candidatos.find((x) => { try { return fs.existsSync(x); } catch { return false; } }) || null;
}

// Devuelve el PDF (Buffer). Lanza un error con un mensaje que se le puede mostrar a la persona
function htmlAPdf(html, { programa = navegador(), esperaMs = 60000 } = {}) {
    return new Promise((ok, mal) => {
        if (!programa) return mal(new Error('en este computador no hay Edge ni Chrome para armar el PDF'));
        let carpeta;
        const limpiar = () => { try { fs.rmSync(carpeta, { recursive: true, force: true, maxRetries: 5, retryDelay: 300 }); } catch { /* el sistema lo limpia */ } };
        try {
            carpeta = fs.mkdtempSync(path.join(os.tmpdir(), 'mes-pdf-'));
            fs.writeFileSync(path.join(carpeta, 'documento.html'), html, 'utf8');
        } catch (e) { if (carpeta) limpiar(); return mal(new Error('no se pudo preparar el documento: ' + e.message)); }
        const salida = path.join(carpeta, 'documento.pdf');
        const args = ['--headless=new', '--disable-gpu', '--no-first-run', '--disable-extensions', '--user-data-dir=' + path.join(carpeta, 'perfil'),
            '--no-pdf-header-footer', '--print-to-pdf=' + salida, pathToFileURL(path.join(carpeta, 'documento.html')).href];
        return execFile(programa, args, { timeout: esperaMs, windowsHide: true }, () => {
            let pdf = null;
            try { pdf = fs.readFileSync(salida); } catch { /* no se produjo */ }
            limpiar();
            if (pdf && pdf.length > 1000 && pdf.subarray(0, 5).toString() === '%PDF-') ok(pdf);
            else mal(new Error('el navegador no alcanzó a armar el PDF: inténtalo otra vez'));
        });
    });
}

module.exports = { htmlAPdf, navegador };
