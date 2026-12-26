// La pasada diaria del entorno de pruebas no borra lo que se montó a mano (2026-12-25).
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    anotarPieza, archivosDeFuncion, consultaDeObjetos, decidir, huellaDeArchivos, leerLista, literal, normalizar, objetosDe, pareceClave, ponerAlDiaConLoMontado,
    volverAMontar, yaEstaEnMain, yaInstaladas, yaSeAviso,
} from '../../scripts/entorno-pruebas/montado.mjs';

const F = (n, cuerpo = '1') => `CREATE OR REPLACE FUNCTION public.${n}() RETURNS int LANGUAGE sql AS $$ SELECT ${cuerpo} $$;`;
const pieza = (nombre, sql, o = {}) => ({ tipo: 'sql', nombre, contenido: { sql }, instalada: null, ...o });
const mig = (version, name, sql) => ({ version, name, sql });
const h = (o) => Object.entries(o).map(([objeto, huella]) => ({ objeto, huella }));

describe('qué toca un SQL', () => {
    it('ve funciones, tablas y policies, y no los comentarios', () => {
        expect(objetosDe(`-- create table no_es (id int)\n${F('uno')}\nALTER TABLE ONLY public.dos ADD x int;\nCREATE TABLE IF NOT EXISTS tres (id int);\nCREATE POLICY "p q" ON public.cuatro FOR SELECT USING (true);\nDROP FUNCTION IF EXISTS cinco();`))
            .toEqual(['f:cinco', 'f:uno', 't:cuatro', 't:dos', 't:tres']);
    });
    it('el encabezado y los espacios no hacen distinto a un SQL', () => {
        expect(normalizar(`-- hola\nSET lock_timeout = '5s';\n\n  select 1;\n`)).toBe(normalizar(`SET lock_timeout = '5s'; select 1`));
        expect(normalizar('select 1')).not.toBe(normalizar('select 2'));
    });
    it('sin objetos la consulta sigue siendo válida', () => expect(consultaDeObjetos([])).toContain("in ('')"));
});

describe('decidir', () => {
    const base = { enProduccion: h({ 'f:a': '1' }), enPruebas: h({ 'f:a': '1' }) };
    const que = (o) => decidir({ ...base, ...o }).map((p) => p.accion);
    it('montada igual que en producción: se anota', () => {
        expect(que({ faltan: [mig('1', 'copago', F('a'))], lista: [pieza('copago', `-- otra nota\n${F('a')}`)] })).toEqual(['anotar']);
    });
    it('la reconoce aunque se instale con otro nombre', () => {
        expect(que({ faltan: [mig('1', 'otro_nombre', F('a'))], lista: [pieza('copago', F('a'))] })).toEqual(['anotar']);
    });
    it('otro SQL con el mismo nombre: para', () => {
        const [p] = decidir({ ...base, faltan: [mig('1', 'copago', F('a', '2'))], lista: [pieza('copago', F('a'))] });
        expect(p).toMatchObject({ accion: 'parar', piezas: ['copago'] });
    });
    it('el mismo SQL, pero en pruebas quedó distinto: para y dice qué', () => {
        const [p] = decidir({ faltan: [mig('1', 'copago', F('a'))], lista: [pieza('copago', F('a'))], enProduccion: h({ 'f:a': '1' }), enPruebas: h({ 'f:a': '9' }) });
        expect(p.accion).toBe('parar');
        expect(p.motivo).toContain('a');
    });
    it('no cuenta como distinto lo que cambia una pieza de después', () => {
        expect(que({ faltan: [mig('1', 'uno', F('a'))], lista: [pieza('uno', F('a')), pieza('dos', F('a', '2'))], enPruebas: h({ 'f:a': '9' }) })).toEqual(['anotar']);
        // La de antes sí cuenta: lo último que se montó fue «dos».
        expect(que({ faltan: [mig('1', 'dos', F('a', '2'))], lista: [pieza('uno', F('a')), pieza('dos', F('a', '2'))], enPruebas: h({ 'f:a': '9' }) })).toEqual(['parar']);
    });
    it('ajena a lo montado se aplica; si toca lo mismo, para ahí', () => {
        expect(que({ faltan: [mig('1', 'x', F('b')), mig('2', 'y', F('a', '3')), mig('3', 'z', F('c'))], lista: [pieza('copago', F('a'))] })).toEqual(['aplicar', 'parar']);
    });
    it('una pieza ya instalada no estorba', () => {
        expect(que({ faltan: [mig('2', 'y', F('a', '3'))], lista: [pieza('copago', F('a'), { instalada: '1' })] })).toEqual(['aplicar']);
    });
});

