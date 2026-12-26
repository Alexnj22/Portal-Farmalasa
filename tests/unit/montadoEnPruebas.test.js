// La pasada diaria del entorno de pruebas no borra lo que se montó a mano (2026-12-25).
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import {
    anotarPieza, archivosDeFuncion, consultaDeObjetos, decidir, errorPropio, errorPublico, faltanDeLaCopia, huellaDeArchivos, leerLista, literal, normalizar, objetosDe, pareceClave, ponerAlDiaConLoMontado,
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
    it('aplicar y anotar van en la misma llamada', async () => {
        const m = mundo();
        await correr(m, { faltan: [mig('77', 'x', `${F('b')} -- fin`)], lista: [fn('y')] });
        expect(m.escrito).toHaveLength(1);
        expect(m.escrito[0][1]).toMatch(/-- fin\n;\ninsert into supabase_migrations/);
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

it('desde la copia: sólo lo que falta, en orden y sin lo que ya llegó con otro nombre', () => {
    const copia = [{ id: 1, ...fn('f') }, { id: 9, ...pieza('b', F('b')) }, { id: 4, ...pieza('a', F('a')) }, { id: 2, ...pieza('x', F('x')) }, { id: 3, ...pieza('ya', F('y')) }];
    expect(faltanDeLaCopia({ copia, lista: [pieza('ya', '')], migraciones: [{ name: 'otro', sql: `-- nota\n${F('x')}` }] }).map((p) => p.nombre)).toEqual(['a', 'b', 'f']);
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

// El repositorio es público y su salida también. Se corre el programa entero.
describe('la salida de la tarea no dice qué hay montado', () => {
    const raiz = path.resolve(import.meta.dirname, '../..');
    const SECRETO = 'zorro_azul';
    const lista = [
        { id: 12, ...pieza(SECRETO, F(SECRETO)) },
        { id: 13, tipo: 'siembra', nombre: `${SECRETO}_datos`, contenido: { sql: `select '${SECRETO}'` }, instalada: null },
        { id: 14, tipo: 'funcion', nombre: `${SECRETO}-fn`, contenido: { archivos: { [`../${SECRETO}.ts`]: SECRETO }, verify_jwt: true }, instalada: null },
        { id: 15, ...pieza(`${SECRETO}_vieja`, 'select 1', { instalada: '1' }) },
    ];
    const ajena = mig('20260202000000', `${SECRETO}_m`, 'create table public.nada (id int);');
    const rota = mig('20260202000000', 'otra', 'create table rota (id int)');
    const correrTarea = (guion, args = [], env = {}) => {
        const r = spawnSync(process.execPath, ['--import', path.join(raiz, 'tests/unit/ayudas/supabaseDeMentira.mjs'), path.join(raiz, 'scripts/entorno-pruebas/mantener_al_dia.mjs'), ...args],
            { encoding: 'utf8', timeout: 30_000, env: { PATH: process.env.PATH, SUPABASE_ACCESS_TOKEN: 'x', GITHUB_ACTIONS: 'true', GUION: JSON.stringify({ faltan: [], lista, ...guion }), ...env } });
        return { salida: r.stdout + r.stderr, codigo: r.status };
    };
    it.each([
        ['sólo mirando', { faltan: [ajena] }, [], 'haría: aplicar 20260202000000'],
        ['lo montado choca', { faltan: [mig('20260202000000', 'otra', F(SECRETO, '2'))] }, ['--aplicar'], 'toca lo mismo que la pieza 12'],
        ['no es el mismo SQL', { faltan: [mig('20260202000000', SECRETO, F(SECRETO, '2'))] }, ['--aplicar'], 'no es el mismo SQL que la pieza 12'],
        ['la base rechaza una y hay que rehacer', { faltan: [mig('20260202000000', 'otra', `create table ${SECRETO}_t (id int)`)], falla: `${SECRETO}_t` }, ['--aplicar'], 'error 42P07'],
        ['aplica y no puede montar la función', { faltan: [ajena] }, ['--aplicar'], 'la función de la pieza 14'],
        ['sobra una', {}, ['--aplicar'], '<número>): 15'],
        ['rehace y no puede guardar la lista', { faltan: [rota], falla: 'table rota|into montado_a_mano.piezas', aviso: true }, ['--aplicar'], 'desde-copia'],
        ['rehace y una pieza no se monta', { faltan: [rota], falla: `^create table rota|^CREATE OR REPLACE FUNCTION public.${SECRETO}`, aviso: true }, ['--aplicar'], 'No se volvió a montar la pieza 12'],
        ['rehace y nace mal', { faltan: [rota], falla: '^create table rota', aviso: true, status: 'MIGRATIONS_FAILED' }, ['--aplicar'], 'La lista de lo montado quedó guardada'],
        ['un error suelto con el nombre', { falla: 'correr_fechas_del_branch' }, ['--aplicar'], 'error 42P07'],
    ])('%s', (_que, guion, args, esperado) => {
        const { salida } = correrTarea(guion, args);
        expect(salida).toContain(esperado);
        expect(salida).not.toContain(SECRETO);
    });
    it('el CLI falla escribiendo el nombre: sale sólo cómo terminó', () => {
        const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'cli-'));
        try {
            fs.writeFileSync(path.join(dir, 'supabase'), `#!/bin/sh\ntouch "${dir}/corrio"\necho "Uploading asset ($3): supabase/functions/$3/index.ts" >&2\necho "$3 fallo"\nexit 3\n`, { mode: 0o755 });
            const conRuta = lista.map((p) => (p.id === 14 ? { ...p, contenido: { archivos: { [`supabase/functions/${SECRETO}-fn/index.ts`]: SECRETO }, verify_jwt: true } } : p));
            const env = { PATH: `${dir}:${process.env.PATH}` };
            const { salida } = correrTarea({ faltan: [ajena], lista: conRuta }, ['--aplicar'], env);
            expect(fs.existsSync(path.join(dir, 'corrio'))).toBe(true);
            expect(salida).toContain('la función de la pieza 14 (el CLI terminó en 3)');
            expect(salida).not.toContain(SECRETO);
            expect(correrTarea({ faltan: [ajena], lista: conRuta }, ['--aplicar'], { ...env, GITHUB_ACTIONS: '' }).salida).toContain(`Uploading asset (${SECRETO}-fn)`);
        } finally { fs.rmSync(dir, { recursive: true, force: true }); }
    });
    it('en la Mac sí se ve el nombre', () => {
        expect(correrTarea({ faltan: [ajena] }, [], { GITHUB_ACTIONS: '' }).salida).toContain(SECRETO);
    });
    it('si la base nueva nace mal, la lista ya se guardó con sus números', () => {
        const { salida, codigo } = correrTarea({ faltan: [rota], falla: '^create table rota', aviso: true, status: 'MIGRATIONS_FAILED' }, ['--aplicar'], { VER_SQL: '1' });
        expect(codigo).toBe(1);
        expect(salida.match(/SQL pru nuevo insert into montado_a_mano\.piezas \(id,/g)).toHaveLength(4);
    });
    it('si no se puede leer lo que falta en producción, lo montado vuelve igual', () => {
        const { salida, codigo } = correrTarea({ faltan: [rota], falla: '^create table rota', aviso: true, fallaProd: '^select version as v' }, ['--aplicar'], { VER_SQL: '1' });
        expect(codigo).toBe(1);
        expect(salida).toContain('No se pudo comprobar lo que producción tiene sin su SQL');
        expect(salida).toContain('Montado otra vez: pieza 12');
        expect(salida).toContain('Montado otra vez: pieza 13');
    });
    it('si no se puede leer el registro de producción, no se borra la base', () => {
        const { salida, codigo } = correrTarea({ faltan: [rota], falla: '^create table rota', aviso: true, fallaProd: '^select name, array_to_string' }, ['--aplicar'], { VER_SQL: '1' });
        expect(codigo).toBe(1);
        expect(salida).not.toMatch(/SQL pru nuevo/);
        expect(salida).not.toContain('rehaciendo el branch');
    });
    it('sin branch: apaga las tareas programadas antes y después de esperar', () => {
        const { salida } = correrTarea({ sinBranch: true, lista: [] }, ['--aplicar'], { VER_SQL: '1' });
        const lineas = salida.split('\n').filter((l) => /^SQL/.test(l));
        const apaga = lineas.flatMap((l, i) => (/pru nuevo select cron.alter_job/.test(l) ? [i] : []));
        const espera = lineas.findIndex((l) => /select version from supabase_migrations/.test(l));
        const repara = lineas.findIndex((l) => /prod nuevo select version as v/.test(l));
        expect(espera).toBeGreaterThan(-1);
        expect(apaga[0]).toBeLessThan(espera);
        expect(apaga.some((i) => i > espera && i < repara)).toBe(true);
    });
    it('un error enseña sólo el código', () => {
        const de = (m, o) => errorPublico(Object.assign(new Error(m), o));
        expect(de('POST /projects/x/database/query → 400: {"message":"ERROR:  42601: syntax error at zorro"}')).toBe('POST /projects/x/database/query → 400, error 42601');
        expect(de('zorro no se pudo')).toBe('error sin código');
        expect(de('ing asset (zorro-fn): supabase/x')).toBe('error sin código');
        expect(errorPublico(errorPropio('El CLI terminó en 1', 'zorro'))).toBe('El CLI terminó en 1');
        expect(de('zorro', { code: 'ENOENT' })).toBe('error ENOENT');
        expect(errorPublico(new TypeError('zorro no es'))).toBe('error TypeError');
    });
});
