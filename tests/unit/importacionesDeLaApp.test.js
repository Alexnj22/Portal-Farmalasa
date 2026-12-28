// La app del personal se empaqueta entera: UNA importación que no existe y no
// abre ninguna pantalla. Pasó el 2026-12-25 (`conteo/estantes.js` pedía una
// carpeta que en la 3.0 no está) con toda la suite en verde.
import { describe, expect, it } from 'vitest';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';

const APP = resolve(__dirname, '../../apps/mobile');
const NUCLEO = resolve(__dirname, '../../src');
const FIN = ['', '.js', '.jsx', '.ts', '.tsx', '.json', '.ios.js', '.android.js', '.native.js', '/index.js'];
const existe = (ruta) => FIN.some((f) => existsSync(ruta + f) && statSync(ruta + f).isFile());
const archivos = (dir) => readdirSync(dir, { withFileTypes: true }).flatMap((e) => (e.isDirectory() ? archivos(join(dir, e.name)) : /\.jsx?$/.test(e.name) ? [join(dir, e.name)] : []));

export const importacionesRotas = (archivo, texto) => [...texto.matchAll(/(?:from\s+|import\s+|import\(\s*|require\(\s*)'((?:\.{1,2}|@nucleo)\/[^']+)'/g)]
    .map((m) => m[1])
    .filter((r) => !existe(r.startsWith('@nucleo/') ? join(NUCLEO, r.slice(8)) : resolve(dirname(archivo), r)));

describe('la app del personal', () => {
    it('no importa nada que no exista', () => {
        const rotas = ['app', 'componentes'].flatMap((d) => archivos(join(APP, d)))
            .flatMap((a) => importacionesRotas(a, readFileSync(a, 'utf8')).map((r) => `${a.slice(APP.length + 1)} → ${r}`));
        expect(rotas).toEqual([]);
    });
    it('sí ve la que falta', () => {
        const a = join(APP, 'app/conteo/x.js');
        expect(importacionesRotas(a, "import A from '../../componentes/inventarioInicial/piel/NoEsta';")).toHaveLength(1);
        expect(importacionesRotas(a, "import { plural } from '@nucleo/utils/plural';")).toEqual([]);
    });
});
