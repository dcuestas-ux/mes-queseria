// Pruebas de la base de datos. Levantan un PostgreSQL TEMPORAL y aparte (carpeta temporal, puerto libre, solo este PC),
// corren sobre él el mismo programa que prepara las bases de verdad y al final lo borran.
// No usan tu PostgreSQL ni necesitan tu clave. Las claves de aquí son de usar y tirar.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const path = require('path');
const { spawnSync } = require('child_process');
const { levantar, pg, BIN, HAY_PG, SALTAR, RAIZ } = require('./pg_temporal');
const { sqlTinaPara, sqlComoTina, sqlSinReglaDelDetector } = require('./tina_de_prueba');
const { leerRegistro } = require('../src/registros');

let servidor, puerto, config, claveApp, primera;
const CLAVE_ADMIN = () => servidor.claveAdmin;
const preparar = () => servidor.preparar();

function sql(texto, { base = 'mes_pruebas', admin = false } = {}) {
    const r = pg('psql', ['-X', '-w', '-q', '-A', '-t', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', String(puerto),
        '-U', admin ? 'postgres' : 'mes_app', '-d', base, '-f', '-'],
    { input: texto, encoding: 'utf8', env: { ...process.env, PGPASSWORD: admin ? CLAVE_ADMIN() : claveApp, PGCLIENTENCODING: 'UTF8' } });
    return { ok: r.status === 0, salida: (r.stdout || '').trim(), error: r.stderr || '' };
}
const bien = (texto, o) => { const r = sql(texto, o); assert.ok(r.ok, `debía funcionar:\n${texto}\n${r.error}`); return r.salida; };
// Tiene que fallar Y por la razón esperada: un error de escritura en la prueba no cuenta como «protegido»
const falla = (texto, motivo, o) => {
    const r = sql(texto, o);
    assert.ok(!r.ok, `debía fallar:\n${texto}`);
    assert.match(r.error, motivo, texto);
};
const q = (x) => `'${String(x).replace(/'/g, "''")}'`;
const quien = (rol) => `(SELECT id FROM mes.persona WHERE usuario = '${rol.toLowerCase()}.prueba')`;
// un lote empacado lleva siempre vencimiento (sin él no se puede despachar)
const unidad = (id, tipo = 'LOTE_PRODUCTO', extra = {}) => {
    const vence = extra.vence || (tipo === 'LOTE_PRODUCTO' ? '2099-12-31' : null);
    return bien(`INSERT INTO mes.unidad (id, tipo, origen, vence) VALUES (${q(id)}, ${q(tipo)}, 'SIMULADO', ${vence ? q(vence) : 'NULL'});`);
};
const decidir = (u, estado, rol, motivo = 'prueba') =>
    `INSERT INTO mes.decision_calidad (unidad, estado, motivo, persona, automatica) VALUES (${q(u)}, ${q(estado)}, ${q(motivo)}, ${rol ? quien(rol) : 'NULL'}, ${!rol});`;
const despachar = (u) => `INSERT INTO mes.despacho (unidad, cliente, remision, persona, origen) VALUES (${q(u)}, 'Cliente de prueba', 'R-1', ${quien('OP')}, 'SIMULADO');`;
const une = (a, b) => bien(`INSERT INTO mes.genealogia (desde, hacia, origen) VALUES (${q(a)}, ${q(b)}, 'SIMULADO');`);
const disponer = (u, causa, destino, rol = 'CA') =>
    `INSERT INTO mes.disposicion (unidad, causa, destino, motivo, persona, origen) VALUES (${q(u)}, ${q(causa)}, ${q(destino)}, 'prueba', ${quien(rol)}, 'SIMULADO');`;

test.before(async () => {
    if (!HAY_PG) return;
    servidor = await levantar();
    ({ puerto, config } = servidor);
    primera = preparar();
    if (primera.status === 0) claveApp = JSON.parse(fs.readFileSync(config, 'utf8')).clave;
});

test.after(() => { if (servidor) servidor.borrar(); });

// la última actualización que hay: la base debe quedar en esa
const ULTIMA = Math.max(...require('fs').readdirSync(require('path').join(__dirname, '..', 'db', 'migraciones')).map((f) => parseInt(f, 10)));

