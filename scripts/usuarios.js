// Pone la contraseña de los usuarios de PRUEBA del MES (jq, op, ca, mt, co). La escribes tú; no se ve ni se guarda:
// solo queda su resumen en config/usuarios.local.json, que no va a git.
//   node scripts/usuarios.js
'use strict';
const fs = require('fs');
const path = require('path');
const { crear, RUTA, MINIMO } = require('../src/acceso');

// Lee del teclado sin mostrar nada
function leerOculto(pregunta, entrada = process.stdin, salida = process.stdout) {
    return new Promise((ok, no) => {
        if (!entrada.isTTY) return no(new Error('hay que escribir la contraseña en una ventana de comandos'));
        let texto = '';
        salida.write(pregunta);
        entrada.setRawMode(true);
        entrada.resume();
        entrada.setEncoding('utf8');
        const terminar = (f, x) => { entrada.removeListener('data', alLlegar); entrada.setRawMode(false); entrada.pause(); salida.write('\n'); f(x); };
        function alLlegar(trozo) {
            for (const c of String(trozo)) {
                if (c === '\r' || c === '\n') return terminar(ok, texto);
                if (c === '\u0003') return terminar(no, new Error('cancelado'));
                if (c === '\u0008' || c === '\u007f') texto = texto.slice(0, -1);
                else if (c >= ' ') texto += c;
            }
        }
        entrada.on('data', alLlegar);
    });
}

function guardar(usuarios, clave, ruta = RUTA) {
    if (typeof clave !== 'string' || clave.length < MINIMO) throw new Error(`la contraseña debe tener al menos ${MINIMO} caracteres`);
    fs.mkdirSync(path.dirname(ruta), { recursive: true });
    fs.writeFileSync(ruta, JSON.stringify({ usuarios: usuarios.map((usuario) => ({ usuario, ...crear(clave) })) }, null, 2) + '\n');
}

async function pedirYGuardar() {
    const { conectar } = require('../src/conexion');
    const pool = await conectar('pruebas');
    let usuarios;
    try {
        usuarios = (await pool.query(`SELECT usuario FROM mes.persona WHERE activo AND usuario LIKE '%.prueba' ORDER BY usuario`)).rows.map((r) => r.usuario);
    } finally { await pool.end(); }
    console.log('Usuarios de la base de PRUEBAS:', usuarios.join(', '));
    console.log(`Escoge UNA contraseña para todos (mínimo ${MINIMO} caracteres). Es solo para probar: no uses una que ya tengas en otro sitio.`);
    for (; ;) {
        const una = await leerOculto('Contraseña: ');
        if (una.length < MINIMO) { console.log(`Muy corta: al menos ${MINIMO} caracteres.`); continue; }
        if (await leerOculto('Repítela:   ') !== una) { console.log('No coinciden. Otra vez.'); continue; }
        guardar(usuarios, una);
        console.log('Listo. Quedó en config/usuarios.local.json (solo el resumen).');
        return;
    }
}

if (require.main === module) pedirYGuardar().catch((e) => { console.error('No se completó:', e.message); process.exit(1); });

module.exports = { leerOculto, guardar, pedirYGuardar };