/** Un branch de mentira: apunta lo que se le escribe. */
const mundo = ({ prod = [], pru = [], falla = null } = {}) => {
    const escrito = [];
    const io = {
        sql: vi.fn(async (ref, q, o = {}) => {
            if (falla && q.includes(falla)) throw new Error('ya existe');
            if (o.escribe) { escrito.push([ref, q]); return []; }
            return ref === 'PROD' ? prod : pru;
        }),
        avisar: vi.fn(), decir: vi.fn(), traerFunciones: vi.fn(async () => {}), desplegar: vi.fn(async () => {}), enMain: vi.fn(() => false),
    };
    return { io, escrito };
};
const fn = (nombre) => ({ tipo: 'funcion', nombre, contenido: { archivos: {}, verify_jwt: true } });
const correr = (m, o) => ponerAlDiaConLoMontado({ io: m.io, prodRef: 'PROD', ref: 'PRU', huerfanas: [], aplicar: true, ...o });

describe('la pasada con cosas montadas', () => {
    it('trae las funciones de producción y DESPUÉS las montadas', async () => {
        const m = mundo();
        expect(await correr(m, { faltan: [mig('1', 'x', F('b'))], lista: [fn('operar-caja')] })).toEqual({ rehacer: false });
        expect(m.io.traerFunciones.mock.invocationCallOrder[0]).toBeLessThan(m.io.desplegar.mock.invocationCallOrder[0]);
        expect(m.escrito.every(([ref]) => ref === 'PRU')).toBe(true);
    });
    it('si no coincide no escribe, no rehace y avisa', async () => {
        const m = mundo({ prod: h({ 'f:a': '1' }), pru: h({ 'f:a': '2' }) });
        expect(await correr(m, { faltan: [mig('1', 'copago', F('a'))], lista: [pieza('copago', F('a')), fn('operar-caja')] })).toEqual({ rehacer: false, parado: true });
        expect(m.escrito).toEqual([]);
        expect(m.io.avisar).toHaveBeenCalledOnce();
        expect(m.io.traerFunciones).not.toHaveBeenCalled();
    });
    it('la que coincide se anota sin volver a correr su SQL', async () => {
        const m = mundo({ prod: h({ 'f:a': '1' }), pru: h({ 'f:a': '1' }) });
        await correr(m, { faltan: [mig('1', 'copago', F('a'))], lista: [pieza('copago', F('a'))] });
        expect(m.escrito).toHaveLength(1);
        expect(m.escrito[0][1]).toContain('schema_migrations');
        expect(m.escrito[0][1]).toContain('set instalada');
    });
    it('sólo mirando no escribe ni despliega nada', async () => {
        const m = mundo();
        await correr(m, { aplicar: false, faltan: [mig('1', 'x', F('b'))], lista: [fn('operar-caja')] });
        expect(m.escrito).toEqual([]);
        expect(m.io.traerFunciones).not.toHaveBeenCalled();
        expect(m.io.desplegar).not.toHaveBeenCalled();
    });
    it('una migración ajena que falla, o una huérfana, pide rehacer pero no lo hace', async () => {
        expect(await correr(mundo({ falla: 'FUNCTION public.b' }), { faltan: [mig('1', 'x', F('b'))], lista: [fn('y')] })).toMatchObject({ rehacer: true });
        expect(await correr(mundo(), { faltan: [], huerfanas: ['9'], lista: [fn('y')] })).toMatchObject({ rehacer: true });
    });
    it('rehacer se avisa un día antes', async () => {
        const m = mundo();
        expect(await yaSeAviso({ io: m.io, ref: 'PRU', motivo: 'x', aplicar: true })).toBe(false);
        expect(m.io.avisar).toHaveBeenCalledOnce();
        expect(await yaSeAviso({ io: mundo({ pru: [{ ya: 1 }] }).io, ref: 'PRU', motivo: 'x', aplicar: true })).toBe(true);
    });
});