test('el programa crea las dos bases y no muestra ninguna clave', { skip: SALTAR }, () => {
    assert.equal(primera.status, 0, primera.stdout + primera.stderr);
    const salida = primera.stdout + primera.stderr;
    assert.ok(!salida.includes(claveApp) && !salida.includes(CLAVE_ADMIN()), 'una clave salió en pantalla');
    assert.equal(bien('SELECT nombre FROM mes.entorno;'), 'pruebas');
    assert.equal(bien('SELECT nombre FROM mes.entorno;', { base: 'mes' }), 'real');
    assert.equal(bien('SELECT count(*) FROM mes.persona;'), '5');
    assert.equal(bien('SELECT count(*) FROM mes.persona;', { base: 'mes' }), '0');
});

test('correrlo otra vez no borra nada ni cambia la clave', { skip: SALTAR }, () => {
    bien(`INSERT INTO mes.material VALUES ('MARCA', 'se conserva', 'kg');`);
    const segunda = preparar();
    assert.equal(segunda.status, 0, segunda.stdout + segunda.stderr);
    assert.equal(JSON.parse(fs.readFileSync(config, 'utf8')).clave, claveApp);
    assert.equal(bien(`SELECT nombre FROM mes.material WHERE id = 'MARCA';`), 'se conserva');
});

test('con una clave de administrador equivocada se detiene y lo dice', { skip: SALTAR }, () => {
    const r = servidor.preparar('equivocada', path.join(servidor.tmp, 'otro.local.json'));
    assert.equal(r.status, 1);
    assert.match(r.stdout, /No se completo/);
    assert.ok(!fs.existsSync(path.join(servidor.tmp, 'otro.local.json')));
});

