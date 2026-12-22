// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gemelasVisibles, marcaDe, repetidasVisibles, sospechosasDelCatalogo } from '../../supabase/functions/_shared/presentacionRepetida.ts';

const leer = vi.fn();
const pedir = vi.fn(async () => '');
vi.mock('../../supabase/functions/_shared/erp-dte.ts', () => ({ login: async () => 'c', BASE: 'x', pedir: (...a) => pedir(...a) }));
vi.mock('../../supabase/functions/_shared/erp-regulado.ts', async (orig) => ({ ...(await orig()), leerFichaDe: (...a) => leer(...a) }));
const { avisarRepetidas } = await import('../../supabase/functions/_shared/avisarRepetidas.ts');
const { agregarPresentacion, numerarAlta, numeroLibre, ocultarPresentacion, sobreDeAlta } = await import('../../supabase/functions/_shared/erp-ficha.ts');

const A = [10.38, 8.85, 8.3, 8.1, 7.3, 5.8719, 0.01];
const B = [10.72, 9.15, 8.6, 8.4, 7.5, 5.8719, 0.01];
const p = (id_prp, id_pp, unidad, bar, oculta = false, precios = A) => ({ exis: true, id_prp: String(id_prp), id_pp: String(id_pp), unidad: String(unidad), bar, oculta, des: '', costo: '1', precios: precios.map((x) => x.toFixed(4)) });
const DATOS = { barcode: '', marca: '', composicion: '', proveedor: { value: '1' }, categoria: { value: '1' }, laboratorio: { value: '1' }, descuentos: [] };
const PANADOL = { ...DATOS, id: 1337, nombre: 'PANADOL', presentaciones: [p(1595, 194, 24, '7450'), p(1597, 1, 1, '7450'), p(7269, 194, 24, '7450.00')] };
// Los precios de verdad: dos cajas de 24, cada una con el suyo.
const DOS_PRECIOS = { ...PANADOL, presentaciones: [PANADOL.presentaciones[0], PANADOL.presentaciones[1], p(7269, 194, 24, '7450', false, B)] };
const BUSCAPINA = { id: 3196, nombre: 'BUSCAPINA', presentaciones: [p(3953, 9, 20, '3660'), p(5593, 9, 20, '7500')] };

afterEach(() => leer.mockReset());

describe('cuándo una presentación está repetida', () => {
    it('con todos los precios iguales sí; con otro precio o con otro código, no', () => {
        expect(repetidasVisibles(DOS_PRECIOS)).toEqual([]);
        expect(gemelasVisibles(DOS_PRECIOS, '1595')).toEqual([]);
        const unCentavo = p(2, 194, 24, '7450', false, A.map((x, k) => (k === 4 ? x + 0.01 : x)));
        expect(repetidasVisibles({ presentaciones: [PANADOL.presentaciones[0], unCentavo] })).toEqual([]);
        expect(repetidasVisibles(PANADOL).map((x) => x.id_prp)).toEqual(['1595']);
        expect(gemelasVisibles(PANADOL, '1595').map((x) => x.id_prp)).toEqual(['7269']);
        expect(repetidasVisibles(BUSCAPINA)).toEqual([]);
    });
    it('la oculta y la de otro tipo no cuentan', () => {
        expect(repetidasVisibles({ presentaciones: [p(1, 9, 20, 'a', true), p(2, 9, 20, 'a'), p(3, 36, 20, 'a')] })).toEqual([]);
    });
    it('el catálogo da la sospecha', () => {
        const pres = (id, factor, activo = true, vineta = 5) => ({ id_presentacion: id, factor, activo, lista_precios: [{ precios: [{ vineta }] }] });
        const s = sospechosasDelCatalogo([
            { id: 1, nombre: 'A', presentaciones: [pres(9, 20), pres(9, 20), pres(1, 1)] },
            { id: 2, nombre: 'B', presentaciones: [pres(9, 20), pres(9, 20, false)] },
            { id: 3, nombre: 'C', presentaciones: [pres(9, 20), pres(9, 10)] },
            { id: 4, nombre: 'D', presentaciones: [pres(9, 20), pres(9, 20, true, 6)] },
        ]);
        expect(s.map(marcaDe)).toEqual(['1:9:20:2']);
    });
});

