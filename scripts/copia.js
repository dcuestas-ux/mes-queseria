// Copia del MES, con un comando.
//   node scripts/copia.js                          saca la copia y la prueba restaurándola aparte
//   node scripts/copia.js probar [carpeta]         prueba la última copia (o la que se diga)
//   node scripts/copia.js restaurar <carpeta> <pruebas|real>
//                                                  la pone en el lugar de la base actual, que no se borra
// Las copias quedan en MES_copias, en la carpeta del usuario de Windows (o en la que diga MES_COPIAS).
'use strict';
const copia = require('../src/copia');

const fecha = (iso) => new Date(iso).toLocaleString('es-CO', { timeZone: 'America/Bogota' });
const NOMBRE = { pruebas: 'base de pruebas', real: 'base real' };

async function probarYDecir(carpeta) {
    console.log('Probando la copia: se restaura en un PostgreSQL temporal, aparte del tuyo…');
    const r = await copia.probar(carpeta);
    for (const [entorno, x] of Object.entries(r.bases)) {
        console.log(`  ${NOMBRE[entorno]}: versión ${x.version}, ${x.tablas} tablas, ${x.filas} filas restauradas. ${x.diferencias.length ? 'NO COINCIDE' : 'Coincide con lo copiado.'}`);
        for (const d of x.diferencias) console.log('    - ' + d);
    }
    if (!r.bien) throw new copia.FalloCopia('La copia NO sirve: no la des por buena');
    console.log('La copia sirve: se pudo restaurar completa.');
}

async function principal([orden = 'copiar', a, b]) {
    if (orden === 'copiar') {
        console.log('Copiando las bases del MES…');
        const r = await copia.copiar();
        for (const [entorno, x] of Object.entries(r.manifiesto.bases)) console.log(`  ${NOMBRE[entorno]} (${x.base}): ${Math.ceil(x.bytes / 1024)} KB`);
        console.log('Quedó en:', r.carpeta);
        await probarYDecir(r.carpeta);
        console.log('Esta copia está en el mismo computador: pasa una a otro sitio (una memoria o un disco) cada semana.');
        console.log('Lleva todos los datos del MES: guárdala como guardas el MES. Las copias viejas no se borran solas.');
        return;
    }
    if (orden === 'probar') {
        const carpeta = a || copia.ultimaCopia();
        if (!carpeta) throw new copia.FalloCopia(`No hay ninguna copia en ${copia.CARPETA}`);
        console.log('Copia:', carpeta, '· sacada el', fecha(copia.abrir(carpeta).creada));
        return probarYDecir(carpeta);
    }
    if (orden === 'restaurar') {
        if (!a || !['pruebas', 'real'].includes(b)) throw new copia.FalloCopia('Se usa así: node scripts/copia.js restaurar <carpeta de la copia> <pruebas|real>');
        const creada = copia.abrir(a).creada;
        await probarYDecir(a);
        console.log('');
        console.log(`Vas a poner la ${NOMBRE[b]} como estaba el ${fecha(creada)}. Lo que se haya anotado después NO estará en ella.`);
        console.log('La base de ahora no se borra: queda guardada con otro nombre. Cierra el MES antes de seguir.');
        console.log('Escribe la clave del usuario "postgres" (no se ve y no se guarda). Para no seguir, déjala vacía.');
        const { leerOculto } = require('./usuarios');
        const claveAdmin = await leerOculto('Clave: ');
        if (!claveAdmin) { console.log('No se cambió nada.'); return; }
        const r = await copia.restaurar(a, b, { claveAdmin });
        console.log(`Listo: ${r.base} quedó como en la copia (versión ${r.version}, ${r.filas} filas).`);
        if (r.anterior) console.log(`La base que había quedó guardada como ${r.anterior}.`);
        console.log('Si la copia es de una versión anterior del MES, corre «Crear la base del MES.cmd» antes de abrirlo.');
        return;
    }
    throw new copia.FalloCopia('No conozco esa orden: copiar, probar o restaurar');
}

principal(process.argv.slice(2)).catch((e) => {
    console.error('No se completó:', e.message);
    process.exit(1);
});
