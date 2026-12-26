// Lo que el cliente ya pagó en su reserva se resta y se dice, en Cuentas por
// cobrar y al cobrar; y si no se pudo leer, se avisa (2026-12-26).
import { beforeEach, describe, expect, it, vi } from 'vitest';

let filas; let rpc;
vi.mock('@nucleo/supabaseClient', () => ({ supabase: { rpc: (f) => Promise.resolve(rpc[f]), from: () => ({}) } }));
vi.mock('@nucleo/utils/supabaseUtils', () => ({ fetchAllRows: async () => filas }));
const { fetchCreditos, fetchCreditoDetalle, fetchCreditosDelCliente } = await import('@nucleo/data/creditos');
const { avisoDeYaPagado, carteraFiltrada } = await import('@nucleo/utils/cartera');

beforeEach(() => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    filas = [{ id: 1, saldo: 7.3 }, { id: 2, saldo: 12 }, { id: 3, saldo: 9.5 }];
    rpc = { creditos_pagado_por_entrar: { data: [{ id: 1, pagado: 7.3 }, { id: 2, pagado: 5 }], error: null } };
});

describe('lo ya pagado en una reserva', () => {
    it('se resta del saldo y la fila sigue a la vista diciéndolo', async () => {
        const { creditos, pagadoSinLeer } = await fetchCreditos();
        expect(pagadoSinLeer).toBe(false);
        expect(creditos.map((c) => c.saldo)).toEqual([0, 7, 9.5]);
        expect(carteraFiltrada(creditos, { ver: 'DEBEN' })).toHaveLength(3);
        expect(avisoDeYaPagado(creditos[0])).toMatch(/Ya pagó \$7\.30.*No le cobres/);
        expect(avisoDeYaPagado(creditos[1])).not.toMatch(/No le cobres/);
        expect(avisoDeYaPagado(creditos[2])).toBeNull();
    });
    it('si no se pudo leer, sale la lista y se avisa', async () => {
        rpc.creditos_pagado_por_entrar = { data: null, error: { message: 'x' } };
        const r = await fetchCreditos();
        expect(r.pagadoSinLeer).toBe(true);
        expect(r.creditos.map((c) => c.saldo)).toEqual([7.3, 12, 9.5]);
    });
    it('al cobrar no ofrece la factura ya pagada, y sin leerlo no reparte', async () => {
        rpc.creditos_del_cliente = { data: filas, error: null };
        expect((await fetchCreditosDelCliente(3)).map((c) => [c.id, c.saldo])).toEqual([[2, 7], [3, 9.5]]);
        rpc.creditos_pagado_por_entrar = { data: null, error: { message: 'x' } };
        expect(await fetchCreditosDelCliente(3)).toBeNull();
    });
    it('la ficha también lo resta', async () => {
        rpc.credito_detalle = { data: { credito: { saldo: 12 }, abonos: [] }, error: null };
        expect((await fetchCreditoDetalle(2)).credito).toMatchObject({ saldo: 7, ya_pagado: 5 });
        rpc.creditos_pagado_por_entrar = { data: null, error: { message: 'x' } };
        expect(await fetchCreditoDetalle(2)).toMatchObject({ pagadoSinLeer: true, credito: { saldo: 12 } });
    });
});
