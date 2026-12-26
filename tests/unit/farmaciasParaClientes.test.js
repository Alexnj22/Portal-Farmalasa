import { describe, it, expect } from 'vitest';
import { atiendeClientes, farmaciaParaCliente, farmaciasParaClientes } from '../../supabase/functions/_shared/farmacias.ts';

const filas = [
    { id: 1, type: 'FARMACIA', name: 'A' },
    { id: 2, type: 'FARMACIA', name: 'B', oculta: false },
    { id: 3, type: 'FARMACIA', name: 'C', oculta: true },
    { id: 4, type: 'BODEGA', name: 'D', oculta: false },
];
const base = (error = null) => ({
    from: () => {
        let r = filas;
        const q = {
            select: () => q, eq: (k, v) => { r = r.filter((f) => f[k] === v); return q; },
            order: async () => ({ data: error ? null : r, error }),
            maybeSingle: async () => ({ data: error ? null : r[0] ?? null, error }),
        };
        return q;
    },
});

describe('las farmacias que ve un cliente', () => {
    it('la oculta no sale; sin el dato, cuenta como visible', async () => {
        const { data } = await farmaciasParaClientes(base());
        expect(data.map((b) => b.id)).toEqual([1, 2]);
        expect(filas.map(atiendeClientes)).toEqual([true, true, false, false]);
        expect(atiendeClientes(null)).toBe(false);
    });
    it('tampoco se puede elegir por su número', async () => {
        for (const [id, si] of [[1, true], [2, true], [3, false], [4, false], [99, false]]) {
            expect(Boolean((await farmaciaParaCliente(base(), id)).data)).toBe(si);
        }
    });
    it('un error de lectura llega a quien llama', async () => {
        const error = { message: 'x' };
        expect((await farmaciasParaClientes(base(error))).error).toBe(error);
        expect((await farmaciaParaCliente(base(error), 1)).error).toBe(error);
    });
});
