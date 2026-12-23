// Guarda (o quita) el usuario y la clave con que el MES entra al broker del SCADA. La clave se escribe en esta ventana:
// no se muestra y no se la mandes a nadie por chat. Se usa solo cuando el SCADA activa las claves de su broker.
'use strict';
const claves = require('../src/claves_broker');
const { leerOculto } = require('./usuarios');

const preguntar = (texto) => new Promise((ok) => {
    const rl = require('readline').createInterface({ input: process.stdin, output: process.stdout });
    rl.question(texto, (r) => { rl.close(); ok(r.trim()); });
});

(async () => {
    const hay = claves.leer();
    console.log('Clave del broker para el MES.\n');
    console.log(!hay ? 'Hoy el MES entra al broker SIN usuario.' : hay.mal ? `Hay un archivo de claves, pero ${hay.mal}.` : `Hoy el MES entra con el usuario «${hay.usuario}».`);
    console.log('\n  1  Poner o cambiar la clave\n  2  Quitarla (volver a entrar sin usuario)\n  Enter  Salir sin cambiar nada\n');
    const opcion = await preguntar('Escoge: ');
    if (opcion === '2') {
        console.log(claves.borrar() ? 'Quitada. Cierra el MES y vuelve a abrirlo.' : 'No había ninguna guardada.');
        return;
    }
    if (opcion !== '1') { console.log('No se cambió nada.'); return; }
    const usuario = (await preguntar('Usuario (Enter = mes): ')) || 'mes';
    console.log('La clave es la del usuario «mes» que entrega quien activa las claves en el SCADA.');
    const una = await leerOculto('Clave: ');
    if (!una) { console.log('No se escribió ninguna clave. No se cambió nada.'); return; }
    if (await leerOculto('Repítela: ') !== una) { console.log('No coinciden. No se cambió nada.'); return; }
    claves.guardar(usuario, una);
    console.log('Guardada en config\\mqtt.local.json (no la compartas). Cierra el MES y vuelve a abrirlo.');
})().catch((e) => { console.log('No se pudo: ' + e.message); process.exitCode = 1; });