describe('volver a montar después de rehacer', () => {
    const lista = [pieza('uno', F('a')), pieza('dos', F('b')), pieza('ya', F('z'), { instalada: '5' }), pieza('tres', F('c')), { ...pieza('datos', 'select 7'), tipo: 'siembra' }];
    it('en orden, sin lo que ya está en producción', async () => {
        const m = mundo();
        await volverAMontar({ io: m.io, ref: 'PRU', lista, enProduccion: [{ name: 'dos', sql: 'x' }], tipos: ['sql'] });
        expect(m.escrito.map(([, q]) => q)).toEqual([F('a'), F('c')]);
    });
    it('si una falla no monta las de después y lo dice', async () => {
        const m = mundo({ falla: 'public.a' });
        await volverAMontar({ io: m.io, ref: 'PRU', lista, enProduccion: [], tipos: ['sql'] });
        expect(m.escrito).toEqual([]);
        expect(m.io.avisar).toHaveBeenCalledTimes(3);
    });
});

describe('la lista', () => {
    it('sin tabla está vacía, pero un fallo al leerla se lanza', async () => {
        expect(await leerLista(async () => [{ hay: false }], 'r')).toEqual([]);
        await expect(leerLista(async () => { throw new Error('corte'); }, 'r')).rejects.toThrow('corte');
    });
    it('el contenido entra tal cual, con comillas y $$', () => {
        const raro = "a'b $$ c $x$";
        expect(literal(raro)).toMatch(/^\$m[0-9a-f]{32}\$a'b \$\$ c \$x\$\$m[0-9a-f]{32}\$$/);
        expect(anotarPieza(pieza('x', raro))).toContain('on conflict (tipo, nombre)');
    });
});

it('no deja anotar una clave', () => {
    expect(pareceClave(`x = 'sb_secret_${'a'.repeat(24)}'`)).toBe(true);
    expect(pareceClave(`eyJ${'a'.repeat(20)}.eyJ${'b'.repeat(20)}.c`)).toBe(true);
    expect(pareceClave("Deno.env.get('SUPABASE_SERVICE_ROLE_KEY')")).toBe(false);
});

describe('las funciones', () => {
    const dirs = [];
    const arbol = (archivos) => {
        const d = fs.mkdtempSync(path.join(os.tmpdir(), 'mont-')); dirs.push(d);
        for (const [k, v] of Object.entries(archivos)) { fs.mkdirSync(path.dirname(path.join(d, k)), { recursive: true }); fs.writeFileSync(path.join(d, k), v); }
        return d;
    };
    afterEach(() => { for (const d of dirs.splice(0)) fs.rmSync(d, { recursive: true, force: true }); });
    const B = 'supabase/functions';
    it('guarda sólo lo que importa, también de segunda mano', () => {
        const d = arbol({ [`${B}/x/index.ts`]: 'import { a } from "../_shared/a.ts";\nimport z from "npm:z";', [`${B}/_shared/a.ts`]: "export * from './b.ts';", [`${B}/_shared/b.ts`]: '1', [`${B}/_shared/no.ts`]: '2' });
        expect(Object.keys(archivosDeFuncion(d, 'x')).sort()).toEqual([`${B}/_shared/a.ts`, `${B}/_shared/b.ts`, `${B}/x/index.ts`]);
        expect(archivosDeFuncion(d, 'nada')).toBeNull();
    });
    it('sabe cuándo ya quedó en main', () => {
        const mio = { [`${B}/x/index.ts`]: 'nuevo' };
        const p = { tipo: 'funcion', nombre: 'x', contenido: { archivos: mio } };
        expect(yaEstaEnMain(arbol(mio), p)).toBe(true);
        expect(yaEstaEnMain(arbol({ [`${B}/x/index.ts`]: 'viejo' }), p)).toBe(false);
        expect(yaInstaladas([p, pieza('s', 'x', { instalada: '1' }), pieza('t', 'x')], () => true).map((x) => x.nombre)).toEqual(['x', 's']);
        expect(huellaDeArchivos({ a: '1', b: '2' })).toBe(huellaDeArchivos({ b: '2', a: '1' }));
    });
    it('lee las funciones de verdad del repo', () => {
        const a = archivosDeFuncion(path.resolve(import.meta.dirname, '../..'), 'operar-caja');
        expect(Object.keys(a).length).toBeGreaterThan(5);
    });
});