// Así lo va a correr una persona: sin variable de entorno, escribiendo la clave. Aquí se reemplaza solo el teclado.
test('el camino de escribir la clave funciona (con el teclado simulado)', { skip: SALTAR }, () => {
    const comilla = (x) => "'" + String(x).replace(/'/g, "''") + "'";
    const orden = 'function Read-Host { param($Prompt, [switch]$AsSecureString) if (-not $AsSecureString) { throw "la clave se pediria a la vista" }; ' +
        'ConvertTo-SecureString $env:TECLEADO -AsPlainText -Force }; ' +
        `& ${comilla(path.join(RAIZ, 'db', 'crear_bases.ps1'))} -Puerto ${puerto} -Bin ${comilla(BIN)} -Config ${comilla(config)}; exit $LASTEXITCODE`;
    const entorno = { ...process.env, TECLEADO: CLAVE_ADMIN() };
    delete entorno.MES_PG_ADMIN_CLAVE;
    const r = spawnSync('powershell.exe', ['-NoProfile', '-ExecutionPolicy', 'Bypass', '-Command', orden], { encoding: 'utf8', env: entorno, timeout: 120000 });
    assert.equal(r.status, 0, r.stdout + r.stderr);
    assert.match(r.stdout, /Escribe la clave/);
    assert.match(r.stdout, /Listo\./);
    assert.ok(!(r.stdout + r.stderr).includes(CLAVE_ADMIN()), 'la clave salió en pantalla');
});

test('arranca con la regla de peso decidida y con las recetas sin aprobar', { skip: SALTAR }, () => {
    assert.equal(bien(`SELECT rechazo_linea_g, promedio_lote_min_g, legal_t1_g, legal_t1_max_pct, legal_t2_g FROM mes.especificacion_peso WHERE producto = 'Q1';`), '495|500|485|2.5|470');
    assert.equal(bien(`SELECT count(*) FROM mes.receta WHERE estado <> 'borrador';`), '0');
});

test('los registros del SCADA entran una sola vez, aunque se importen dos veces', { skip: SALTAR }, () => {
    const base = path.join(RAIZ, 'datos_prueba', 'scada_simulado');
    const textos = fs.readdirSync(base).flatMap((d) => fs.readdirSync(path.join(base, d)).map((f) => fs.readFileSync(path.join(base, d, f), 'utf8')));
    const insertar = textos.map((t) => {
        const r = leerRegistro(t);
        assert.ok(r.ok);
        return `INSERT INTO mes.mensaje_scada (tipo, id, huella, contenido, simulado) VALUES (${q(r.tipo)}, ${q(r.id)}, ${q(r.huella)}, ${q(JSON.stringify(r.registro))}::jsonb, true) ON CONFLICT (tipo, id, huella) DO NOTHING;`;
    }).join('\n');
    bien(insertar);
    bien(insertar);
    assert.equal(bien('SELECT count(*) FROM mes.mensaje_scada;'), String(textos.length));
    assert.equal(bien(`SELECT sum((contenido->'produccion'->>'buenas')::int), sum((contenido->'produccion'->>'fallidas')::int) FROM mes.mensaje_vigente WHERE tipo = 'registro_turno' AND id LIKE 'TURNO-E16-20261123-%';`), '4025|254');
});

test('la base real no admite datos simulados', { skip: SALTAR }, () => {
    const mensaje = (sim) => `INSERT INTO mes.mensaje_scada (tipo, id, huella, contenido, simulado) VALUES ('registro_turno', 'T-1', '${'a'.repeat(64)}', '{"tipo":"registro_turno","id":"T-1"}', ${sim});`;
    falla(mensaje(true), /no admite datos simulados/, { base: 'mes' });
    bien(mensaje(false), { base: 'mes' });
    falla(`INSERT INTO mes.unidad (id, tipo, origen) VALUES ('U-SIM', 'PARTIDA', 'SIMULADO');`, /no admite datos simulados/, { base: 'mes' });
});

test('la historia no se cambia ni se borra, ni siquiera el administrador', { skip: SALTAR }, () => {
    falla(`UPDATE mes.mensaje_scada SET simulado = false;`, /permission denied|permiso denegado/);
    falla(`DELETE FROM mes.decision_calidad;`, /permission denied|permiso denegado/);
    falla(`UPDATE mes.tarifa SET valor = 1;`, /permission denied|permiso denegado/);
    falla(`DELETE FROM mes.mensaje_scada;`, /no se modifica ni se borra/, { admin: true });
    falla(`TRUNCATE mes.mensaje_scada;`, /no se modifica ni se borra/, { admin: true });
});

test('la aplicación no puede darse permisos ni cambiar las reglas', { skip: SALTAR }, () => {
    const no = /permission denied|permiso denegado|must be owner|debe ser dueño/;
    falla(`INSERT INTO mes.persona_rol SELECT id, 'CA' FROM mes.persona WHERE usuario = 'op.prueba';`, no);
    falla(`INSERT INTO mes.destino_permitido VALUES ('DEVUELTO', 'REPROCESO');`, no);
    falla(`UPDATE mes.especificacion_peso SET rechazo_linea_g = 400;`, no);
    falla(`UPDATE mes.entorno SET nombre = 'pruebas';`, no, { base: 'mes' });
    falla(`ALTER TABLE mes.despacho DISABLE TRIGGER regla;`, no);
});

test('solo Calidad libera, con motivo; el MES solo retiene o deja pendiente', { skip: SALTAR }, () => {
    bien(sqlSinReglaDelDetector, { admin: true });            // desde aquí se prueban otras reglas (ver tina_de_prueba.js)
    unidad('L-1');
    bien(sqlTinaPara('L-1'), { admin: true });
    bien(decidir('L-1', 'PENDIENTE', null));
    falla(decidir('L-1', 'LIBERADO', 'OP'), /Solo Calidad/);
    falla(decidir('L-1', 'LIBERADO', null), /solo puede retener/);
    falla(decidir('L-1', 'LIBERADO', 'CA', '   '), /necesita un motivo/);
    bien(decidir('L-1', 'LIBERADO', 'CA'));
    assert.equal(bien(`SELECT estado FROM mes.estado_calidad WHERE unidad = 'L-1';`), 'LIBERADO');
});

test('una retención no se levanta sola, y lo destruido no revive', { skip: SALTAR }, () => {
    unidad('L-2');
    bien(decidir('L-2', 'RETENIDO', 'OP'));
    falla(decidir('L-2', 'PENDIENTE', null), /no puede volver a pendiente/);
    bien(decidir('L-2', 'DESTRUIDO', 'CA'));
    falla(decidir('L-2', 'LIBERADO', 'CA'), /ya está destruido/);
});

test('no se despacha sin liberar, ni retenido, ni vencido', { skip: SALTAR }, () => {
    unidad('L-3');
    bien(sqlTinaPara('L-3'), { admin: true });
    falla(despachar('L-3'), /no lo ha liberado/);
    bien(decidir('L-3', 'PENDIENTE', null));
    falla(despachar('L-3'), /no lo ha liberado/);
    bien(decidir('L-3', 'LIBERADO', 'CA'));
    bien(despachar('L-3'));
    bien(decidir('L-3', 'RETENIDO', 'CA', 'queja posterior'));
    falla(despachar('L-3'), /no lo ha liberado/);
    unidad('L-VIEJO', 'LOTE_PRODUCTO', { vence: '2020-01-01' });
    bien(sqlTinaPara('L-VIEJO'), { admin: true });
    bien(decidir('L-VIEJO', 'LIBERADO', 'CA'));
    falla(despachar('L-VIEJO'), /vencido/);
});

test('genealogía: del queso a la leche y al revés; si la leche se retiene, el queso no sale', { skip: SALTAR }, () => {
    unidad('LECHE-1', 'PARTIDA');
    unidad('TINA-1', 'LOTE_MATERIAL');
    bien(sqlComoTina('TINA-1'), { admin: true });
    unidad('PACK-1');
    une('LECHE-1', 'TINA-1');
    une('TINA-1', 'PACK-1');
    assert.equal(bien(`SELECT string_agg(unidad, ',' ORDER BY unidad) FROM mes.atras('PACK-1');`), 'LECHE-1,TINA-1');
    assert.equal(bien(`SELECT string_agg(unidad, ',' ORDER BY unidad) FROM mes.adelante('LECHE-1');`), 'PACK-1,TINA-1');
    bien(decidir('PACK-1', 'LIBERADO', 'CA'));
    bien(decidir('LECHE-1', 'RETENIDO', null, 'pasteurización'));
    falla(despachar('PACK-1'), /LECHE-1 está retenido/);
    assert.equal(bien(`SELECT desde, hacia, porque FROM mes.consumo_no_permitido WHERE desde = 'LECHE-1';`), 'LECHE-1|TINA-1|está retenido');
});

test('una genealogía con un ciclo no deja la consulta dando vueltas', { skip: SALTAR }, () => {
    unidad('C-A', 'LOTE_MATERIAL');
    unidad('C-B', 'LOTE_MATERIAL');
    une('C-A', 'C-B');
    une('C-B', 'C-A');
    assert.equal(bien(`SELECT string_agg(unidad, ',') FROM mes.atras('C-A');`), 'C-B');
});

test('cada causa admite solo sus destinos; lo devuelto o vencido nunca se reprocesa', { skip: SALTAR }, () => {
    unidad('R-1');
    const noPermitido = /foreign key|llave foránea|clave foránea/;
    for (const [causa, destino] of [['DEVUELTO', 'REPROCESO'], ['VENCIDO', 'REPROCESO'], ['METAL', 'REPROCESO'], ['METAL', 'OTRO_CANAL'],
        ['PASTEURIZACION', 'REPROCESO'], ['PEDIDO_OPERADOR', 'REPROCESO']]) {
        falla(disponer('R-1', causa, destino), noPermitido);
    }
    falla(disponer('R-1', 'BAJO_PESO', 'REPROCESO', 'OP'), /Solo Calidad/);
    // un solo actuador (versión 4): lo rechazado por bajo peso va revuelto con lo de metal
    falla(disponer('R-1', 'BAJO_PESO', 'REPROCESO'), /mismo lado que las de metal/);
    falla(disponer('R-1', 'BAJO_PESO', 'OTRO_CANAL'), /mismo lado que las de metal/);
    bien(disponer('R-1', 'BAJO_PESO', 'DESTRUCCION'));
    bien(disponer('R-1', 'ESPECIFICACION', 'REPROCESO'));
});

// Los dos huecos que encontró la prueba en el navegador
test('lo destruido o retenido no vuelve a alimento, con ninguna causa', { skip: SALTAR }, () => {
    for (const [id, estado] of [['H-DEST', 'DESTRUIDO'], ['H-RET', 'RETENIDO']]) {
        unidad(id);
        bien(decidir(id, estado, 'CA'));
        falla(disponer(id, 'BAJO_PESO', 'REPROCESO'), /nada suyo puede volver a ser alimento/);
        falla(disponer(id, 'ESPECIFICACION', 'CONCESION'), /nada suyo puede volver a ser alimento/);
        bien(disponer(id, 'BAJO_PESO', 'DESTRUCCION'));
    }
});

test('a un lote devuelto o vencido no se le puede cambiar la causa para reprocesarlo', { skip: SALTAR }, () => {
    unidad('H-DEV');
    bien(`INSERT INTO mes.devolucion (unidad, causa, motivo, persona, origen) VALUES ('H-DEV', 'DEVUELTO', 'defecto', ${quien('CA')}, 'SIMULADO');`);
    falla(disponer('H-DEV', 'BAJO_PESO', 'REPROCESO'), /devuelto o está vencido/);
    unidad('H-DEV2');
    bien(disponer('H-DEV2', 'DEVUELTO', 'NO_ALIMENTO'));
    falla(disponer('H-DEV2', 'BAJO_PESO', 'OTRO_CANAL'), /devuelto o está vencido/);
    unidad('H-VEN', 'LOTE_PRODUCTO', { vence: '2020-01-01' });
    falla(disponer('H-VEN', 'BAJO_PESO', 'REPROCESO'), /devuelto o está vencido/);
});

test('una base que ya existía en la versión 1 se actualiza sin perder datos', { skip: SALTAR }, () => {
    // se arma una base como las que quedaron creadas antes de esta actualización
    const admin = { base: 'postgres', admin: true };
    bien('CREATE DATABASE antigua TEMPLATE template0;', admin);
    const aplicar = pg('psql', ['-X', '-w', '-q', '-v', 'ON_ERROR_STOP=1', '-h', '127.0.0.1', '-p', String(puerto), '-U', 'postgres', '-d', 'antigua',
        '--single-transaction', '-f', path.join(RAIZ, 'db', 'esquema.sql'), '-c', "INSERT INTO mes.entorno (nombre) VALUES ('pruebas');"],
    { encoding: 'utf8', env: { ...process.env, PGPASSWORD: CLAVE_ADMIN(), PGCLIENTENCODING: 'UTF8' } });
    assert.equal(aplicar.status, 0, aplicar.stderr);
    assert.equal(bien('SELECT max(version) FROM mes.esquema_version;', { base: 'antigua', admin: true }), '1');
    bien(`INSERT INTO mes.material VALUES ('DE-ANTES', 'dato que ya estaba', 'kg');`, { base: 'antigua', admin: true });
    // la antigua ocupa por un momento el lugar de la base de pruebas, y se corre el programa de siempre
    bien('ALTER DATABASE mes_pruebas RENAME TO guardada;', admin);
    bien('ALTER DATABASE antigua RENAME TO mes_pruebas;', admin);
    try {
        const r = preparar();
        assert.equal(r.status, 0, r.stdout + r.stderr);
        assert.match(r.stdout, /mes_pruebas actualizada a la version 2/);
        assert.match(r.stdout, /mes_pruebas actualizada a la version 3/);
        assert.match(r.stdout, /mes_pruebas actualizada a la version 4/);
        assert.match(r.stdout, /mes_pruebas actualizada a la version 5/);
        assert.match(r.stdout, /mes_pruebas actualizada a la version 6/);
        assert.match(r.stdout, /mes_pruebas actualizada a la version 7/);
        assert.match(r.stdout, /mes_pruebas actualizada a la version 8/);
        assert.match(r.stdout, /mes_pruebas actualizada a la version 9/);
        assert.match(r.stdout, /mes_pruebas actualizada a la version 10/);
        assert.match(r.stdout, /mes_pruebas actualizada a la version 11/);
        assert.match(r.stdout, /mes_pruebas actualizada a la version 12/);
        assert.match(r.stdout, /mes_pruebas actualizada a la version 13/);
        assert.match(r.stdout, /mes_pruebas actualizada a la version 14/);
        assert.match(r.stdout, /mes_pruebas actualizada a la version 15/);
        assert.match(r.stdout, /mes_pruebas actualizada a la version 16/);
        assert.match(r.stdout, /mes_pruebas actualizada a la version 17/);
        assert.match(r.stdout, /mes_pruebas actualizada a la version 18/);
        assert.match(r.stdout, new RegExp('mes_pruebas actualizada a la version ' + ULTIMA + '(?!\\d)'));
        assert.equal(bien('SELECT max(version) FROM mes.esquema_version;'), String(ULTIMA));
        // los once precios de arranque quedan con su respaldo, sin cambiarles el valor, y entra el de la crema
        assert.equal(bien('SELECT count(*) FROM mes.tarifa_respaldo;'), '11');
        assert.equal(bien(`SELECT count(*) FROM mes.tarifa_con_respaldo WHERE calidad_dato = 'SUPUESTA';`), '0');
        assert.equal(bien(`SELECT count(*) FROM mes.tarifa WHERE calidad_dato = 'SUPUESTA';`), '11', 'lo que se registró al principio sigue como estaba');
        assert.equal(bien(`SELECT nombre FROM mes.material WHERE id = 'DE-ANTES';`), 'dato que ya estaba');
        assert.doesNotMatch(preparar().stdout, /actualizada/);
    } finally {
        bien('ALTER DATABASE mes_pruebas RENAME TO antigua;', admin);
        bien('ALTER DATABASE guardada RENAME TO mes_pruebas;', admin);
    }
});

test('lo devuelto que alguien reutiliza queda a la vista y bloquea lo que salga de ahí', { skip: SALTAR }, () => {
    unidad('DEV-1');
    unidad('NUEVO-1');
    bien(sqlTinaPara('NUEVO-1'), { admin: true });
    bien(`INSERT INTO mes.devolucion (unidad, causa, motivo, persona, origen) VALUES ('DEV-1', 'DEVUELTO', 'defecto', ${quien('CA')}, 'SIMULADO');`);
    une('DEV-1', 'NUEVO-1');
    bien(decidir('NUEVO-1', 'LIBERADO', 'CA'));
    falla(despachar('NUEVO-1'), /DEV-1 fue devuelto/);
});

test('recetas: solo Calidad aprueba, una aprobada no cambia y sin aprobar no se libera la orden', { skip: SALTAR }, () => {
    const orden = (id) => `INSERT INTO mes.orden (id, producto, receta, receta_version, estado) VALUES (${q(id)}, 'Q1', 'RM-Q1', 3, 'LIBERADA');`;
    falla(orden('OP-X'), /receta no está aprobada/);
    const aprobar = (rol) => `UPDATE mes.receta SET estado = 'aprobada', aprobada_por = ${quien(rol)}, aprobada_en = now() WHERE id = 'RM-Q1' AND version = 3;`;
    falla(aprobar('OP'), /Solo Calidad aprueba/);
    bien(aprobar('CA'));
    bien(orden('OP-X'));
    falla(`UPDATE mes.receta SET litros_por_lote = 1 WHERE id = 'RM-Q1';`, /versión nueva/);
    falla(`INSERT INTO mes.receta_fase VALUES ('RM-Q1', 3, 1, 'fase nueva', 5);`, /no se cambian/);
});

test('ninguna orden queda HECHA solo porque el SCADA la aceptó', { skip: SALTAR }, () => {
    bien(`INSERT INTO mes.envio (id, tipo, topico, cuerpo) VALUES ('ENV-1', 'SOLICITUD', 'apm/mes/solicitud', '{"accion":"PARO"}');`);
    const res = (estado, fuente) => `INSERT INTO mes.envio_resultado (envio, estado, fuente) VALUES ('ENV-1', '${estado}', '${fuente}');`;
    bien(res('ACEPTADO', 'SCADA'));
    falla(res('HECHO', 'SCADA'), /check/i);
    falla(res('HECHO', 'MES'), /check/i);
    falla(res('HECHO', 'PERSONA'), /check/i);
    bien(res('HECHO', 'EQUIPO'));
});

test('un turno provisional no se aprueba, y aprueba el jefe de quesería', { skip: SALTAR }, () => {
    const aprobar = (turno, rol) => `INSERT INTO mes.aprobacion_turno (turno, huella, persona)
        VALUES ('${turno}', (SELECT huella FROM mes.mensaje_vigente WHERE tipo = 'registro_turno' AND id = '${turno}'), ${quien(rol)});`;
    falla(aprobar('TURNO-E16-20261123-1400', 'JQ'), /provisional/);
    falla(aprobar('TURNO-E16-20261123-0600', 'OP'), /jefe de quesería/);
    falla(aprobar('TURNO-QUE-NO-HAY', 'JQ'), /No hay registro/);
    // y solo la versión vigente: una huella de otra cosa no pasa
    falla(`INSERT INTO mes.aprobacion_turno (turno, huella, persona) VALUES ('TURNO-E16-20261123-0600', repeat('a', 64), ${quien('JQ')});`, /ya no es la vigente/);
    bien(aprobar('TURNO-E16-20261123-0600', 'JQ'));
    falla(aprobar('TURNO-E16-20261123-0600', 'JQ'), /unique|única|duplicad/i);
});

test('un paro «otra» necesita decir cuál', { skip: SALTAR }, () => {
    const paro = (detalle) => `INSERT INTO mes.paro_clasificacion (turno, equipo, desde, causa, detalle, persona) VALUES ('T-1', 'Robot', now(), 'OTRA', ${detalle}, ${quien('JQ')});`;
    falla(paro('NULL'), /check/i);
    bien(paro(`'se cayó la red'`));
});