describe('el freno', () => {
    const TIPOS = [{ erp_id: 194, nombre_erp: 'CAJA' }, { erp_id: 9, nombre_erp: 'CAJA' }, { erp_id: 6, nombre_erp: 'CAJA X 20' }, { erp_id: 1, nombre_erp: 'UNIDAD' }];
    const pedido = { idPp: 194, descripcion: '1X24', unidades: 24, costo: 1, barcode: '7450' };

    it('no deja mostrar una idéntica, y sí una con otro precio', async () => {
        leer.mockResolvedValue({ ...PANADOL, presentaciones: [p(1595, 194, 24, '7450', true), PANADOL.presentaciones[2]] });
        await expect(ocultarPresentacion('c', 1337, '1595', false)).rejects.toThrow(/otra presentación igual a la vista/);
        leer.mockReset();
        leer.mockResolvedValueOnce({ ...PANADOL, presentaciones: [p(1595, 194, 24, '7450', true), DOS_PRECIOS.presentaciones[2]] })
            .mockResolvedValue({ ...PANADOL, presentaciones: [p(1595, 194, 24, '7450'), DOS_PRECIOS.presentaciones[2]] });
        expect((await ocultarPresentacion('c', 1337, '1595', false)).presentaciones[0].oculta).toBe(false);
    });
    it('no agrega una con los mismos precios', async () => {
        leer.mockResolvedValue({ ...PANADOL, presentaciones: [p(1595, 194, 24, '7450', true)] });
        await expect(agregarPresentacion('c', 1337, pedido, () => A, TIPOS)).rejects.toThrow(/está oculta/);
        leer.mockResolvedValue(PANADOL);
        await expect(agregarPresentacion('c', 1337, pedido, () => A, TIPOS)).rejects.toThrow(/con los mismos precios\./);
    });
    it('agrega la segunda con otro precio, con otro número del mismo nombre', async () => {
        const uno = { ...PANADOL, presentaciones: PANADOL.presentaciones.slice(0, 2) };
        const ceros = [0, 0, 0, 0, 0, 0, 0];
        leer.mockResolvedValueOnce(uno).mockResolvedValue({ ...uno, presentaciones: [...uno.presentaciones, p(8000, 9, 24, '', false, ceros)] });
        expect(await agregarPresentacion('c', 1337, pedido, () => B, TIPOS)).toMatchObject({ idPp: 9, idPrp: '8000', precios: B });
    });
    it('sin otro número libre no escribe nada', async () => {
        pedir.mockClear();
        leer.mockResolvedValue({ ...PANADOL, presentaciones: PANADOL.presentaciones.slice(0, 2) });
        await expect(agregarPresentacion('c', 1337, pedido, () => B, TIPOS.slice(0, 1))).rejects.toThrow(/no puede llevar otra presentación «CAJA»/);
        await expect(agregarPresentacion('c', 1337, pedido, () => B, [])).rejects.toThrow(/no puede llevar otra/);
        expect(pedir).not.toHaveBeenCalled();
        expect(numeroLibre(1, [194], TIPOS)).toBe(1);
        expect(numeroLibre(6, [6], TIPOS)).toBeNull();
        expect(numeroLibre(194, [194, 9], TIPOS)).toBeNull();
    });
    it('con los mismos precios y otro código sí la agrega', async () => {
        const uno = { ...PANADOL, presentaciones: PANADOL.presentaciones.slice(0, 2) };
        leer.mockResolvedValueOnce(uno).mockResolvedValue({ ...uno, presentaciones: [...uno.presentaciones, p(8000, 9, 24, '7500', false, [0, 0, 0, 0, 0, 0, 0])] });
        expect(await agregarPresentacion('c', 1337, { ...pedido, barcode: '7500' }, () => A, TIPOS)).toMatchObject({ idPp: 9, idPrp: '8000' });
    });
    it('al crear: numera las del mismo tipo y frena las idénticas y las que no caben', () => {
        const x = (precios, barcode = '', idPp = 194) => ({ idPp, unidades: 24, barcode, precios });
        expect(numerarAlta([x(A), x(B)], TIPOS)).toMatchObject({ presentaciones: [{ idPp: 194 }, { idPp: 9 }], problemas: [] });
        expect(numerarAlta([x(A, '1'), x(A, '2')], TIPOS).problemas).toEqual([]);
        expect(numerarAlta([x(A), x(A)], TIPOS).problemas).toEqual(['Hay dos presentaciones iguales con los mismos precios.']);
        expect(numerarAlta([x(A, '', 6), x(B, '', 6)], TIPOS).problemas).toEqual([expect.stringMatching(/no puede llevar otra presentación «CAJA X 20»/)]);
        expect(numerarAlta([x(A), x(B), x(B, '3')], TIPOS).problemas).toHaveLength(1);
    });
    it('el sobre del alta no lleva dos con el mismo número', () => {
        const pres = (precios, idPp = 194) => ({ ...pedido, idPp, barcode: '', precios });
        const alta = (...presentaciones) => sobreDeAlta({ nombre: 'PRUEBA', barcode: '', marca: '', composicion: '', proveedor: '1', categoria: '1', laboratorio: '1', descuentos: [], presentaciones });
        expect(alta(pres(A), pres(B, 9)).get('cuantos')).toBe('2');
        expect(() => alta(pres(A), pres(B))).toThrow(/mismo número de tipo/);
    });
});

