import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readFileSync } from 'node:fs';
import ts from 'typescript';
import * as asuetosDelPlan from '../../supabase/functions/_shared/asuetos.ts';

// El handler entero, con la base y la IA de mentira. Se transpila a mano porque
// Vite no resuelve los `npm:` de Deno.
const T = {};
const fuente = readFileSync('supabase/functions/generate-vacation-plan/index.ts', 'utf8');
const js = ts.transpileModule(fuente, { compilerOptions: { module: ts.ModuleKind.CommonJS, target: ts.ScriptTarget.ES2022 } }).outputText;
const MODULOS = {
    'npm:@supabase/supabase-js@2': { createClient: () => T.db },
    '../_shared/asuetos.ts': asuetosDelPlan,
    '../_shared/security.ts': {
        getCorsHeaders: () => ({}),
        requireActiveEmployeeUser: async () => ({ id: 'jefa' }),
        permisoDeModulo: async () => ({ puede: true, alcanceTodo: true, roto: null }),
    },
    '../_shared/gemini.ts': {
        callGemini: async ({ prompt }) => { T.prompts.push(prompt); return '[{"employee_id":"A","start_date":"2027-02-08","end_date":"2027-02-22","days":15}]'; },
        parseGeminiJson: JSON.parse,
    },
};
const cargarHandler = () => {
    let handler;
    new Function('require', 'exports', 'Deno', js)((m) => MODULOS[m], {}, { env: { get: () => 'x' }, serve: (h) => { handler = h; } });
    return handler;
};

const { asuetosDelAnio, textoDeAsuetos } = asuetosDelPlan;
const nac = (holiday_date, name, is_recurring = true) => ({ holiday_date, name, type: 'NATIONAL', is_recurring, branch_ids: null });
const loc = (holiday_date, name, branch_ids) => ({ holiday_date, name, type: 'LOCAL', is_recurring: true, branch_ids });
// Las filas y las sucursales de la base de pruebas (2026-12-23).
const FILAS = [
    nac('2026-01-01', 'Año Nuevo'), loc('2026-02-02', 'Virgen de Candelaria', [29]), loc('2026-03-19', 'San José', [2]),
    nac('2026-04-02', 'Jueves Santo', false), nac('2026-04-03', 'Viernes Santo', false), nac('2026-04-04', 'Sábado de Gloria', false),
    nac('2026-05-01', 'Día del Trabajo'), nac('2026-05-10', 'Día de la Madre'), nac('2026-06-17', 'Día del Padre'),
    loc('2026-06-24', 'San Juan Bautista', [4, 25, 27, 30, 32]), nac('2026-08-06', 'Salvador del Mundo'), nac('2026-09-15', 'Independencia'),
    nac('2026-11-02', 'Difuntos'), nac('2026-12-25', 'Navidad'), loc('2026-12-30', 'Inmaculada Concepción', [28]),
    nac('2027-03-25', 'Jueves Santo', false), nac('2027-03-26', 'Viernes Santo', false), nac('2027-03-27', 'Sábado de Gloria', false),
];
const SUCURSALES = [[2, 'La Popular'], [4, 'Salud 1'], [25, 'Salud 2'], [27, 'Salud 3'], [28, 'Salud 4'], [29, 'Salud 5'], [30, 'Bodega'], [32, 'Administracion']].map(([id, name]) => ({ id, name }));
const NOMBRES = Object.fromEntries(SUCURSALES.map((b) => [b.id, b.name]));

