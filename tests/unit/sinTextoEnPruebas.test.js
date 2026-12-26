// Una migración anotada en producción sin su SQL se aplica en pruebas desde su archivo (2026-12-25).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterAll, describe, expect, it, vi } from 'vitest';
import { archivoDe, conSuTexto, repararSinTexto, sinEfecto } from '../../scripts/entorno-pruebas/sin_texto.mjs';

const repo = path.resolve(import.meta.dirname, '../..');
const raiz = fs.mkdtempSync(path.join(os.tmpdir(), 'sin-texto-'));
fs.mkdirSync(path.join(raiz, 'supabase/migrations'), { recursive: true });
const F = 'CREATE OR REPLACE FUNCTION public.vieja() RETURNS int LANGUAGE sql AS $$ SELECT 1 $$;';
const TABLA = 'ALTER TABLE public.cosas ADD COLUMN IF NOT EXISTS x int;';
const VIVA = ['VIVA', 'REVOKE ALL ON FUNCTION vieja() FROM PUBLIC, anon, authenticated, service_role', 'GRANT EXECUTE ON FUNCTION vieja() TO authenticated'];
fs.writeFileSync(path.join(raiz, 'supabase/migrations/20260813000001_con.sql'), TABLA + F);
fs.writeFileSync(path.join(raiz, 'supabase/migrations/20260813000002_nada.sql'), "-- nota\nSELECT 1;");
afterAll(() => fs.rmSync(raiz, { recursive: true, force: true }));

describe('sinEfecto', () => {
    it.each([null, '', '-- placeholder', "SET lock_timeout = '5s';\nSELECT 1;", '/* a; b */ set local search_path to public, extensions;', "SET lock_timeout = '5s';\n-- Prueba de canal: no cambia nada.\nSELECT 1;"])('no hace nada: %s', (s) => expect(sinEfecto(s)).toBe(true));
    it.each(['drop table x;', 'SELECT f();', "SELECT 1; notify pgrst, 'x';", "SELECT set_config('a','b',false);", 'SELECT 10;', "UPDATE t SET a = '--';"])('corta, pero cambia algo: %s', (s) => expect(sinEfecto(s)).toBe(false));
});

describe('conSuTexto', () => {
    it('usa el archivo, y no toca la que sí trae su SQL', () => {
        const [a, b, c] = conSuTexto(raiz, [{ version: '20260813000001', sql: '' }, { version: '9', sql: 'drop table x' }, { version: '20260813000002', sql: '' }]);
        expect(a).toMatchObject({ sql: TABLA + F, delArchivo: true });
        expect(b).toEqual({ version: '9', sql: 'drop table x' });
        expect(c.delArchivo).toBeUndefined();   // el archivo tampoco hace nada
    });
    it('sin archivo se lanza, y en público sale sólo la versión', () => {
        let e; try { conSuTexto(raiz, [{ version: '20260813000009', name: 'secreto', sql: '' }]); } catch (x) { e = x; }
        expect(e.publico).toContain('20260813000009');
        expect(e.publico).not.toContain('secreto');
    });
    it('las doce que hoy están así tienen su archivo; tres no hacen nada', () => {
        const v = ['20260813160047', '20260813164142', '20260813164845', '20260813165542', '20260813170912', '20260813172355', '20260813174131', '20260813175718', '20260813180115', '20261021170258', '20261022161728', '20261022204341'];
        expect(v.filter((x) => sinEfecto(archivoDe(repo, x)))).toEqual(v.slice(9));
    });
});

describe('repararSinTexto', () => {
    const mundo = ({ vacias, antes, despues = antes, falla = false }) => {
        let hecho = false; const escrito = [];
        const io = { avisar: vi.fn(), decir: vi.fn(), sql: vi.fn(async (ref, q, o = {}) => {
            if (o.escribe) { if (falla) throw new Error('no'); hecho = true; escrito.push([ref, q]); return []; }
            if (/^select version as v/.test(q)) return vacias;
            if (/as firma/.test(q)) return [{ d: 'VIVA', firma: 'vieja()', quien: 'authenticated' }];
            const h = ref === 'PROD' ? igual : hecho ? despues : antes;
            return Object.entries(h).map(([objeto, huella]) => ({ objeto, huella }));
        }) };
        return { io, escrito, corre: () => repararSinTexto({ io, raiz, prodRef: 'PROD', ref: 'PRU' }) };
    };
    const igual = { 'f:vieja': 'a', 't:cosas': 't', 'f:puntos_encender': 'p' };
    const vacias = [{ v: '20260813000001', name: 'con', sql: null }, { v: '20260813000002', name: 'nada', sql: '' }];
    it('si ya está igual no escribe', async () => {
        const m = mundo({ vacias, antes: igual });
        await m.corre();
        expect(m.escrito).toEqual([]);
    });
    it('si es una tabla, corre el archivo y encima lo vivo, en una llamada y sólo en pruebas', async () => {
        const m = mundo({ vacias, antes: { ...igual, 't:cosas': 'z' }, despues: igual });
        expect((await m.corre()).repuestas).toEqual(['20260813000001']);
        expect(m.escrito).toEqual([['PRU', [TABLA + F, ...VIVA].join('\n;\n')]]);
        expect(m.io.avisar).not.toHaveBeenCalled();
    });
    it('si es sólo una función, el archivo viejo no corre: va la viva con sus permisos', async () => {
        const m = mundo({ vacias, antes: { ...igual, 'f:vieja': 'z' }, despues: igual });
        await m.corre();
        expect(m.escrito).toEqual([['PRU', VIVA.join('\n;\n')]]);
    });
    it('en rojo si falla, si sigue distinta o si no hay archivo', async () => {
        const f = mundo({ vacias, antes: {}, falla: true }); await f.corre();
        expect(f.io.avisar.mock.calls.flat().join()).toContain('No se pudo reponer');
        const d = mundo({ vacias, antes: { ...igual, 'f:vieja': 'z' } }); await d.corre();
        expect(d.io.avisar.mock.calls[0][0]).toContain('sigue distinto');
        const n = mundo({ vacias: [{ v: '20260813000009', name: 'x', sql: null }], antes: igual }); await n.corre();
        expect(n.io.avisar.mock.calls[0][0]).toContain('20260813000009');
    });
    it('si falla una lectura avisa en rojo y no lanza', async () => {
        const m = mundo({ vacias, antes: igual });
        m.io.sql.mockRejectedValueOnce(new Error('timeout de secreto'));
        await expect(m.corre()).resolves.toMatchObject({ repuestas: [] });
        expect(m.io.avisar.mock.calls[0][0]).not.toContain('secreto');
    });
});
