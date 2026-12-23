// Encontrar la carpeta del SCADA aunque no sea vecina del MES, y decirlo cuando no está. Todo en carpetas temporales.
'use strict';
const test = require('node:test');
const assert = require('node:assert/strict');
const fs = require('fs');
const os = require('os');
const path = require('path');
const { dondeEstaElScada, ANOTADA } = require('../src/donde_scada');

const base = fs.mkdtempSync(path.join(os.tmpdir(), 'mes-donde-'));
test.after(() => fs.rmSync(base, { recursive: true, force: true }));
const crear = (...p) => { const c = path.join(base, ...p); fs.mkdirSync(c, { recursive: true }); return c; };
const scada = (...p) => {
    const c = crear(...p);
    crear(...p, 'tools', 'funciones');
    fs.writeFileSync(path.join(c, 'tools', 'funciones', '60_recibir_orden.js'), '');
    return c;
};

test('se encuentra en otra rama de carpetas, sin ser vecina', () => {
    const mes = crear('a', 'APM', 'Proyecto', 'MES');
    const s = scada('a', 'SCADA', 'P3_SCADA');
    assert.deepEqual(dondeEstaElScada({ env: {}, raiz: mes }), { carpeta: s, como: 'búsqueda', encontrada: true, porque: null });
});

test('una carpeta vacía con el nombre no cuenta, y con dos copias al mismo nivel no se adivina', () => {
    const mes = crear('b', 'x', 'MES');
    crear('b', 'x', 'P3_SCADA');
    scada('b', 'uno', 'P3_SCADA');
    scada('b', 'dos', 'P3_SCADA');
    const d = dondeEstaElScada({ env: {}, raiz: mes });
    assert.equal(d.encontrada, false);
    assert.match(d.porque, /varias/);
});

test('lo escrito a mano manda, también cuando está mal', () => {
    const mes = crear('c', 'MES');
    scada('c', 'P3_SCADA');
    const otra = scada('c', 'lejos', 'mas', 'copia');
    crear('c', 'MES', 'config');
    fs.writeFileSync(path.join(mes, ANOTADA), '\uFEFF"' + otra + '"\r\n');
    assert.equal(dondeEstaElScada({ env: {}, raiz: mes }).carpeta, otra);
    const d = dondeEstaElScada({ env: { SCADA_DIR: path.join(base, 'no-existe') }, raiz: mes });
    assert.equal(d.encontrada, false);
    assert.match(d.porque, /SCADA_DIR/);
});
