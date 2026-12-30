// Lo que la app importa del núcleo EXISTE ahí.
//
// Metro no avisa: un nombre que el archivo no exporta llega como `undefined` y
// la pantalla sigue. Así «Por qué es temporal» salió sin opciones, porque
// `Contrato.js` pedía la lista a `utils/contrato` y vive en otro archivo.
import { readFileSync, readdirSync, existsSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { describe, expect, it } from 'vitest';

const RAIZ = resolve(__dirname, '../..');
const APP = join(RAIZ, 'apps/mobile');

const archivos = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (
    e.isDirectory() ? (e.name === 'node_modules' ? [] : archivos(join(dir, e.name)))
        : /\.jsx?$/.test(e.name) ? [join(dir, e.name)] : []));
const sinComentarios = (s) => s.replace(/\/\*[\s\S]*?\*\//g, '').replace(/^\s*\/\/.*$/gm, '');
const nombres = (lista, cual) => lista.split(',').map((x) => x.trim()).filter(Boolean)
    .map((x) => x.split(/\s+as\s+/)[cual === 'dentro' ? 0 : x.split(/\s+as\s+/).length - 1].trim());

const rutaDe = (base) => [base, `${base}.js`, `${base}.jsx`, `${base}.ts`, join(base, 'index.js')].find((p) => /\.\w+$/.test(p) && existsSync(p));

const memoria = new Map();
/** Los nombres que exporta un archivo, siguiendo sus `export * from`. */
function exporta(archivo) {
    if (memoria.has(archivo)) return memoria.get(archivo);
    const s = sinComentarios(readFileSync(archivo, 'utf8'));
    const sale = new Set();
    memoria.set(archivo, sale);
    for (const m of s.matchAll(/export\s+(?:async\s+)?(?:const|let|var|class|function\*?)\s+([\w$]+)/g)) sale.add(m[1]);
    for (const m of s.matchAll(/export\s+(?:const|let|var)\s+\{([^}]*)\}/g)) m[1].split(',').forEach((x) => sale.add(x.split(':').pop().split('=')[0].trim()));
    for (const m of s.matchAll(/export\s*\{([^}]*)\}/g)) nombres(m[1], 'fuera').forEach((n) => sale.add(n));
    for (const m of s.matchAll(/export\s*\*\s*from\s*['"](\.[^'"]+)['"]/g)) {
        const otro = rutaDe(resolve(archivo, '..', m[1]));
        if (otro) exporta(otro).forEach((n) => sale.add(n));
    }
    if (/export\s+default/.test(s)) sale.add('default');
    return sale;
}

// Lo mismo entre archivos de la app, en cada variante: iPhone y Android cargan archivos distintos.
const variantes = (base) => [base, `${base}.js`, `${base}.jsx`, `${base}.ios.js`, `${base}.android.js`, join(base, 'index.js')].filter((p) => /\.jsx?$/.test(p) && existsSync(p));

describe('la app sólo importa de sí misma lo que sus archivos exportan', () => {
    it('ningún nombre llega como undefined', () => {
        const faltan = []; let vistos = 0;
        for (const dir of ['app', 'componentes', 'tema']) for (const f of archivos(join(APP, dir))) {
            const s = sinComentarios(readFileSync(f, 'utf8'));
            for (const m of s.matchAll(/import\s+(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*['"](\.[^'"]+)['"]/g)) {
                for (const destino of variantes(resolve(f, '..', m[2]))) {
                    const hay = exporta(destino);
                    nombres(m[1], 'dentro').forEach((n) => { vistos += 1; if (!hay.has(n)) faltan.push(`${f.slice(APP.length + 1)} → ${n} no está en ${destino.slice(APP.length + 1)}`); });
                }
            }
        }
        expect(vistos).toBeGreaterThan(1000); // midió de verdad
        expect(faltan).toEqual([]);
    });
});

describe('la app sólo importa del núcleo lo que el núcleo exporta', () => {
    it('ningún nombre llega como undefined', () => {
        const faltan = []; let vistos = 0;
        for (const dir of ['app', 'componentes', 'tema']) for (const f of archivos(join(APP, dir))) {
            const s = sinComentarios(readFileSync(f, 'utf8'));
            for (const m of s.matchAll(/import\s+(?:[\w$]+\s*,\s*)?\{([^}]*)\}\s*from\s*['"]@nucleo\/([^'"]+)['"]/g)) {
                const destino = rutaDe(join(RAIZ, 'src', m[2]));
                if (!destino) { faltan.push(`${f.slice(APP.length + 1)} → ${m[2]} no existe`); continue; }
                const hay = exporta(destino);
                nombres(m[1], 'dentro').forEach((n) => { vistos += 1; if (!hay.has(n)) faltan.push(`${f.slice(APP.length + 1)} → ${n} no está en ${m[2]}`); });
            }
        }
        expect(vistos).toBeGreaterThan(1000); // midió de verdad
        expect(faltan).toEqual([]);
    });
});
