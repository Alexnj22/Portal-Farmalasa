// @vitest-environment node
import { afterEach, describe, expect, it, vi } from 'vitest';
import { gemelasVisibles, marcaDe, repetidasVisibles, sospechosasDelCatalogo } from '../../supabase/functions/_shared/presentacionRepetida.ts';

const leer = vi.fn();
vi.mock('../../supabase/functions/_shared/erp-dte.ts', () => ({ login: async () => 'c', BASE: 'x', pedir: async () => '' }));
vi.mock('../../supabase/functions/_shared/erp-regulado.ts', async (orig) => ({ ...(await orig()), leerFichaDe: (...a) => leer(...a) }));
const { avisarRepetidas } = await import('../../supabase/functions/_shared/avisarRepetidas.ts');
const { agregarPresentacion, ocultarPresentacion } = await import('../../supabase/functions/_shared/erp-ficha.ts');

const p = (id_prp, id_pp, unidad, bar, oculta = false) => ({ exis: true, id_prp: String(id_prp), id_pp: String(id_pp), unidad: String(unidad), bar, oculta, des: '', costo: '1', precios: [] });
const PANADOL = { id: 1337, nombre: 'PANADOL', presentaciones: [p(1595, 194, 24, '745'), p(1597, 1, 1, '745'), p(7269, 194, 24, '745.00')] };
const BUSCAPINA = { id: 3196, nombre: 'BUSCAPINA', presentaciones: [p(3953, 9, 20, '366'), p(5593, 9, 20, '750')] };

afterEach(() => leer.mockReset());

describe('cuándo una presentación está repetida', () => {
    it('Panadol sí, aunque el precio difiera; Buscapina no', () => {
        expect(repetidasVisibles(PANADOL).map((x) => x.id_prp)).toEqual(['1595']);
        expect(gemelasVisibles(PANADOL, '1595').map((x) => x.id_prp)).toEqual(['7269']);
        expect(repetidasVisibles(BUSCAPINA)).toEqual([]);
    });
    it('la oculta y la de otro tipo no cuentan', () => {
        expect(repetidasVisibles({ presentaciones: [p(1, 9, 20, 'a', true), p(2, 9, 20, 'a'), p(3, 36, 20, 'a')] })).toEqual([]);
    });
    it('el catálogo da la sospecha', () => {
        const pres = (id, factor, activo = true) => ({ id_presentacion: id, factor, activo });
        const s = sospechosasDelCatalogo([
            { id: 1, nombre: 'A', presentaciones: [pres(9, 20), pres(9, 20), pres(1, 1)] },
            { id: 2, nombre: 'B', presentaciones: [pres(9, 20), pres(9, 20, false)] },
            { id: 3, nombre: 'C', presentaciones: [pres(9, 20), pres(9, 10)] },
        ]);
        expect(s.map(marcaDe)).toEqual(['1:9:20:2']);
    });
});

describe('el freno', () => {
    it('no deja mostrar una que ya está repetida, ni agregar sobre una oculta', async () => {
        leer.mockResolvedValue({ ...PANADOL, presentaciones: [p(1595, 194, 24, '745', true), PANADOL.presentaciones[2]] });
        await expect(ocultarPresentacion('c', 1337, '1595', false)).rejects.toThrow(/otra presentación igual a la vista/);
        leer.mockResolvedValue({ ...PANADOL, presentaciones: [p(1595, 194, 24, '745', true)] });
        await expect(agregarPresentacion('c', 1337, { idPp: 194, descripcion: '1X24', unidades: 24, costo: 1 })).rejects.toThrow(/está oculta/);
        leer.mockResolvedValue(PANADOL);
        await expect(agregarPresentacion('c', 1337, { idPp: 194, descripcion: '1X24', unidades: 24, costo: 1 })).rejects.toThrow(/ya tiene una presentación de ese tipo\. /);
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
        expect(await avisarRepetidas(db, catalogo)).toEqual({ sospechosas: 2, revisadas: 2, avisadas: 1 });
        expect(db.avisos[0].p_body).toContain('PANADOL');
        expect(await avisarRepetidas(db, catalogo)).toEqual({ sospechosas: 2, revisadas: 0, avisadas: 0 });
        expect(leer).toHaveBeenCalledTimes(2);
    });
    it('si el aviso falla, no queda como visto', async () => {
        const db = base(true); leer.mockImplementation(lee);
        await expect(avisarRepetidas(db, [catalogo[0]])).rejects.toThrow('no');
        expect(db.logs).toEqual([]);
    });
});