describe('los asuetos del año del plan', () => {
    it('2027: los de cada año, las fiestas patronales y la Semana Santa de 2027', () => {
        const a = asuetosDelAnio(FILAS, 2027);
        expect(a.map((x) => x.fecha)).toEqual(['2027-01-01', '2027-02-02', '2027-03-19', '2027-03-25', '2027-03-26', '2027-03-27', '2027-05-01',
            '2027-05-10', '2027-06-17', '2027-06-24', '2027-08-06', '2027-09-15', '2027-11-02', '2027-12-25', '2027-12-30']);
        const t = textoDeAsuetos(a, NOMBRES);
        expect(t.locales.split('\n')).toEqual([
            '2027-02-02 - Virgen de Candelaria. Sólo para: Salud 5',
            '2027-03-19 - San José. Sólo para: La Popular',
            '2027-06-24 - San Juan Bautista. Sólo para: Salud 1, Salud 2, Salud 3, Bodega, Administracion',
            '2027-12-30 - Inmaculada Concepción. Sólo para: Salud 4',
        ]);
        expect(t.nacionales.split('\n')).toHaveLength(11);
        expect(t.nacionales).not.toMatch(/Candelaria|San J/);
    });
    it('no duplica si ya hay una fila de ese año, y ésa gana', () => {
        const a = asuetosDelAnio([...FILAS, nac('2027-01-01', 'Año Nuevo 2027', false), { ...loc('2027-02-02', 'Candelaria 2027', [29, 28]), is_recurring: false }], 2027);
        expect(a.filter((x) => x.fecha === '2027-01-01')).toEqual([{ fecha: '2027-01-01', nombre: 'Año Nuevo 2027', sucursales: null }]);
        expect(a.filter((x) => x.fecha === '2027-02-02')).toEqual([{ fecha: '2027-02-02', nombre: 'Candelaria 2027', sucursales: [29, 28] }]);
    });
    it('dos fiestas el mismo día en sucursales distintas se quedan las dos; con un nacional, sólo el nacional', () => {
        expect(asuetosDelAnio([loc('2026-02-02', 'a', [29]), loc('2026-02-02', 'b', [28, 29])], 2027).map((x) => x.sucursales)).toEqual([[29], [28]]);
        expect(asuetosDelAnio([loc('2026-02-02', 'a', [29]), nac('2026-02-02', 'n')], 2027)).toEqual([{ fecha: '2027-02-02', nombre: 'n', sucursales: null }]);
        expect(asuetosDelAnio([loc('2026-02-02', 'sin sucursales', null)], 2027)).toEqual([]);
    });
    it('el 29 de febrero sólo sale en año bisiesto', () => {
        const f = [nac('2024-02-29', 'x')];
        expect(asuetosDelAnio(f, 2027)).toEqual([]);
        expect(asuetosDelAnio(f, 2100)).toEqual([]);
        expect(asuetosDelAnio(f, 2028).map((x) => x.fecha)).toEqual(['2028-02-29']);
    });
});

describe('generate-vacation-plan', () => {
    let handler;
    beforeEach(() => {
        T.prompts = []; T.escrito = []; T.feriados = { data: FILAS, error: null }; T.filtro = null; T.alGuardar = null;
        T.empleados = [
            { id: 'A', name: 'Persona A', hire_date: '2020-01-01', branch_id: 29, contract_type: 'INDEFINIDO' },
            { id: 'S', name: 'Persona Servicios', hire_date: '2020-01-01', branch_id: 4, contract_type: 'SERVICIOS' },
        ];
        T.db = { rpc: async (fn, args) => { T.escrito.push([fn, args]); return { data: { plan: 'h', guardados: 1 }, error: T.alGuardar ?? null }; }, from: (tabla) => {
            const q = {
                then: (ok, mal) => Promise.resolve(tabla === 'employees' ? { data: T.empleados, error: null }
                    : tabla === 'branches' ? { data: SUCURSALES, error: null }
                    : tabla === 'holidays' ? T.feriados : { data: { id: 'h' }, error: null }).then(ok, mal),
            };
            for (const m of ['select', 'in', 'not', 'eq', 'limit', 'single']) q[m] = () => q;
            q.or = (f) => { T.filtro = f; return q; };
            for (const m of ['upsert', 'update', 'insert']) q[m] = (filas) => { T.escrito.push([tabla, m, filas]); return q; };
            return q;
        } };
        handler = cargarHandler();
    });
    afterEach(() => { vi.restoreAllMocks(); });
    const pedir = () => handler(new Request('http://x', { method: 'POST', body: JSON.stringify({ year: 2027 }) }));

    it('le pasa los asuetos de 2027 y deja fuera a quien tiene contrato por servicios', async () => {
        const res = await pedir();
        expect(res.status).toBe(200);
        expect(T.filtro).toBe('is_recurring.is.true,and(holiday_date.gte.2027-01-01,holiday_date.lte.2027-12-31)');
        const p = T.prompts[0];
        expect(p).toContain('2027-01-01 - Año Nuevo');
        expect(p).toContain('2027-02-02 - Virgen de Candelaria. Sólo para: Salud 5');
        expect(p).toContain('2027-03-25 - Jueves Santo');
        expect(p).not.toContain('2026-');
        expect(p).toContain('Persona A');
        expect(p).not.toContain('Persona Servicios');
        // Se guarda entero de una vez, y por nada más.
        expect(T.escrito).toEqual([['guardar_propuesta_de_vacaciones', { p_anio: 2027, p_por: 'jefa', p_filas: [
            { employee_id: 'A', start_date: '2027-02-08', end_date: '2027-02-22', days: 15 }] }]]);
        expect((await res.json()).count).toBe(1);
    });
    it.each([
        ['falla la lectura', { data: null, error: { message: 'sin conexión' } }, /No se pudieron leer los feriados de 2027: sin conexión/],
        ['no hay ninguno', { data: [], error: null }, /No hay feriados registrados para 2027/],
    ])('si %s, se detiene sin pedir el plan ni escribir nada', async (_n, feriados, mensaje) => {
        vi.spyOn(console, 'error').mockImplementation(() => {});
        T.feriados = feriados;
        const res = await pedir();
        expect(res.status).toBe(400);
        expect((await res.json()).error).toMatch(mensaje);
        expect(T.prompts).toEqual([]);
        expect(T.escrito).toEqual([]);
    });
});