describe('el aviso', () => {
    const base = (falla = false) => {
        const logs = []; const avisos = [];
        const tabla = (t) => {
            const q = { _in: null };
            for (const m of ['select', 'eq', 'or', 'gte']) q[m] = (...a) => { if (m === 'eq' && a[0] === 'id' && q._borra) q._id = a[1]; return q; };
            q.in = (_c, v) => { q._in = v; return q; };
            q.limit = async () => ({ data: logs.filter((l) => q._in.includes(l.target_id)), error: null });
            q.insert = (f) => { const fila = { ...f, id: logs.length + 1 }; logs.push(fila); return { select: () => ({ single: async () => ({ data: fila, error: null }) }) }; };
            q.delete = () => { q._borra = true; return q; };
            q.then = (ok) => {
                if (q._borra) { logs.splice(logs.findIndex((l) => l.id === q._id), 1); return ok({ error: null }); }
                return ok({ data: t === 'employees' ? [{ id: 'e1' }] : [{ role_id: 12 }], error: null });
            };
            return q;
        };
        return { logs, avisos, from: tabla, rpc: async (_n, a) => { if (falla) return { error: { message: 'no' } }; avisos.push(a); return { error: null }; } };
    };
    const catalogo = [1337, 3196].map((id) => ({ id, nombre: 'X', presentaciones: [{ id_presentacion: id === 1337 ? 194 : 9, factor: 20 }, { id_presentacion: id === 1337 ? 194 : 9, factor: 20 }] }));
    const lee = async (_c, id) => (id === 1337 ? PANADOL : BUSCAPINA);

    it('avisa una vez por producto y no vuelve a leer', async () => {
        const db = base(); leer.mockImplementation(lee);
        expect(await avisarRepetidas(db, catalogo)).toEqual({ sospechosas: 2, revisadas: 2, avisadas: 1, fallidas: 0 });
        expect(db.avisos[0].p_body).toContain('PANADOL');
        expect(await avisarRepetidas(db, catalogo)).toEqual({ sospechosas: 2, revisadas: 0, avisadas: 0, fallidas: 0 });
        expect(leer).toHaveBeenCalledTimes(2);
    });
    it('dos presentaciones con precios distintos no avisan ni gastan una lectura', async () => {
        const db = base();
        const pres = (vineta) => ({ id_presentacion: 194, factor: 24, lista_precios: [{ precios: [{ vineta }] }] });
        expect(await avisarRepetidas(db, [{ id: 1337, nombre: 'PANADOL', presentaciones: [pres(10.38), pres(10.72)] }])).toMatchObject({ sospechosas: 0, avisadas: 0 });
        expect(leer).not.toHaveBeenCalled();
        leer.mockResolvedValue(DOS_PRECIOS);
        expect(await avisarRepetidas(db, [catalogo[0]])).toMatchObject({ revisadas: 1, avisadas: 0 });
        expect(db.avisos).toEqual([]);
    });
    it('si el aviso falla, no queda como visto', async () => {
        const db = base(true); leer.mockImplementation(lee);
        const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        expect(await avisarRepetidas(db, [catalogo[0]])).toEqual({ sospechosas: 1, revisadas: 0, avisadas: 0, fallidas: 1 });
        expect(db.logs).toEqual([]);
        err.mockRestore();
    });
    it('una ficha que falla o no contesta no frena a la otra', async () => {
        vi.useFakeTimers(); const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        const db = base(); leer.mockImplementation((c, id) => (id === 3196 ? new Promise(() => {}) : lee(c, id)));
        const r = avisarRepetidas(db, catalogo); await vi.advanceTimersByTimeAsync(5_000);
        expect(await r).toEqual({ sospechosas: 2, revisadas: 1, avisadas: 1, fallidas: 1 });
        expect(leer.mock.calls[0][2]).toEqual({ timeoutMs: 5_000, reintentos: 1 });
        err.mockRestore(); vi.useRealTimers();
    });
    it('si nada contesta, para a los 18 segundos', async () => {
        vi.useFakeTimers(); const err = vi.spyOn(console, 'error').mockImplementation(() => {});
        const muchas = Array.from({ length: 8 }, (_, i) => ({ ...catalogo[0], id: i + 1 }));
        leer.mockImplementation(() => new Promise(() => {}));
        const t0 = Date.now(); const r = avisarRepetidas(base(), muchas).then((x) => [x, Date.now() - t0]);
        await vi.advanceTimersByTimeAsync(60_000);
        const [x, ms] = await r;
        expect(x.fallidas).toBe(4); expect(ms).toBe(18_000);
        err.mockRestore(); vi.useRealTimers();
    });
});
